"""
Rewind Python SDK (Zero External Dependencies)
Drop transactional checkpoints, idempotency keys, task leases, and compensating undo
into any Python agent (LangGraph, CrewAI, AutoGen, or custom loops).
"""

from __future__ import annotations

import json
import secrets
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, Optional


class RewindError(RuntimeError):
    """Raised when the Rewind runtime returns an HTTP or policy error."""


class RewindClient:
    def __init__(
        self,
        base_url: str = "http://localhost:3000",
        token: Optional[str] = None,
        tenant_id: str = "default",
        timeout: int = 30,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.tenant_id = tenant_id
        self.timeout = timeout

    @staticmethod
    def generate_idempotency_key(prefix: str = "step") -> str:
        return f"{prefix}_{secrets.token_hex(6)}"

    def _headers(self) -> Dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "X-Rewind-Tenant": self.tenant_id,
        }
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        return headers

    def _request(self, method: str, path: str, body: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        url = f"{self.base_url}{path}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, headers=self._headers(), method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw)
                msg = parsed.get("error", raw)
            except Exception:
                msg = raw
            raise RewindError(f"Rewind HTTP {exc.code}: {msg}") from exc

    def status(self) -> Dict[str, Any]:
        return self._request("GET", "/api/state")

    def acquire_lease(self, owner: str, ttl_ms: Optional[int] = None) -> Dict[str, Any]:
        payload: Dict[str, Any] = {"owner": owner}
        if ttl_ms is not None:
            payload["ttlMs"] = ttl_ms
        return self._request("POST", "/api/lease/acquire", payload)["lease"]

    def release_lease(self, lease_id: str) -> None:
        self._request("POST", "/api/lease/release", {"leaseId": lease_id})

    def call_tool(
        self,
        tool_name: str,
        args: Dict[str, Any],
        idempotency_key: Optional[str] = None,
        lease_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        return self._request(
            "POST",
            "/api/tools/call",
            {
                "toolName": tool_name,
                "args": args,
                "idempotencyKey": idempotency_key or self.generate_idempotency_key(tool_name),
                "leaseId": lease_id,
            },
        )

    def rewind_to_checkpoint(
        self, checkpoint_id: str, reason: str, lease_id: Optional[str] = None
    ) -> Dict[str, Any]:
        return self._request(
            "POST",
            "/api/rewind",
            {"checkpointId": checkpoint_id, "reason": reason, "leaseId": lease_id},
        )

    def flush_commit_barrier(self, lease_id: Optional[str] = None) -> Dict[str, Any]:
        return self._request("POST", "/api/commit-barrier/flush", {"leaseId": lease_id})

    def resume(self) -> Dict[str, Any]:
        return self._request("POST", "/api/agent/resume", {})


def rewind_tool(
    client: RewindClient,
    tool_name: str,
    lease_id: Optional[str] = None,
) -> Callable[[Callable[..., Dict[str, Any]]], Callable[..., Dict[str, Any]]]:
    """Decorator that routes a Python agent tool function through the Rewind runtime."""

    def decorator(fn: Callable[..., Dict[str, Any]]) -> Callable[..., Dict[str, Any]]:
        def wrapper(*args: Any, **kwargs: Any) -> Dict[str, Any]:
            payload = fn(*args, **kwargs)
            return client.call_tool(tool_name, payload, lease_id=lease_id)

        wrapper.__name__ = fn.__name__
        wrapper.__doc__ = fn.__doc__
        return wrapper

    return decorator
