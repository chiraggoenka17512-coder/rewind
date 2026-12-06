import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  GitMerge,
  Play,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { Checkpoint, KernelSnapshot, SemanticMergeReport } from '../../server/types';
import { useRewindStore } from '../store/useRewindStore';
import { apiFetchJson } from '../utils/apiFetch';
import { BenchmarkPanel } from './BenchmarkPanel';

interface BranchesMergePanelProps {
  snapshot: KernelSnapshot | null;
}

type BranchesSubTab = 'cow' | 'benchmark';

export function BranchesMergePanel({ snapshot }: BranchesMergePanelProps) {
  const setLiveSnapshot = useRewindStore((s) => s.setLiveSnapshot);
  const setActionNotice = useRewindStore((s) => s.setActionNotice);

  const [subTab, setSubTab] = useState<BranchesSubTab>('cow');
  const [autoReconcile, setAutoReconcile] = useState(true);
  const [runningParallel, setRunningParallel] = useState(false);
  const [runningManualAst, setRunningManualAst] = useState(false);
  const [merging, setMerging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastReport, setLastReport] = useState<SemanticMergeReport | null>(null);

  const branches = Object.values(snapshot?.branches ?? {});
  const speculativeBranches = branches.filter((b) => b.branchId !== 'branch_1');
  const activeMergeable = speculativeBranches.filter(
    (b) => b.status === 'active' || b.status === 'conflict_blocked',
  );

  const latestMergeCheckpoint: Checkpoint | undefined = [...(snapshot?.checkpoints ?? [])]
    .reverse()
    .find((c) => Boolean(c.action.semanticMergeReport));

  const displayedReport = lastReport ?? latestMergeCheckpoint?.action.semanticMergeReport ?? null;

  const handleRunParallelPreset = async () => {
    setRunningParallel(true);
    setError(null);
    try {
      const res = await apiFetchJson<{
        report: SemanticMergeReport;
        snapshot: KernelSnapshot;
      }>('/api/agent/run-parallel', {
        method: 'POST',
        body: JSON.stringify({
          presetId: 'parallel-pricing-checkout-conflict',
          autoReconcile,
          freshStart: true,
        }),
      });
      setLiveSnapshot(res.snapshot);
      setLastReport(res.report);
      setActionNotice(res.report.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningParallel(false);
    }
  };

  const handleRunDeterministicAstDemo = async () => {
    setRunningManualAst(true);
    setError(null);
    try {
      await apiFetchJson<{ snapshot: KernelSnapshot }>('/api/reset', {
        method: 'POST',
        body: JSON.stringify({ resetFiles: true, preserveBenchmark: true }),
      });

      const forkA = await apiFetchJson<{ branch: { branchId: string } }>('/api/branches/fork', {
        method: 'POST',
        body: JSON.stringify({ agentId: 'pricing-refactor' }),
      });
      const forkB = await apiFetchJson<{ branch: { branchId: string } }>('/api/branches/fork', {
        method: 'POST',
        body: JSON.stringify({ agentId: 'checkout-caller' }),
      });

      const branchA = forkA.branch.branchId;
      const branchB = forkB.branch.branchId;

      await apiFetchJson('/api/tools/call', {
        method: 'POST',
        body: JSON.stringify({
          toolName: 'fs_write_file',
          branchId: branchA,
          agentId: 'pricing-refactor',
          args: {
            path: 'src/pricing.ts',
            content: [
              'export function calculateTotal(subtotal: number, regionTaxRate: number): number {',
              '  return Math.round(subtotal * (1 + regionTaxRate));',
              '}',
              '',
            ].join('\n'),
          },
        }),
      });

      await apiFetchJson('/api/tools/call', {
        method: 'POST',
        body: JSON.stringify({
          toolName: 'fs_write_file',
          branchId: branchB,
          agentId: 'checkout-caller',
          args: {
            path: 'src/checkout.ts',
            content: [
              "import { calculateTotal } from './pricing.ts';",
              '',
              'export function buildCheckoutTotal(subtotal: number): number {',
              '  return calculateTotal(subtotal);',
              '}',
              '',
            ].join('\n'),
          },
        }),
      });

      const mergeRes = await apiFetchJson<{
        report: SemanticMergeReport;
        snapshot: KernelSnapshot;
      }>('/api/branches/merge', {
        method: 'POST',
        body: JSON.stringify({
          sourceBranchIds: [branchA, branchB],
          targetBranchId: 'branch_1',
          autoReconcile,
        }),
      });

      setLiveSnapshot(mergeRes.snapshot);
      setLastReport(mergeRes.report);
      setActionNotice(mergeRes.report.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningManualAst(false);
    }
  };

  const handleForkEmptyBranch = async () => {
    setError(null);
    try {
      const res = await apiFetchJson<{ branch: { branchId: string }; snapshot: KernelSnapshot }>(
        '/api/branches/fork',
        {
          method: 'POST',
          body: JSON.stringify({ agentId: `agent-${branches.length + 1}` }),
        },
      );
      setLiveSnapshot(res.snapshot);
      setActionNotice(`Forked ${res.branch.branchId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleMergeActive = async () => {
    if (activeMergeable.length === 0) return;
    setMerging(true);
    setError(null);
    try {
      const res = await apiFetchJson<{
        report: SemanticMergeReport;
        snapshot: KernelSnapshot;
      }>('/api/branches/merge', {
        method: 'POST',
        body: JSON.stringify({
          sourceBranchIds: activeMergeable.map((b) => b.branchId),
          targetBranchId: 'branch_1',
          autoReconcile,
        }),
      });
      setLiveSnapshot(res.snapshot);
      setLastReport(res.report);
      setActionNotice(res.report.summary);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMerging(false);
    }
  };

  const handleDiscardBranch = async (branchId: string) => {
    setError(null);
    try {
      const res = await apiFetchJson<{ snapshot: KernelSnapshot }>('/api/branches/discard', {
        method: 'POST',
        body: JSON.stringify({ branchId }),
      });
      setLiveSnapshot(res.snapshot);
      setActionNotice(`Discarded ${branchId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-5xl mx-auto p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="font-display text-xl font-bold tracking-[-0.02em] text-[#F4F8FF]">
            Branches
          </h1>

          <div className="flex items-center bg-[#070B12] p-1 border border-[#C3E4F2]/[0.14]">
            <button
              type="button"
              onClick={() => setSubTab('cow')}
              className={`px-4 py-1.5 text-sm font-medium cursor-pointer transition-colors ${
                subTab === 'cow'
                  ? 'bg-[#04060A] text-[#F4F8FF]'
                  : 'text-[#94A3B8] hover:text-[#F4F8FF]'
              }`}
            >
              CoW Branches &amp; Merge
            </button>
            <button
              type="button"
              onClick={() => setSubTab('benchmark')}
              className={`px-4 py-1.5 text-sm font-medium cursor-pointer transition-colors ${
                subTab === 'benchmark'
                  ? 'bg-[#04060A] text-[#F4F8FF]'
                  : 'text-[#94A3B8] hover:text-[#F4F8FF]'
              }`}
            >
              Benchmark
            </button>
          </div>
        </div>

        {subTab === 'benchmark' ? (
          <BenchmarkPanel snapshot={snapshot} />
        ) : (
          <div className="space-y-5">
            <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="text-base font-semibold text-[#F4F8FF] flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-[#94A3B8]" />
                  <span>AST Semantic Merge</span>
                </div>

                <label className="inline-flex items-center gap-2 text-sm text-[#CBD5E1] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoReconcile}
                    onChange={(e) => setAutoReconcile(e.target.checked)}
                    className="w-4 h-4 accent-[#A5E8F7]"
                  />
                  <span>Auto-Reconcile</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={runningParallel || runningManualAst}
                  onClick={() => void handleRunParallelPreset()}
                  className="icy-crystal-cta inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="w-4 h-4 text-[#A5F3FC]" />
                  <span>{runningParallel ? 'Running...' : 'Run Parallel Agents'}</span>
                </button>

                <button
                  type="button"
                  disabled={runningParallel || runningManualAst}
                  onClick={() => void handleRunDeterministicAstDemo()}
                  className="inline-flex items-center gap-2 px-4 py-2 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm font-medium text-[#F4F8FF] cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-4 h-4 text-[#94A3B8]" />
                  <span>{runningManualAst ? 'Testing...' : 'Test AST Conflict'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleForkEmptyBranch()}
                  className="inline-flex items-center gap-2 px-4 py-2 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#CBD5E1] hover:text-white cursor-pointer"
                >
                  <GitBranch className="w-4 h-4" />
                  <span>Fork</span>
                </button>

                {activeMergeable.length > 0 && (
                  <button
                    type="button"
                    disabled={merging}
                    onClick={() => void handleMergeActive()}
                    className="inline-flex items-center gap-2 px-4 py-2 border border-[#C3E4F2]/[0.25] bg-[#04060A] hover:border-[#A5E8F7]/60 text-sm font-semibold text-[#F4F8FF] cursor-pointer disabled:opacity-50"
                  >
                    <GitMerge className="w-4 h-4 text-[#A5E8F7]" />
                    <span>{merging ? 'Merging...' : `Merge (${activeMergeable.length})`}</span>
                  </button>
                )}
              </div>

              {error && (
                <div className="p-3.5 border border-[#C3E4F2]/[0.2] bg-[#04060A] text-sm text-[#FCA5A5]">
                  {error}
                </div>
              )}
            </section>

            {/* Branches List */}
            <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] overflow-hidden">
              <div className="px-6 py-4 border-b border-[#C3E4F2]/[0.12] flex items-center justify-between text-sm text-[#94A3B8]">
                <span className="font-semibold text-[#F4F8FF]">Active Branches</span>
                <span className="font-mono">{branches.length}</span>
              </div>

              <div className="divide-y divide-[#C3E4F2]/[0.08]">
                {branches.map((br) => (
                  <div
                    key={br.branchId}
                    className="px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-sm"
                  >
                    <div className="flex items-center gap-3 flex-wrap">
                      <span className="font-mono text-[#F4F8FF] font-semibold">
                        {br.branchId}
                      </span>
                      {br.agentId && <span className="text-[#CBD5E1]">{br.agentId}</span>}
                      <span className="font-mono text-sm px-2.5 py-0.5 border border-[#C3E4F2]/[0.16] bg-[#04060A]/75 text-[#94A3B8]">
                        {br.status}
                      </span>
                      <span className="font-mono text-sm text-[#94A3B8]">
                        {br.baseCheckpointId} → {br.headCheckpointId}
                      </span>
                    </div>

                    {br.branchId !== 'branch_1' &&
                      br.status !== 'discarded' &&
                      br.status !== 'merged' && (
                        <button
                          type="button"
                          onClick={() => void handleDiscardBranch(br.branchId)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#CBD5E1] cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                          <span>Discard</span>
                        </button>
                      )}
                  </div>
                ))}
              </div>
            </section>

            {/* AST Merge Report */}
            {displayedReport && (
              <section className="p-6 border border-[#C3E4F2]/[0.16] bg-[#070B12]/80 space-y-4">
                <div className="flex items-center justify-between gap-3 text-base font-semibold">
                  <div className="flex items-center gap-2.5">
                    {displayedReport.passed ? (
                      <>
                        <CheckCircle2 className="w-5 h-5 text-[#A5E8F7]" />
                        <span className="text-[#F4F8FF]">AST Merge Passed</span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-5 h-5 text-[#FCA5A5]" />
                        <span className="text-[#FCA5A5]">
                          AST Blocked ({displayedReport.conflicts.length})
                        </span>
                      </>
                    )}
                  </div>
                  {displayedReport.reconciledByAi && (
                    <span className="text-sm px-2.5 py-0.5 border border-[#C3E4F2]/[0.18] text-[#CBD5E1]">
                      Reconciled
                    </span>
                  )}
                </div>

                {displayedReport.conflicts.length > 0 && (
                  <div className="space-y-3">
                    {displayedReport.conflicts.map((c, idx) => (
                      <div
                        key={idx}
                        className="p-4 bg-[#04060A]/85 border border-[#C3E4F2]/[0.16] text-sm space-y-1"
                      >
                        <div className="font-mono text-[#FCA5A5] font-semibold">
                          [{c.kind}] {c.file}
                          {c.symbol ? `#${c.symbol}` : ''} ({c.branchA} ↔ {c.branchB})
                        </div>
                        <div className="text-[#CBD5E1]">{c.details}</div>
                      </div>
                    ))}
                  </div>
                )}

                {latestMergeCheckpoint?.action.unifiedDiff && (
                  <pre className="p-4 bg-[#04060A]/90 border border-[#C3E4F2]/[0.12] font-mono text-sm text-[#CBD5E1] overflow-x-auto max-h-56 m-0">
                    {latestMergeCheckpoint.action.unifiedDiff}
                  </pre>
                )}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
