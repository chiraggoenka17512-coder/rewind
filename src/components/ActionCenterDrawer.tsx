import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertOctagon,
  Check,
  Clock,
  FlaskConical,
  Send,
  ShieldAlert,
  Sparkles,
  X,
  XCircle,
} from 'lucide-react';
import type { KernelSnapshot } from '../../server/types';
import { useRewindStore } from '../store/useRewindStore';
import { apiFetchJson } from '../utils/apiFetch';

interface ActionCenterDrawerProps {
  open: boolean;
  onClose: () => void;
  snapshot: KernelSnapshot | null;
}

export function getActionCenterCounts(snapshot: KernelSnapshot | null) {
  const pendingCommitBarrier = snapshot
    ? snapshot.commitBarrier.filter((q) => q.status === 'queued')
    : [];
  const pendingGhostEdits = snapshot
    ? snapshot.checkpoints.filter((c) => c.action.status === 'ghost_passed')
    : [];
  const pendingApproval =
    snapshot?.pendingApproval && snapshot.pendingApproval.status === 'pending'
      ? snapshot.pendingApproval
      : null;
  const unresolvedIntervention =
    snapshot?.manualIntervention && !snapshot.manualIntervention.resolved
      ? snapshot.manualIntervention
      : null;

  const totalPending =
    pendingCommitBarrier.length +
    pendingGhostEdits.length +
    (pendingApproval ? 1 : 0) +
    (unresolvedIntervention ? 1 : 0);

  return {
    pendingCommitBarrier,
    pendingGhostEdits,
    pendingApproval,
    unresolvedIntervention,
    totalPending,
  };
}

