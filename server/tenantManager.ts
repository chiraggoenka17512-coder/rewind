import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type express from 'express';
import { sanitizeTenantId, type RewindRuntimeConfig } from './config.ts';
import { RewindServerKernel } from './rewindServerKernel.ts';

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class TenantManager {
  private readonly config: RewindRuntimeConfig;
  private readonly kernels = new Map<string, RewindServerKernel>();

  constructor(config: RewindRuntimeConfig) {
    this.config = config;
    // Always initialize default tenant
    this.getKernel('default');
    // Initialize any tenants declared in REWIND_TENANTS
    for (const tid of config.tenantTokens.keys()) {
      this.getKernel(tid);
    }
  }

  listTenants(): string[] {
    const names = new Set<string>(this.kernels.keys());
    const tenantsRoot = path.join(this.config.dataDir, 'tenants');
    if (fs.existsSync(tenantsRoot)) {
      for (const entry of fs.readdirSync(tenantsRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          names.add(sanitizeTenantId(entry.name));
        }
      }
    }
    return Array.from(names).sort();
  }

  getKernel(rawTenantId: string): RewindServerKernel {
    const tenantId = sanitizeTenantId(rawTenantId);
    const existing = this.kernels.get(tenantId);
    if (existing) return existing;

    let stateFilePath: string;
    let eventLogFilePath: string;
    let externalServicesPath: string;
    let workspaceRoot: string;

    if (tenantId === 'default') {
      stateFilePath = path.join(this.config.dataDir, 'state.json');
      eventLogFilePath = path.join(this.config.dataDir, 'events.jsonl');
      externalServicesPath = path.join(this.config.dataDir, 'external-services.json');
      workspaceRoot = this.config.workspaceBaseDir;
    } else {
      const tenantsBase = path.resolve(this.config.dataDir, 'tenants');
      const tenantDir = path.resolve(tenantsBase, tenantId);
      if (!tenantDir.startsWith(tenantsBase + path.sep)) {
        throw new Error(`ERR_INVALID_TENANT: Tenant "${rawTenantId}" escapes tenant boundary.`);
      }
      stateFilePath = path.join(tenantDir, 'state.json');
      eventLogFilePath = path.join(tenantDir, 'events.jsonl');
      externalServicesPath = path.join(tenantDir, 'external-services.json');
      workspaceRoot = path.join(tenantDir, 'workspace');
    }

    const kernel = new RewindServerKernel({
      tenantId,
      workspaceRoot,
      stateFilePath,
      eventLogFilePath,
      externalServicesPath,
      initialPolicy: this.config.policy,
      runtimeConfig: {
        configSource: this.config.configSource,
        authMode: this.config.authMode,
      },
      olostepConfig: {
        apiKey: this.config.olostep.apiKey,
        mcpUrl: this.config.olostep.mcpUrl,
        apiBaseUrl: this.config.olostep.apiBaseUrl,
      },
      listTenants: () => this.listTenants(),
    });
    this.kernels.set(tenantId, kernel);
    return kernel;
  }

  /**
   * Resolves authentication and isolated tenant for an incoming HTTP request.
   * - In `multi_tenant_keys` mode: Bearer token is REQUIRED and strictly pins the request to its matching tenant.
   * - In `bearer_token` mode: `REWIND_MCP_TOKEN` is required on `/mcp` (and API calls if provided).
   * - In `open_preview` mode: allows seamless local/preview switching via `X-Rewind-Tenant` header or `?tenant=` query.
   */
  resolveRequest(
    req: express.Request,
    options?: { requireAuthOnOpenApi?: boolean },
  ): { ok: true; tenantId: string; kernel: RewindServerKernel } | { ok: false; status: number; error: string } {
    const authHeader = String(req.headers.authorization ?? '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (this.config.authMode === 'multi_tenant_keys') {
      if (!bearer) {
        return { ok: false, status: 401, error: 'Unauthorized: tenant Bearer token required.' };
      }
      for (const [tid, expectedToken] of this.config.tenantTokens.entries()) {
        if (safeTimingEqual(expectedToken, bearer)) {
          return { ok: true, tenantId: tid, kernel: this.getKernel(tid) };
        }
      }
      return { ok: false, status: 403, error: 'Forbidden: invalid tenant API token.' };
    }

    if (this.config.authMode === 'bearer_token' && options?.requireAuthOnOpenApi) {
      if (!bearer || !this.config.globalMcpToken || !safeTimingEqual(this.config.globalMcpToken, bearer)) {
        return { ok: false, status: 401, error: 'Unauthorized: valid REWIND_MCP_TOKEN Bearer token required.' };
      }
    }

    const headerTenant =
      typeof req.headers['x-rewind-tenant'] === 'string'
        ? req.headers['x-rewind-tenant']
        : typeof req.query.tenant === 'string'
          ? req.query.tenant
          : 'default';
    const tenantId = sanitizeTenantId(headerTenant);
    return { ok: true, tenantId, kernel: this.getKernel(tenantId) };
  }
}
