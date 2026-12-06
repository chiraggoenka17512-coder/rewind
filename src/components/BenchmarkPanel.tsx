import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Gauge, Play, Sparkles } from 'lucide-react';
import type { BenchmarkTrialResult, KernelSnapshot } from '../../server/types';
import { useRewindStore } from '../store/useRewindStore';
import { apiFetchJson } from '../utils/apiFetch';

interface BenchmarkPanelProps {
  snapshot: KernelSnapshot | null;
}

function TrialCard({ trial }: { trial: BenchmarkTrialResult }) {
  const isRewind = trial.mode === 'rewind_checkpoint';
  return (
    <div className="p-6 border border-[#C3E4F2]/[0.14] bg-[#04060A]/75 space-y-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="font-semibold text-[#F4F8FF]">{trial.label}</span>
        {trial.finalStateCorrect ? (
          <span className="inline-flex items-center gap-1.5 text-[#CBD5E1]">
            <CheckCircle2 className="w-4 h-4 text-[#A5E8F7]" />
            <span>CLEAN</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-[#FCA5A5]">
            <AlertTriangle className="w-4 h-4" />
            <span>CORRUPTED</span>
          </span>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <dt className="text-[#94A3B8]">Latency</dt>
          <dd className="font-mono text-[#F4F8FF] font-semibold tabular-nums">
            {trial.durationMs} ms
          </dd>
        </div>
        <div>
          <dt className="text-[#94A3B8]">Tokens</dt>
          <dd className="font-mono text-[#F4F8FF] font-semibold tabular-nums">
            {trial.totalTokens.toLocaleString()}
          </dd>
        </div>
        <div>
          <dt className="text-[#94A3B8]">Payments (Live / Refunded)</dt>
          <dd className="font-mono text-[#CBD5E1] tabular-nums">
            {trial.activePaymentsCount} / {trial.refundedPaymentsCount}
          </dd>
        </div>
        <div>
          <dt className="text-[#94A3B8]">Resources (Live / Deleted)</dt>
          <dd className="font-mono text-[#CBD5E1] tabular-nums">
            {trial.activeResourcesCount} / {trial.deletedResourcesCount}
          </dd>
        </div>
        <div>
          <dt className="text-[#94A3B8]">Rewinds / Undo</dt>
          <dd className={`font-mono ${isRewind ? 'text-[#A5E8F7]' : 'text-[#94A3B8]'}`}>
            {trial.rewindCount} / {trial.compensatedActions}
          </dd>
        </div>
        <div>
          <dt className="text-[#94A3B8]">Workspace Files</dt>
          <dd className="font-mono text-[#CBD5E1] tabular-nums">{trial.workspaceFileCount}</dd>
        </div>
      </dl>

      {trial.integrityIssues.length > 0 && (
        <div className="p-3.5 bg-[#04060A] border border-[#C3E4F2]/[0.16] space-y-1 font-mono text-sm text-[#FCA5A5]">
          {trial.integrityIssues.map((issue, idx) => (
            <div key={idx}>• {issue}</div>
          ))}
        </div>
      )}
    </div>
  );
}

export function BenchmarkPanel({ snapshot }: BenchmarkPanelProps) {
  const setLiveSnapshot = useRewindStore((s) => s.setLiveSnapshot);
  const setActionNotice = useRewindStore((s) => s.setActionNotice);

  const [runningBench, setRunningBench] = useState(false);
  const [runningAgent, setRunningAgent] = useState(false);
  const [agentPrompt, setAgentPrompt] = useState(
    'Onboard vendor "Nova Cloud Systems": inspect README.md & src/pricing.ts, write vendors/nova-cloud.md, provision nova-billing-worker, charge $450.00, finalize reports/summary.md.',
  );
  const [error, setError] = useState<string | null>(null);

  const report = snapshot?.benchmark ?? null;

  const handleRunBenchmark = async () => {
    setRunningBench(true);
    setError(null);
    try {
      const res = await apiFetchJson<{ snapshot: KernelSnapshot }>('/api/benchmark/run', {
        method: 'POST',
        body: JSON.stringify({ injectFailureAtStep: 11 }),
      });
      setLiveSnapshot(res.snapshot);
      setActionNotice('A/B Benchmark completed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningBench(false);
    }
  };

  const handleRunLiveAgent = async () => {
    setRunningAgent(true);
    setError(null);
    try {
      const res = await apiFetchJson<{
        stepsExecuted: number;
        compensatedActions: number;
        snapshot: KernelSnapshot;
      }>('/api/agent/run', {
        method: 'POST',
        body: JSON.stringify({ prompt: agentPrompt, injectFailureAtStep: 11, freshStart: true }),
      });
      setLiveSnapshot(res.snapshot);
      setActionNotice(
        `Agent finished (${res.stepsExecuted} steps, ${res.compensatedActions} compensated).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningAgent(false);
    }
  };

  return (
    <div className="space-y-5">
      <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="text-base font-semibold text-[#F4F8FF] flex items-center gap-2">
            <Gauge className="w-4 h-4 text-[#94A3B8]" />
            <span>A/B Benchmark</span>
          </div>

          <button
            type="button"
            disabled={runningBench || runningAgent}
            onClick={() => void handleRunBenchmark()}
            className="icy-crystal-cta inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold cursor-pointer disabled:opacity-50"
          >
            <Play className="w-4 h-4 text-[#A5F3FC]" />
            <span>{runningBench ? 'Running...' : 'Run A/B Benchmark'}</span>
          </button>
        </div>

        {error && (
          <div className="p-3.5 border border-[#C3E4F2]/[0.2] bg-[#04060A] text-sm text-[#FCA5A5]">
            {error}
          </div>
        )}

        {report ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-4 font-mono text-sm text-[#CBD5E1]">
              <span>{report.model}</span>
              <span>· {report.status}</span>
              {report.timeSavedPercent !== null && (
                <span className="text-[#A5E8F7] font-semibold">
                  Time saved: {report.timeSavedPercent}%
                </span>
              )}
              {report.tokensSavedPercent !== null && (
                <span className="text-[#A5E8F7] font-semibold">
                  Tokens saved: {report.tokensSavedPercent}%
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {report.restartTrial && <TrialCard trial={report.restartTrial} />}
              {report.rewindTrial && <TrialCard trial={report.rewindTrial} />}
            </div>
          </div>
        ) : (
          <div className="p-4 border border-[#C3E4F2]/[0.12] bg-[#04060A]/75 text-sm text-[#94A3B8]">
            Compare full retry vs checkpoint resume using your Gemini key in Settings.
          </div>
        )}
      </section>

      <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-4">
        <div className="text-base font-semibold text-[#F4F8FF] flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#94A3B8]" />
          <span>Live Agent Runner</span>
        </div>
        <textarea
          rows={2}
          value={agentPrompt}
          onChange={(e) => setAgentPrompt(e.target.value)}
          className="w-full p-3.5 bg-[#04060A]/85 border border-[#C3E4F2]/[0.14] focus:border-[#67E8F9]/60 focus:outline-none font-mono text-sm text-[#F4F8FF]"
        />
        <button
          type="button"
          disabled={runningBench || runningAgent || !agentPrompt.trim()}
          onClick={() => void handleRunLiveAgent()}
          className="inline-flex items-center gap-2 px-4 py-2 border border-[#C3E4F2]/[0.18] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm font-medium text-[#F4F8FF] cursor-pointer disabled:opacity-50"
        >
          <Play className="w-4 h-4 text-[#94A3B8]" />
          <span>{runningAgent ? 'Executing...' : 'Run Live Agent'}</span>
        </button>
      </section>
    </div>
  );
}