export function ActionCenterDrawer({ open, onClose, snapshot }: ActionCenterDrawerProps) {
  const setLiveSnapshot = useRewindStore((s) => s.setLiveSnapshot);
  const setActionNotice = useRewindStore((s) => s.setActionNotice);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const poll = () => {
      apiFetchJson<KernelSnapshot>('/api/state')
        .then((snap) => {
          if (active && snap && Array.isArray(snap.checkpoints)) {
            setLiveSnapshot(snap);
          }
        })
        .catch(() => {});
    };
    poll();
    const timer = window.setInterval(poll, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, setLiveSnapshot]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const {
    pendingCommitBarrier,
    pendingGhostEdits,
    pendingApproval,
    unresolvedIntervention,
    totalPending,
  } = getActionCenterCounts(snapshot);

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleStageSample = () =>
    runAction('stage-sample', async () => {
      await apiFetchJson<{ snapshot: KernelSnapshot }>('/api/tools/call', {
        method: 'POST',
        body: JSON.stringify({
          toolName: 'ghost_apply_file',
          args: {
            path: 'src/ghost-preview.ts',
            content:
              'export function calculateTax(amountCents: number): number {\n  return Math.round(amountCents * 0.08);\n}\n',
          },
        }),
      });
      const res = await apiFetchJson<{ snapshot: KernelSnapshot }>('/api/tools/call', {
        method: 'POST',
        body: JSON.stringify({
          toolName: 'http_webhook_post',
          args: {
            url: 'https://httpbin.org/post',
            payload: { event: 'rewind.ghost_staged' },
          },
        }),
      });
      setLiveSnapshot(res.snapshot);
      setActionNotice('Staged Ghost edit + queued webhook.');
    });

  const handlePromoteGhost = (checkpointId: string) =>
    runAction(`promote:${checkpointId}`, async () => {
      const res = await apiFetchJson<{ snapshot: KernelSnapshot }>('/api/ghost/promote', {
        method: 'POST',
        body: JSON.stringify({ checkpointId }),
      });
      setLiveSnapshot(res.snapshot);
      setActionNotice(`Promoted ${checkpointId} to disk.`);
    });

  const handleRejectGhost = (checkpointId: string) =>
    runAction(`reject:${checkpointId}`, async () => {
      const res = await apiFetchJson<{ snapshot: KernelSnapshot }>('/api/ghost/reject', {
        method: 'POST',
        body: JSON.stringify({ checkpointId, reason: 'Rejected in Action Center' }),
      });
      setLiveSnapshot(res.snapshot);
      setActionNotice(`Rejected ${checkpointId}.`);
    });

  const handleFlushBarrier = () =>
    runAction('flush-barrier', async () => {
      const res = await apiFetchJson<{ flushedCount: number; snapshot: KernelSnapshot }>(
        '/api/commit-barrier/flush',
        { method: 'POST', body: JSON.stringify({}) },
      );
      setLiveSnapshot(res.snapshot);
      setActionNotice(
        res.flushedCount > 0 ? `Flushed ${res.flushedCount} queued item(s).` : 'Approval required.',
      );
    });

  const handleApprovePending = (approvalId: string) =>
    runAction(`approve:${approvalId}`, async () => {
      const res = await apiFetchJson<{ snapshot: KernelSnapshot }>(
        `/api/approvals/${encodeURIComponent(approvalId)}/approve`,
        { method: 'POST', body: JSON.stringify({ note: 'Approved' }) },
      );
      setLiveSnapshot(res.snapshot);
      setActionNotice(`Approved ${approvalId}.`);
    });

  const handleRejectPending = (approvalId: string) =>
    runAction(`reject-apr:${approvalId}`, async () => {
      const res = await apiFetchJson<{ snapshot: KernelSnapshot }>(
        `/api/approvals/${encodeURIComponent(approvalId)}/reject`,
        { method: 'POST', body: JSON.stringify({ note: 'Rejected' }) },
      );
      setLiveSnapshot(res.snapshot);
      setActionNotice(`Rejected ${approvalId}.`);
    });

  const handleResolveIntervention = () =>
    runAction('resolve-esc', async () => {
      const res = await apiFetchJson<{ snapshot: KernelSnapshot }>('/api/interventions/resolve', {
        method: 'POST',
        body: JSON.stringify({ note: 'Resolved by operator.' }),
      });
      setLiveSnapshot(res.snapshot);
      setActionNotice('Escalation resolved.');
    });

  const drawer = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Action Center"
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg h-full bg-[#070B12]/95 backdrop-blur-xl border-l border-[#C3E4F2]/[0.18] flex flex-col shadow-2xl"
      >
        <div className="px-6 py-4 border-b border-[#C3E4F2]/[0.12] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-5 h-5 text-[#94A3B8]" />
            <h2 className="font-display text-lg font-semibold text-[#F4F8FF]">Action Center</h2>
            <span className="font-mono text-sm px-2.5 py-0.5 border border-[#C3E4F2]/[0.18] bg-[#04060A] text-[#CBD5E1] tabular-nums">
              {totalPending}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleStageSample()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#94A3B8]" />
              <span>Stage Sample</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Action Center"
              className="p-1.5 text-[#94A3B8] hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="p-3.5 border border-[#C3E4F2]/[0.2] bg-[#04060A] text-sm text-[#FCA5A5]">
              {error}
            </div>
          )}

          {pendingApproval && (
            <section className="p-5 border border-[#C3E4F2]/[0.2] bg-[#04060A]/85 space-y-3">
              <div className="flex items-center justify-between text-sm">
                <span className="font-semibold text-[#F4F8FF]">
                  Approval Gate · {pendingApproval.id}
                </span>
                <span className="text-[#CBD5E1]">{pendingApproval.itemCount} item(s)</span>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleApprovePending(pendingApproval.id)}
                  className="icy-crystal-cta inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold cursor-pointer"
                >
                  <Check className="w-4 h-4" />
                  <span>Approve</span>
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleRejectPending(pendingApproval.id)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 border border-[#C3E4F2]/[0.16] bg-[#070B12] text-sm text-[#CBD5E1] hover:text-white cursor-pointer"
                >
                  <XCircle className="w-4 h-4" />
                  <span>Reject</span>
                </button>
              </div>
            </section>
          )}

          {unresolvedIntervention && (
            <section className="p-5 border border-[#C3E4F2]/[0.2] bg-[#04060A]/85 space-y-3">
              <div className="flex items-center gap-2 text-sm text-[#FCA5A5] font-semibold">
                <AlertOctagon className="w-4 h-4" />
                <span>Escalation · {unresolvedIntervention.id}</span>
              </div>
              <div className="font-mono text-sm text-[#CBD5E1] truncate">
                {unresolvedIntervention.error}
              </div>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleResolveIntervention()}
                className="icy-crystal-cta px-4 py-2 text-sm font-semibold cursor-pointer"
              >
                Resolve
              </button>
            </section>
          )}

          {/* Ghost Edits */}
          <section className="space-y-3">
            <div className="text-sm font-semibold text-[#F4F8FF] flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-[#94A3B8]" />
              <span>Ghost Edits ({pendingGhostEdits.length})</span>
            </div>

            {pendingGhostEdits.length === 0 ? (
              <div className="p-4 border border-[#C3E4F2]/[0.1] bg-[#04060A]/65 text-sm text-[#94A3B8]">
                No pending Ghost edits
              </div>
            ) : (
              pendingGhostEdits.map((chk) => (
                <div
                  key={chk.id}
                  className="p-4 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 space-y-3"
                >
                  <div className="flex items-center justify-between gap-3 font-mono text-sm">
                    <span className="text-[#F4F8FF] font-semibold">
                      {chk.id} · {chk.action.toolName}
                    </span>
                    <span className="text-[#94A3B8] truncate">
                      {String(chk.action.input.path ?? chk.action.input.url ?? 'staged')}
                    </span>
                  </div>
                  {chk.action.unifiedDiff && (
                    <pre className="p-3 bg-[#04060A] border border-[#C3E4F2]/[0.1] font-mono text-sm text-[#CBD5E1] overflow-x-auto max-h-40 m-0">
                      {chk.action.unifiedDiff}
                    </pre>
                  )}
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handlePromoteGhost(chk.id)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 border border-[#C3E4F2]/[0.25] bg-[#070B12] hover:border-[#A5E8F7]/60 text-sm font-medium text-[#F4F8FF] cursor-pointer"
                    >
                      <Check className="w-4 h-4 text-[#A5E8F7]" />
                      <span>Promote</span>
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleRejectGhost(chk.id)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 border border-[#C3E4F2]/[0.16] bg-[#04060A] text-sm text-[#94A3B8] hover:text-white cursor-pointer"
                    >
                      <XCircle className="w-4 h-4" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
              ))
            )}
          </section>

          {/* Commit Barrier */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm font-semibold text-[#F4F8FF] flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#94A3B8]" />
                <span>Commit Barrier ({pendingCommitBarrier.length})</span>
              </div>
              {pendingCommitBarrier.length > 0 && (
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void handleFlushBarrier()}
                  className="icy-crystal-cta inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm font-semibold cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Flush Barrier</span>
                </button>
              )}
            </div>

            {pendingCommitBarrier.length === 0 ? (
              <div className="p-4 border border-[#C3E4F2]/[0.1] bg-[#04060A]/65 text-sm text-[#94A3B8]">
                No queued webhooks
              </div>
            ) : (
              pendingCommitBarrier.map((item) => (
                <div
                  key={item.queueId}
                  className="p-4 border border-[#C3E4F2]/[0.14] bg-[#04060A]/80 space-y-2"
                >
                  <div className="flex items-center justify-between font-mono text-sm">
                    <span className="text-[#F4F8FF] font-semibold">
                      {item.queueId} · {item.toolName}
                    </span>
                    <span className="text-[#94A3B8]">{item.checkpointId}</span>
                  </div>
                  <pre className="p-3 bg-[#04060A] border border-[#C3E4F2]/[0.08] font-mono text-sm text-[#CBD5E1] overflow-x-auto m-0">
                    {JSON.stringify(item.input, null, 2)}
                  </pre>
                </div>
              ))
            )}
          </section>
        </div>
      </div>
    </div>
  );

  return createPortal(drawer, document.body);
}
