import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  ShieldAlert,
} from 'lucide-react';
import type { Checkpoint } from '../../server/types';
import {
  useRewindStore,
  type ConsoleSession,
  type ConsoleTransaction,
} from '../store/useRewindStore';
import { ActionCenterDrawer, getActionCenterCounts } from './ActionCenterDrawer';
import { WorkspaceInspectorSidebar } from './WorkspaceInspectorSidebar';

interface MonitoringConsoleProps {
  session: ConsoleSession;
  selectedTxId: string;
}

export type ExecutivePill = 'Saved' | 'Blocked' | 'Sandboxed' | 'Rewound';
type ActivityFilter = 'ALL' | ExecutivePill;

export interface TranslatedCheckpoint {
  title: string;
  statusPill: ExecutivePill;
  whatHappened: string;
  howProtected: string;
  rawToolName: string;
}

const FILTER_OPTIONS: ActivityFilter[] = ['ALL', 'Saved', 'Blocked', 'Sandboxed', 'Rewound'];

export function translateCheckpointToEnglish(
  tx: ConsoleTransaction,
  rawCheckpoint?: Checkpoint,
): TranslatedCheckpoint {
  const rawTool = (rawCheckpoint?.action.toolName ?? tx.tool).trim();
  const normalizedTool = rawTool.toLowerCase().replace(/\./g, '_');
  const rawStatus = rawCheckpoint?.action.status;
  const validatorFailed = rawCheckpoint?.action.validatorResult?.passed === false;
  const validatorReason = rawCheckpoint?.action.validatorResult?.reason ?? '';
  const combinedFeedback = `${validatorReason} ${tx.agentFeedback ?? ''} ${tx.summary}`.toLowerCase();

  const fileLabel =
    tx.target && tx.target !== 'workspace' && !tx.target.startsWith('http')
      ? tx.target
      : 'project file';

  const isSecretLeak =
    /secret|api.?key|credential|token|sk_live|\.env|password/.test(combinedFeedback);

  // 1. Workspace file writes
  if (normalizedTool === 'fs_write_file' || normalizedTool === 'fs_writefile') {
    if (isSecretLeak || validatorFailed) {
      return {
        title: isSecretLeak ? 'Blocked API key leak' : `Blocked unsafe write to ${fileLabel}`,
        statusPill: 'Blocked',
        whatHappened: isSecretLeak
          ? `The AI agent tried to write sensitive credentials into ${fileLabel}.`
          : `The AI agent attempted a disallowed modification to ${fileLabel}.`,
        howProtected:
          'Rewind intercepted the write before it touched disk and blocked it with a safety warning.',
        rawToolName: rawTool,
      };
    }

    if (tx.status === 'ROLLED_BACK' || rawStatus === 'reverted') {
      return {
        title: `Restored ${fileLabel}`,
        statusPill: 'Rewound',
        whatHappened: `The AI agent modified ${fileLabel} during its run.`,
        howProtected: `Rewind rolled back ${fileLabel} on disk to its exact previous contents.`,
        rawToolName: rawTool,
      };
    }

    return {
      title: `Edited ${fileLabel}`,
      statusPill: 'Saved',
      whatHappened: `The AI agent saved updated code to ${fileLabel}.`,
      howProtected: `Rewind recorded a clean restore point before writing ${fileLabel}.`,
      rawToolName: rawTool,
    };
  }

  // 2. External webpage scrapes (Olostep + prompt injection guard)
  if (normalizedTool.includes('scrape') || normalizedTool.startsWith('olostep')) {
    const blockedOrQuarantined =
      Boolean(tx.promptInjection?.quarantined) || (tx.promptInjection?.findingsCount ?? 0) > 0;
    return {
      title: 'Scanned external webpage safely',
      statusPill: blockedOrQuarantined ? 'Blocked' : 'Sandboxed',
      whatHappened: `The AI agent read external web content from ${tx.target || 'a remote page'}.`,
      howProtected: blockedOrQuarantined
        ? 'Rewind stripped hidden prompt-injection instructions and fenced untrusted text from the agent.'
        : 'Rewind isolated the external page content and stored an immutable read snapshot.',
      rawToolName: rawTool,
    };
  }

  // 3. Ghost sandbox edits
  if (normalizedTool === 'ghost_apply_file') {
    if (tx.status === 'ROLLED_BACK' || rawStatus === 'reverted') {
      return {
        title: 'Caught broken code before saving',
        statusPill: 'Rewound',
        whatHappened: `The AI agent staged an unverified change to ${fileLabel}.`,
        howProtected:
          'Rewind caught and discarded the staged Ghost change before it could affect live project files.',
        rawToolName: rawTool,
      };
    }

    if (tx.status === 'GHOSTED' || rawStatus === 'ghost_failed' || rawStatus === 'ghost_passed') {
      return {
        title: 'Caught broken code before saving',
        statusPill: rawStatus === 'ghost_failed' ? 'Blocked' : 'Sandboxed',
        whatHappened: `The AI agent tried to apply unverified code to ${fileLabel}.`,
        howProtected:
          'Rewind held the edit inside an isolated Ghost sandbox instead of writing to your real workspace.',
        rawToolName: rawTool,
      };
    }

    return {
      title: `Verified and saved ${fileLabel}`,
      statusPill: 'Saved',
      whatHappened: `The AI agent promoted verified changes for ${fileLabel}.`,
      howProtected: 'Rewind passed all syntax and secret checks before touching disk.',
      rawToolName: rawTool,
    };
  }

  // 4. Outbound webhooks / Commit Barrier
  if (normalizedTool === 'http_webhook_post' || normalizedTool.includes('webhook')) {
    if (
      tx.status === 'ROLLED_BACK' ||
      tx.status === 'GHOSTED' ||
      rawStatus === 'dropped' ||
      rawStatus === 'deferred' ||
      rawStatus === 'reverted'
    ) {
      return {
        title: 'Stopped outbound webhook call',
        statusPill: tx.status === 'ROLLED_BACK' ? 'Blocked' : 'Sandboxed',
        whatHappened: `The AI agent attempted to send an outbound webhook to ${tx.target || 'an external server'}.`,
        howProtected:
          'Held the request at the Commit Barrier and dropped it so no data left your machine.',
        rawToolName: rawTool,
      };
    }

    return {
      title: 'Sent approved webhook call',
      statusPill: 'Saved',
      whatHappened: `The AI agent delivered an approved webhook to ${tx.target}.`,
      howProtected: 'Delivered only after every prior step passed verification.',
      rawToolName: rawTool,
    };
  }

  // 5. Friendly fallbacks for other tools
  const fallbackPill: ExecutivePill =
    tx.status === 'ROLLED_BACK'
      ? 'Rewound'
      : tx.status === 'GHOSTED'
        ? 'Sandboxed'
        : 'Saved';

  if (normalizedTool === 'fs_delete_file' || normalizedTool === 'fs_deletefile') {
    return {
      title: tx.status === 'ROLLED_BACK' ? `Restored deleted ${fileLabel}` : 'Deleted file',
      statusPill: fallbackPill,
      whatHappened: `The AI agent requested to remove ${fileLabel}.`,
      howProtected:
        tx.status === 'ROLLED_BACK'
          ? `Rewind prevented data loss and restored ${fileLabel}.`
          : `Rewind archived the prior file contents for instant recovery.`,
      rawToolName: rawTool,
    };
  }

  if (normalizedTool === 'fs_patch_file' || normalizedTool === 'fs_patchfile') {
    return {
      title: tx.status === 'ROLLED_BACK' ? `Restored ${fileLabel}` : `Updated ${fileLabel}`,
      statusPill: fallbackPill,
      whatHappened: `The AI agent patched lines inside ${fileLabel}.`,
      howProtected: 'Rewind captured a byte-exact snapshot prior to patching.',
      rawToolName: rawTool,
    };
  }

  if (normalizedTool === 'fs_read_file' || normalizedTool === 'fs_list_files') {
    return {
      title: 'Inspected workspace files',
      statusPill: 'Saved',
      whatHappened: `The AI agent inspected ${fileLabel} in read-only mode.`,
      howProtected: 'Read-only access verified within your configured workspace directory.',
      rawToolName: rawTool,
    };
  }

  if (normalizedTool.includes('postgres')) {
    return {
      title: 'Queried database records',
      statusPill: fallbackPill,
      whatHappened: 'The AI agent executed a database query.',
      howProtected: 'Rewind logged the query snapshot alongside the active checkpoint.',
      rawToolName: rawTool,
    };
  }

  if (normalizedTool.includes('stripe') || normalizedTool.includes('payment')) {
    return {
      title:
        tx.status === 'ROLLED_BACK'
          ? 'Reversed billing transaction'
          : 'Processed billing operation',
      statusPill: fallbackPill,
      whatHappened: 'The AI agent invoked a financial API operation.',
      howProtected:
        'Protected with idempotency keys and compensating refund hooks on rollback.',
      rawToolName: rawTool,
    };
  }

  if (normalizedTool.includes('provision_resource')) {
    return {
      title:
        tx.status === 'ROLLED_BACK'
          ? 'Cleaned up cloud resource'
          : 'Provisioned cloud resource',
      statusPill: fallbackPill,
      whatHappened: 'The AI agent modified cloud infrastructure state.',
      howProtected: 'Tracked with automatic teardown compensation if rewound.',
      rawToolName: rawTool,
    };
  }

  if (normalizedTool.includes('github') || normalizedTool.includes('merge')) {
    return {
      title:
        normalizedTool.includes('merge')
          ? 'Merged isolated agent branches'
          : 'Pushed repository changes',
      statusPill: fallbackPill,
      whatHappened: `The AI agent updated code state on ${tx.target || 'the repository'}.`,
      howProtected: 'Verified syntax and cross-file contracts before updating live state.',
      rawToolName: rawTool,
    };
  }

  const words = normalizedTool
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  const friendlyTitle = words.join(' ') || 'Completed agent action';

  return {
    title: friendlyTitle,
    statusPill: fallbackPill,
    whatHappened: tx.summary || `The AI agent acted on ${tx.target}.`,
    howProtected:
      tx.status === 'ROLLED_BACK'
        ? 'Rewind reversed this action and restored prior workspace state.'
        : 'Rewind recorded a verifiable checkpoint for this action.',
    rawToolName: rawTool,
  };
}

export function MonitoringConsole({ session, selectedTxId }: MonitoringConsoleProps) {
  const liveSnapshot = useRewindStore((s) => s.liveSnapshot);
  const actionNotice = useRewindStore((s) => s.actionNotice);
  const rogueTraceRunning = useRewindStore((s) => s.rogueTraceRunning);
  const setActiveConsoleView = useRewindStore((s) => s.setActiveConsoleView);
  const setActionNotice = useRewindStore((s) => s.setActionNotice);
  const selectTransaction = useRewindStore((s) => s.selectTransaction);
  const simulateRogueAgent = useRewindStore((s) => s.simulateRogueAgent);
  const rewindToCheckpoint = useRewindStore((s) => s.rewindToCheckpoint);
  const resetActiveSession = useRewindStore((s) => s.resetActiveSession);

  const [activityFilter, setActivityFilter] = useState<ActivityFilter>('ALL');
  const [techDetailsOpen, setTechDetailsOpen] = useState(false);
  const [actionCenterOpen, setActionCenterOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);

  const { totalPending, pendingApproval } = getActionCenterCounts(liveSnapshot);
  const prevPendingApprovalId = useRef<string | null>(null);

  useEffect(() => {
    const curId = pendingApproval?.id ?? null;
    if (curId && curId !== prevPendingApprovalId.current) {
      setActionCenterOpen(true);
    }
    prevPendingApprovalId.current = curId;
  }, [pendingApproval?.id]);

  const checkpointsById = useMemo(
    () => new Map((liveSnapshot?.checkpoints ?? []).map((c) => [c.id, c])),
    [liveSnapshot?.checkpoints],
  );

  const enrichedItems = useMemo(() => {
    return session.transactions.map((tx) => {
      const raw = tx.sourceCheckpointId ? checkpointsById.get(tx.sourceCheckpointId) : undefined;
      return {
        tx,
        raw,
        translated: translateCheckpointToEnglish(tx, raw),
      };
    });
  }, [session.transactions, checkpointsById]);

  const filteredItems = useMemo(() => {
    if (activityFilter === 'ALL') return enrichedItems;
    return enrichedItems.filter((item) => item.translated.statusPill === activityFilter);
  }, [enrichedItems, activityFilter]);

  const selectedItem = useMemo(() => {
    return (
      filteredItems.find((i) => i.tx.id === selectedTxId) ??
      enrichedItems.find((i) => i.tx.id === selectedTxId) ??
      filteredItems[filteredItems.length - 1] ??
      enrichedItems[enrichedItems.length - 1]
    );
  }, [filteredItems, enrichedItems, selectedTxId]);

  useEffect(() => {
    setTechDetailsOpen(false);
  }, [selectedItem?.tx.id]);

  // 4-Card Summary Metrics
  const threatsBlockedCount = useMemo(() => {
    return enrichedItems.filter(
      (i) =>
        i.translated.statusPill === 'Blocked' ||
        i.translated.statusPill === 'Sandboxed' ||
        Boolean(i.tx.promptInjection?.findingsCount),
    ).length;
  }, [enrichedItems]);

  const actionsRewoundCount = useMemo(() => {
    return enrichedItems.filter((i) => i.tx.status === 'ROLLED_BACK').length;
  }, [enrichedItems]);

  const avgRewindSpeedLabel = useMemo(() => {
    const rewound = enrichedItems.filter((i) => i.tx.status === 'ROLLED_BACK');
    const source = rewound.length > 0 ? rewound : enrichedItems;
    if (source.length === 0) return '0.0ms';
    const avg = source.reduce((acc, i) => acc + i.tx.latencyMs, 0) / source.length;
    return `${avg.toFixed(1)}ms`;
  }, [enrichedItems]);

  const statusDot = (pill: ExecutivePill) => {
    if (pill === 'Saved') return 'bg-[#10B981]';
    if (pill === 'Blocked') return 'bg-[#EF4444]';
    if (pill === 'Sandboxed') return 'bg-[#A5E8F7]';
    return 'bg-[#CBD5E1]';
  };

  const handleExportPostmortem = () => {
    const now = new Date();
    const ts = now.toISOString().replace(/[:.]/g, '-');
    const filename = `rewind-postmortem-${ts}.md`;

    const total = session.transactions.length;
    const blockedCount = threatsBlockedCount;
    const rolledBackCount = actionsRewoundCount;
    const latencyMs =
      liveSnapshot?.metrics?.timeLostToFailuresMs ??
      liveSnapshot?.lastRunMetrics?.durationMs ??
      (session.transactions.find((t) => t.status === 'ROLLED_BACK')?.latencyMs ?? 0);

    const incidentItems = enrichedItems.filter(
      (i) =>
        i.translated.statusPill === 'Blocked' ||
        i.translated.statusPill === 'Rewound' ||
        i.translated.statusPill === 'Sandboxed',
    );

    const barrierItems = liveSnapshot?.commitBarrier ?? [];
    const webhookDeliveries = liveSnapshot?.webhookDeliveries ?? [];

    const lines: string[] = [
      '# Rewind Incident Postmortem',
      '',
      `- Generated: ${now.toISOString()}`,
      `- Session: ${session.label}`,
      `- Tenant: ${liveSnapshot?.tenantId ?? 'sample'}`,
      `- Workspace: ${liveSnapshot?.workspaceRoot ?? './rewind-workspace'}`,
      '',
      '## Session Summary',
      '',
      `- Total Checkpoints: ${total}`,
      `- Threats Blocked / Sandboxed: ${blockedCount}`,
      `- Rollbacks Executed: ${rolledBackCount}`,
      `- Rollback Latency: ${latencyMs} ms`,
      '',
      '## Caught Incidents',
      '',
    ];

    if (incidentItems.length === 0) {
      lines.push('No blocked or rolled-back incidents recorded in this session.', '');
    } else {
      for (const { tx, raw, translated } of incidentItems) {
        const diffOrPayload =
          raw?.action.unifiedDiff ?? JSON.stringify(raw?.action.input ?? tx.postState, null, 2);

        lines.push(`### ${translated.title} (${translated.statusPill})`);
        lines.push(`- Tool: \`${translated.rawToolName}\` (${tx.checkpointId})`);
        lines.push(`- Target: \`${tx.target}\``);
        lines.push(`- What Happened: ${translated.whatHappened}`);
        lines.push(`- Protection: ${translated.howProtected}`);
        lines.push('', '```diff', diffOrPayload, '```', '');
      }
    }

    lines.push('## Commit Barrier Status', '');
    if (barrierItems.length === 0 && webhookDeliveries.length === 0) {
      lines.push('No queued or dispatched Commit Barrier items.', '');
    } else {
      for (const item of barrierItems) {
        lines.push(
          `- \`${item.queueId}\` (${item.toolName} @ ${item.checkpointId}): **${item.status}**`,
        );
      }
      for (const d of webhookDeliveries) {
        lines.push(`- \`${d.id}\` (${d.url}): **HTTP ${d.statusCode} (${d.ok ? 'ok' : 'failed'})**`);
      }
      lines.push('');
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setActionNotice(`Downloaded ${filename}`);
  };

  const showResetButton =
    (session.isLive && session.transactions.length > 0) || (session.isModified && !session.isLive);

  return (
    <div className="flex-1 min-h-0 w-full overflow-y-auto">
      <div className="max-w-[1480px] mx-auto px-6 pt-6 pb-10 space-y-6">
        {/* 4-Card Executive Summary Row */}
        <section
          aria-label="Runtime Protection Summary"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5"
        >
          <div className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-2">
            <div className="text-sm text-[#94A3B8]">Protection Status</div>
            <div className="flex items-center gap-2.5 text-lg font-semibold text-[#F4F8FF]">
              <span
                aria-hidden="true"
                className="w-2.5 h-2.5 rounded-full bg-[#10B981] shrink-0"
              />
              <span>{session.isLive ? 'Active · Watching' : 'Sample Preview'}</span>
            </div>
          </div>

          <div className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-2">
            <div className="text-sm text-[#94A3B8]">Threats Blocked</div>
            <div className="font-mono text-2xl font-bold text-[#F4F8FF] tabular-nums">
              {threatsBlockedCount}
            </div>
          </div>

          <div className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-2">
            <div className="text-sm text-[#94A3B8]">Actions Rewound</div>
            <div className="font-mono text-2xl font-bold text-[#F4F8FF] tabular-nums">
              {actionsRewoundCount}
            </div>
          </div>

          <div className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-2">
            <div className="text-sm text-[#94A3B8]">Avg. Rewind Speed</div>
            <div className="font-mono text-2xl font-bold text-[#F4F8FF] tabular-nums">
              {avgRewindSpeedLabel}
            </div>
          </div>
        </section>

        {/* Empty State vs Clean 2-Column Executive Dashboard */}
        {session.transactions.length === 0 ? (
          <section className="py-10 flex items-center justify-center">
            <div className="w-full max-w-xl bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.16] p-8 space-y-6 text-center">
              <div className="space-y-2">
                <h1 className="font-display text-xl font-bold text-[#F4F8FF]">
                  Ready to Protect Your Workspace
                </h1>
                <p className="text-sm text-[#94A3B8]">
                  Rewind monitors every agent file change, web scan, and outbound call with instant rollback.
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-4">
                <button
                  type="button"
                  disabled={rogueTraceRunning}
                  onClick={() => void simulateRogueAgent()}
                  className="icy-crystal-cta px-5 py-2.5 text-sm font-semibold cursor-pointer disabled:opacity-60"
                >
                  {rogueTraceRunning ? 'Running Demo...' : 'Run Rogue Agent Demo'}
                </button>

                <button
                  type="button"
                  onClick={() => setActiveConsoleView('connect')}
                  className="px-5 py-2.5 border border-[#C3E4F2]/[0.18] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm font-medium text-[#F4F8FF] cursor-pointer"
                >
                  Connect Your Agent
                </button>
              </div>

              {actionNotice && <p className="text-sm text-[#CBD5E1]">{actionNotice}</p>}
            </div>
          </section>
        ) : (
          <>
            {/* Executive Action Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-4 pb-2 border-b border-[#C3E4F2]/[0.12]">
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-3 text-base font-semibold text-[#F4F8FF]">
                  <span>{session.label}</span>
                  <span className="text-sm font-normal text-[#94A3B8]">
                    {session.transactions.length} events
                  </span>
                </div>
                {actionNotice && (
                  <p className="text-sm text-[#A5E8F7] truncate">{actionNotice}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={handleExportPostmortem}
                  className="inline-flex items-center gap-2 px-3.5 py-2 border border-[#C3E4F2]/[0.16] bg-[#070B12] hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-4 h-4 text-[#94A3B8]" />
                  <span>Export</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActionCenterOpen(true)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 border border-[#C3E4F2]/[0.16] bg-[#070B12] hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer whitespace-nowrap"
                >
                  <ShieldAlert className="w-4 h-4 text-[#94A3B8]" />
                  <span>Action Center</span>
                  <span className="px-2 py-0.5 bg-[#04060A] border border-[#C3E4F2]/[0.16] font-mono text-sm tabular-nums">
                    {totalPending}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setWorkspaceOpen((v) => !v)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 border border-[#C3E4F2]/[0.16] bg-[#070B12] hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer whitespace-nowrap"
                >
                  {workspaceOpen ? (
                    <PanelRightClose className="w-4 h-4 text-[#94A3B8]" />
                  ) : (
                    <PanelRightOpen className="w-4 h-4 text-[#94A3B8]" />
                  )}
                  <span>Workspace</span>
                </button>

                <button
                  type="button"
                  disabled={rogueTraceRunning}
                  onClick={() => void simulateRogueAgent()}
                  className="px-3.5 py-2 border border-[#C3E4F2]/[0.16] bg-[#070B12] hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  {rogueTraceRunning ? 'Running Demo...' : 'Run Rogue Agent Demo'}
                </button>

                {showResetButton && (
                  <button
                    type="button"
                    onClick={() => void resetActiveSession()}
                    className="inline-flex items-center gap-2 px-3.5 py-2 border border-[#C3E4F2]/[0.16] bg-[#070B12] hover:border-[#C3E4F2]/40 text-sm text-[#94A3B8] hover:text-white cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>

            {/* 2-Column Executive Layout (+ Optional Workspace Sidebar) */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              <div className={workspaceOpen ? 'xl:col-span-8' : 'xl:col-span-12'}>
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Left Column: Plain-English Activity Feed */}
                  <section className="lg:col-span-5 bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] overflow-hidden">
                    <div className="p-6 py-4 border-b border-[#C3E4F2]/[0.12] flex flex-wrap items-center justify-between gap-3">
                      <h2 className="text-base font-semibold text-[#F4F8FF]">Activity Feed</h2>

                      <div className="flex flex-wrap items-center gap-1 bg-[#04060A]/80 p-1 border border-[#C3E4F2]/[0.12]">
                        {FILTER_OPTIONS.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() => setActivityFilter(opt)}
                            className={`px-2.5 py-1 text-sm cursor-pointer transition-colors ${
                              activityFilter === opt
                                ? 'bg-[#070B12] text-[#F4F8FF] font-semibold'
                                : 'text-[#94A3B8] hover:text-[#F4F8FF]'
                            }`}
                          >
                            {opt === 'ALL' ? 'All' : opt}
                          </button>
                        ))}
                      </div>
                    </div>

                    {filteredItems.length === 0 ? (
                      <div className="p-6 text-center text-sm text-[#94A3B8]">
                        No matching activity
                      </div>
                    ) : (
                      <div className="divide-y divide-[#C3E4F2]/[0.08] max-h-[520px] overflow-y-auto">
                        {filteredItems.map(({ tx, translated }) => {
                          const isSelected = selectedItem?.tx.id === tx.id;
                          return (
                            <button
                              key={tx.id}
                              type="button"
                              onClick={() => selectTransaction(tx.id)}
                              className={`w-full px-6 py-4 text-left flex items-center justify-between gap-4 transition-colors cursor-pointer ${
                                isSelected ? 'bg-[#04060A]/90' : 'hover:bg-[#04060A]/45'
                              }`}
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="text-sm font-semibold text-[#F4F8FF] truncate">
                                  {translated.title}
                                </div>
                                <div className="text-sm text-[#94A3B8] tabular-nums">
                                  {tx.timestamp} · {tx.latencyMs}ms
                                </div>
                              </div>

                              <span className="inline-flex items-center gap-2 px-3 py-1 border border-[#C3E4F2]/[0.16] bg-[#04060A]/75 text-sm text-[#CBD5E1] shrink-0">
                                <span
                                  aria-hidden="true"
                                  className={`w-2 h-2 rounded-full ${statusDot(translated.statusPill)}`}
                                />
                                <span>{translated.statusPill}</span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* Right Column: Clean Event Summary Card */}
                  {selectedItem && (
                    <section className="lg:col-span-7 bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-6">
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="space-y-2 min-w-0">
                          <span className="inline-flex items-center gap-2 px-3 py-1 border border-[#C3E4F2]/[0.16] bg-[#04060A]/75 text-sm text-[#CBD5E1]">
                            <span
                              aria-hidden="true"
                              className={`w-2 h-2 rounded-full ${statusDot(selectedItem.translated.statusPill)}`}
                            />
                            <span>{selectedItem.translated.statusPill}</span>
                          </span>
                          <h2 className="font-display text-xl font-bold text-[#F4F8FF]">
                            {selectedItem.translated.title}
                          </h2>
                        </div>

                        <div className="text-sm text-[#94A3B8] tabular-nums shrink-0">
                          {selectedItem.tx.timestamp} · {selectedItem.tx.latencyMs}ms
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-5">
                        <div className="p-5 border border-[#C3E4F2]/[0.12] bg-[#04060A]/70 space-y-1.5">
                          <div className="text-sm font-semibold text-[#94A3B8]">What Happened</div>
                          <p className="text-sm text-[#F4F8FF] leading-relaxed">
                            {selectedItem.translated.whatHappened}
                          </p>
                        </div>

                        <div className="p-5 border border-[#C3E4F2]/[0.12] bg-[#04060A]/70 space-y-1.5">
                          <div className="text-sm font-semibold text-[#94A3B8]">
                            How Rewind Protected You
                          </div>
                          <p className="text-sm text-[#F4F8FF] leading-relaxed">
                            {selectedItem.translated.howProtected}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[#C3E4F2]/[0.1]">
                        {selectedItem.tx.status === 'ROLLED_BACK' ? (
                          <button
                            type="button"
                            disabled
                            className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#C3E4F2]/[0.14] bg-[#04060A]/60 text-sm font-medium text-[#64748B] cursor-not-allowed"
                          >
                            <RotateCcw className="w-4 h-4" />
                            <span>Rewind to this point</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void rewindToCheckpoint(selectedItem.tx.id)}
                            className="icy-crystal-cta inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold cursor-pointer"
                          >
                            <RotateCcw className="w-4 h-4" />
                            <span>Rewind to this point</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => setTechDetailsOpen((v) => !v)}
                          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#94A3B8] hover:text-[#F4F8FF] cursor-pointer"
                        >
                          {techDetailsOpen ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                          <span>View Technical Details</span>
                        </button>
                      </div>

                      {techDetailsOpen && (
                        <div className="p-5 border border-[#C3E4F2]/[0.12] bg-[#04060A]/85 space-y-4">
                          <div className="flex flex-wrap items-center gap-4 font-mono text-sm text-[#CBD5E1]">
                            <span>Tool: {selectedItem.translated.rawToolName}</span>
                            <span>· Checkpoint: {selectedItem.tx.checkpointId}</span>
                            <span>· Target: {selectedItem.tx.target}</span>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="p-4 border border-[#C3E4F2]/[0.1] bg-[#070B12] max-h-64 overflow-y-auto">
                              <div className="text-sm font-medium text-[#94A3B8] mb-2">
                                Pre-State
                              </div>
                              <pre className="font-mono text-sm text-[#CBD5E1] m-0 whitespace-pre-wrap break-all">
                                {JSON.stringify(selectedItem.tx.preState, null, 2)}
                              </pre>
                            </div>

                            <div className="p-4 border border-[#C3E4F2]/[0.1] bg-[#070B12] max-h-64 overflow-y-auto">
                              <div className="text-sm font-medium text-[#94A3B8] mb-2">
                                Post-State
                              </div>
                              <pre className="font-mono text-sm text-[#F4F8FF] m-0 whitespace-pre-wrap break-all">
                                {JSON.stringify(selectedItem.tx.postState, null, 2)}
                              </pre>
                            </div>
                          </div>
                        </div>
                      )}
                    </section>
                  )}
                </div>
              </div>

              {workspaceOpen && (
                <div className="xl:col-span-4">
                  <WorkspaceInspectorSidebar snapshot={liveSnapshot} />
                </div>
              )}
            </div>
          </>
        )}
      </div>

      <ActionCenterDrawer
        open={actionCenterOpen}
        onClose={() => setActionCenterOpen(false)}
        snapshot={liveSnapshot}
      />
    </div>
  );
}
