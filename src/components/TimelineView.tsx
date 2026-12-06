import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { RewindSession, TimelineStep } from '../data/rewindData';

interface TimelineViewProps {
  session: RewindSession;
  selectedStepId: string;
  onSelectStep: (stepId: string) => void;
  onManualRewindToStep: (stepId: string) => void;
  onOverrideForceDelete: (stepId: string) => void;
  onResetSession: () => void;
  isSimulatingLive: boolean;
  actionNotice: string | null;
}

export function TimelineView({
  session,
  selectedStepId,
  onSelectStep,
  onManualRewindToStep,
  onOverrideForceDelete,
  onResetSession,
  isSimulatingLive,
  actionNotice,
}: TimelineViewProps) {
  const [inspectorTab, setInspectorTab] = useState<'summary' | 'diff'>('summary');
  const stepRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const inspectorScrollRef = useRef<HTMLDivElement | null>(null);

  const backupsSaved = session.steps.filter((s) => s.outcome === 'backup').length;
  const autoRevertedCount = session.steps.filter(
    (s) => s.outcome === 'auto_reverted',
  ).length;
  const overriddenCount = session.steps.filter((s) => s.outcome === 'overridden').length;

  const selectedStep: TimelineStep | undefined =
    session.steps.find((s) => s.id === selectedStepId) ??
    session.steps[session.steps.length - 1];

  // Auto-scroll left timeline to active/caught step (e.g., Step 07) on load & session change
  useEffect(() => {
    if (!selectedStep?.id) return;
    const node = stepRefs.current[selectedStep.id];
    if (node) {
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    if (inspectorScrollRef.current) {
      inspectorScrollRef.current.scrollTop = 0;
    }
  }, [session.id, selectedStep?.id]);

  const selectedIdx = selectedStep
    ? session.steps.findIndex((s) => s.id === selectedStep.id)
    : -1;

  const subsequentActiveSteps =
    selectedIdx >= 0
      ? session.steps.slice(selectedIdx + 1).filter((s) => s.outcome !== 'manual_rewound')
      : [];

  const subsequentRange = (() => {
    if (subsequentActiveSteps.length === 0) return '';
    if (subsequentActiveSteps.length === 1) {
      return `Step ${subsequentActiveSteps[0].stepNumber}`;
    }
    return `Steps ${subsequentActiveSteps[0].stepNumber}–${subsequentActiveSteps[subsequentActiveSteps.length - 1].stepNumber}`;
  })();

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-[#09090B]">
      {/* Top Mission Strip */}
      <div className="px-6 py-4 border-b border-[#222227] bg-[#0E0E11] flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="font-mono text-[12px] uppercase tracking-wider text-[#8E8E98] shrink-0">
            TASK:
          </span>
          <span className="text-[15px] font-medium text-[#FAFAFA] truncate">
            {session.taskTitle}{' '}
            <span className="text-[#8E8E98] font-normal tabular-nums">
              ({session.steps.length} {session.steps.length === 1 ? 'action' : 'actions'})
            </span>
          </span>
          {isSimulatingLive && (
            <span className="font-mono text-[12px] text-[#F59E0B] whitespace-nowrap">
              · Streaming live...
            </span>
          )}
        </div>

        {/* Strict 60-30-10 Stats: Monochrome stats + Single Warm Amber highlight */}
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <span className="text-[#D4D4D8] tabular-nums">
            {backupsSaved} {backupsSaved === 1 ? 'Backup Saved' : 'Backups Saved'}
          </span>

          <span aria-hidden="true" className="text-[#3A3A44]">
            ·
          </span>

          <span className="text-[#8E8E98]">
            {overriddenCount > 0 ? 'Manual Override Applied' : 'Workspace Clean'}
          </span>

          {autoRevertedCount > 0 && (
            <>
              <span aria-hidden="true" className="text-[#3A3A44]">
                ·
              </span>
              <span className="inline-flex items-center gap-2 text-[#F59E0B] font-medium tabular-nums">
                <span className="w-2 h-2 rounded-full bg-[#F59E0B]" />
                {autoRevertedCount}{' '}
                {autoRevertedCount === 1
                  ? 'Mistake Caught & Auto-Reverted'
                  : 'Mistakes Caught & Auto-Reverted'}
              </span>
            </>
          )}

          {session.isModified && (
            <button
              type="button"
              onClick={onResetSession}
              className="ml-1 inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-[#1C1C21] hover:bg-[#26262E] border border-[#2E2E34] text-[13px] font-medium text-[#FAFAFA] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Trace</span>
            </button>
          )}
        </div>
      </div>

      {/* Inline Notice Strip */}
      {actionNotice && (
        <div className="px-6 py-2.5 border-b border-[#222227] bg-[#16161A] text-[14px] text-[#FAFAFA] shrink-0">
          {actionNotice}
        </div>
      )}

      {/* 2-Column Split (55% Left Timeline / 45% Right Inspector) */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* Left Column (55%): Breathable 72px Step Cards */}
        <div
          className="lg:w-[55%] flex-1 lg:flex-none overflow-y-auto p-6 space-y-3 bg-[#09090B]"
          role="listbox"
          aria-label="Execution timeline"
        >
          {session.steps.map((step, idx) => {
            const isSelected = step.id === selectedStep?.id;
            const isAutoReverted = step.outcome === 'auto_reverted';
            const isBackup = step.outcome === 'backup';
            const isManualRewound = step.outcome === 'manual_rewound';
            const isOverridden = step.outcome === 'overridden';
            const canRewindHere =
              isBackup &&
              session.steps.slice(idx + 1).some((s) => s.outcome !== 'manual_rewound');

            let cardClasses =
              'bg-[#111114] border-[#222227] hover:bg-[#16161A] hover:border-[#2E2E36]';
            if (isAutoReverted) {
              cardClasses = isSelected
                ? 'bg-[#F59E0B]/[0.08] border-[#F59E0B]/70'
                : 'bg-[#F59E0B]/[0.05] border-[#F59E0B]/45 hover:bg-[#F59E0B]/[0.08]';
            } else if (isSelected) {
              cardClasses = 'bg-[#16161A] border-[#FAFAFA]/45';
            } else if (isManualRewound) {
              cardClasses = 'bg-[#0D0D10] border-[#1C1C21] opacity-65 hover:opacity-90';
            }

            return (
              <div
                key={step.id}
                ref={(el) => {
                  stepRefs.current[step.id] = el;
                }}
                role="option"
                tabIndex={0}
                aria-selected={isSelected}
                onClick={() => onSelectStep(step.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectStep(step.id);
                  }
                }}
                className={`min-h-[72px] px-5 py-4 rounded-lg border transition-colors duration-100 cursor-pointer flex items-center justify-between gap-4 ${cardClasses}`}
              >
                {/* Left: Monochrome or Amber Step Number + Title & Subtitle */}
                <div className="flex items-center gap-4 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-md border text-[13px] font-mono font-semibold tabular-nums flex items-center justify-center shrink-0 ${
                      isAutoReverted || isOverridden
                        ? 'bg-[#F59E0B]/15 border-[#F59E0B]/50 text-[#F59E0B]'
                        : 'bg-[#16161A] border-[#2A2A32] text-[#D4D4D8]'
                    }`}
                  >
                    {step.stepNumber}
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span
                        className={`text-[15px] font-semibold leading-snug ${
                          isManualRewound
                            ? 'text-[#71717A] line-through font-medium'
                            : 'text-[#FAFAFA]'
                        }`}
                      >
                        {step.title}
                      </span>

                      {isBackup && step.backupNumber !== undefined && (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#1C1C21] text-[#D4D4D8] border border-[#2E2E34] text-[13px] font-medium whitespace-nowrap">
                          Backup #{step.backupNumber}
                        </span>
                      )}

                      {isAutoReverted && (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[13px] font-medium text-[#F59E0B] whitespace-nowrap">
                          Auto-Reverted
                        </span>
                      )}

                      {step.outcome === 'self_corrected' && (
                        <span className="inline-flex items-center gap-1.5 text-[13px] text-[#A1A1AA] whitespace-nowrap">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#FAFAFA]" />
                          Completed
                        </span>
                      )}

                      {isManualRewound && (
                        <span className="text-[13px] text-[#8E8E98] whitespace-nowrap">
                          Rewound
                        </span>
                      )}

                      {isOverridden && (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[13px] font-medium text-[#F59E0B] whitespace-nowrap">
                          Manual Override
                        </span>
                      )}

                      {step.provider === 'olostep' && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#1C1C21] text-[#D4D4D8] border border-[#2E2E34] font-mono text-[12px] font-medium whitespace-nowrap">
                          olostep
                        </span>
                      )}

                      {step.provider === 'olostep' && step.cacheHit === true && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F59E0B]/15 border border-[#F59E0B]/40 font-mono text-[12px] font-medium text-[#F59E0B] whitespace-nowrap">
                          Snapshot Replay
                        </span>
                      )}

                      {step.provider === 'olostep' && step.cacheHit === false && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#141418] border border-[#2A2A32] font-mono text-[12px] text-[#A1A1AA] whitespace-nowrap">
                          Live Fetch
                        </span>
                      )}

                      {step.ghost === true && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F59E0B]/10 border border-[#F59E0B]/35 font-mono text-[12px] text-[#F59E0B] whitespace-nowrap">
                          ghost: true
                        </span>
                      )}

                      {step.promptInjection && step.promptInjection.findingsCount > 0 && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[#F59E0B]/15 border border-[#F59E0B]/45 font-mono text-[12px] font-medium text-[#F59E0B] whitespace-nowrap">
                          {step.promptInjection.quarantined
                            ? 'Injection Quarantined'
                            : 'Injection Neutralized'}
                        </span>
                      )}
                    </div>

                    <p className="mt-0.5 text-[14px] text-[#8E8E98] truncate">
                      {step.subtitle}
                    </p>
                  </div>
                </div>

                {/* Right: Secondary monochrome Rewind button on Backup rows */}
                <div className="flex items-center gap-3 shrink-0">
                  {canRewindHere ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectStep(step.id);
                        onManualRewindToStep(step.id);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1C1C21] hover:bg-[#26262E] border border-[#2E2E34] text-[13px] font-medium text-[#D4D4D8] hover:text-[#FAFAFA] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-[#8E8E98]" />
                      <span>Rewind here</span>
                    </button>
                  ) : (
                    <span className="hidden sm:inline font-mono text-[13px] text-[#71717A] tabular-nums whitespace-nowrap">
                      {step.durationLabel}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Right Column (45%): Unclipped Inspector with generous pt-5 top padding */}
        {selectedStep && (
          <section
            aria-label="Step inspector"
            className="lg:w-[45%] h-[50vh] lg:h-full border-t lg:border-t-0 lg:border-l border-[#222227] bg-[#0D0D10] flex flex-col min-h-0"
          >
            <div
              ref={inspectorScrollRef}
              className="flex-1 overflow-y-auto p-6 pt-5 space-y-5"
            >
              {/* Header */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-2.5 text-[13px] text-[#8E8E98]">
                  <span className="font-mono tabular-nums">Step {selectedStep.stepNumber}</span>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-2 text-[#D4D4D8]">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        selectedStep.outcome === 'auto_reverted' ||
                        selectedStep.outcome === 'overridden'
                          ? 'bg-[#F59E0B]'
                          : 'bg-[#A1A1AA]'
                      }`}
                    />
                    {selectedStep.statusLabel}
                  </span>
                </div>

                <h2 className="text-[18px] font-semibold text-[#FAFAFA] leading-snug">
                  {selectedStep.title}
                </h2>
              </div>

              {/* Clean Summary | Code Diff Switcher */}
              <div
                role="tablist"
                aria-label="Inspector mode"
                className="inline-flex items-center bg-[#141418] border border-[#242429] rounded-lg p-1 gap-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === 'summary'}
                  onClick={() => setInspectorTab('summary')}
                  className={`px-3.5 py-1.5 rounded-md text-[14px] font-medium transition-colors cursor-pointer ${
                    inspectorTab === 'summary'
                      ? 'bg-[#222229] text-[#FAFAFA]'
                      : 'text-[#8E8E98] hover:text-[#FAFAFA]'
                  }`}
                >
                  Summary
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={inspectorTab === 'diff'}
                  onClick={() => setInspectorTab('diff')}
                  className={`px-3.5 py-1.5 rounded-md text-[14px] font-medium transition-colors cursor-pointer ${
                    inspectorTab === 'diff'
                      ? 'bg-[#222229] text-[#FAFAFA]'
                      : 'text-[#8E8E98] hover:text-[#FAFAFA]'
                  }`}
                >
                  Code Diff
                </button>
              </div>

              {inspectorTab === 'summary' ? (
                <div className="space-y-4">
                  {/* Plain-English Breakdown */}
                  <div
                    className={`p-5 rounded-lg border space-y-4 ${
                      selectedStep.outcome === 'auto_reverted'
                        ? 'bg-[#F59E0B]/[0.06] border-[#F59E0B]/40'
                        : 'bg-[#111114] border-[#222227]'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="font-mono text-[12px] font-semibold uppercase tracking-wider text-[#8E8E98]">
                        WHAT THE AI TRIED
                      </div>
                      <p className="text-[15px] text-[#FAFAFA] leading-relaxed">
                        {selectedStep.whatAiTried}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-[#242429] space-y-1">
                      <div className="font-mono text-[12px] font-semibold uppercase tracking-wider text-[#8E8E98]">
                        WHAT REWIND DID AUTOMATICALLY
                      </div>
                      <p className="text-[15px] text-[#FAFAFA] font-medium leading-relaxed">
                        {selectedStep.whatRewindDid}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-[#242429] space-y-1">
                      <div className="font-mono text-[12px] font-semibold uppercase tracking-wider text-[#8E8E98]">
                        WHAT HAPPENED NEXT
                      </div>
                      <p className="text-[14px] text-[#D4D4D8] leading-relaxed">
                        {selectedStep.whatHappenedNext}
                      </p>
                    </div>
                  </div>

                  {/* Signal Returned to Agent */}
                  {selectedStep.agentFeedbackSignal && (
                    <div className="p-4 rounded-lg bg-[#111114] border border-[#F59E0B]/35 space-y-1.5">
                      <div className="font-mono text-[12px] font-semibold uppercase tracking-wider text-[#F59E0B]">
                        SIGNAL RETURNED TO AGENT
                      </div>
                      <code className="block font-mono text-[13px] text-[#FAFAFA] leading-relaxed">
                        {selectedStep.agentFeedbackSignal}
                      </code>
                    </div>
                  )}

                  {/* Metadata */}
                  <dl className="divide-y divide-[#222227] border-y border-[#222227] text-[14px]">
                    <div className="py-3 grid grid-cols-[120px_1fr] gap-3">
                      <dt className="text-[#8E8E98]">
                        {selectedStep.provider === 'olostep' ? 'Target URL' : 'Target file'}
                      </dt>
                      <dd className="font-mono text-[13px] text-[#FAFAFA] break-all">
                        {selectedStep.filePath}
                      </dd>
                    </div>
                    {selectedStep.provider && (
                      <div className="py-3 grid grid-cols-[120px_1fr] gap-3">
                        <dt className="text-[#8E8E98]">Provider</dt>
                        <dd className="font-mono text-[13px] text-[#FAFAFA] flex items-center gap-2 flex-wrap">
                          <span>{selectedStep.provider}</span>
                          {selectedStep.cacheHit !== undefined && (
                            <span
                              className={
                                selectedStep.cacheHit
                                  ? 'text-[#F59E0B]'
                                  : 'text-[#A1A1AA]'
                              }
                            >
                              ·{' '}
                              {selectedStep.cacheHit
                                ? `cacheHit: true (Replayed from ${selectedStep.replayedFromCheckpointId ?? 'snapshot'})`
                                : 'cacheHit: false (Fetched live)'}
                            </span>
                          )}
                        </dd>
                      </div>
                    )}
                    {selectedStep.ghost && (
                      <div className="py-3 grid grid-cols-[120px_1fr] gap-3">
                        <dt className="text-[#8E8E98]">Ghost mode</dt>
                        <dd className="font-mono text-[13px] text-[#F59E0B]">
                          ghost: true · Read-only external inspection
                        </dd>
                      </div>
                    )}
                    {selectedStep.artifactId && (
                      <div className="py-3 grid grid-cols-[120px_1fr] gap-3">
                        <dt className="text-[#8E8E98]">Artifact ID</dt>
                        <dd className="font-mono text-[13px] text-[#D4D4D8] break-all">
                          {selectedStep.artifactId}
                        </dd>
                      </div>
                    )}
                    {selectedStep.promptInjection && (
                      <div className="py-3 grid grid-cols-[120px_1fr] gap-3">
                        <dt className="text-[#8E8E98]">Prompt Guard</dt>
                        <dd
                          className={`font-mono text-[13px] break-words ${
                            selectedStep.promptInjection.findingsCount > 0
                              ? 'text-[#F59E0B]'
                              : 'text-[#D4D4D8]'
                          }`}
                        >
                          {selectedStep.promptInjection.summary}
                        </dd>
                      </div>
                    )}
                    <div className="py-3 grid grid-cols-[120px_1fr] gap-3">
                      <dt className="text-[#8E8E98]">Recorded</dt>
                      <dd className="text-[#D4D4D8] tabular-nums">
                        {selectedStep.timeLabel} · {selectedStep.durationLabel}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <div className="bg-[#111114] border border-[#222227] rounded-lg overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#222227] flex items-center justify-between gap-2 text-[13px]">
                    <span className="font-mono text-[#D4D4D8] truncate">
                      {selectedStep.filePath}
                    </span>
                    {selectedStep.outcome === 'auto_reverted' && (
                      <span className="font-mono text-[12px] text-[#F59E0B] whitespace-nowrap">
                        Ghost Sandbox Shadow Diff
                      </span>
                    )}
                  </div>
                  <div className="py-2.5 overflow-x-auto font-mono text-[13px] leading-[1.65]">
                    {selectedStep.diffLines.map((line, idx) => {
                      // Strict 60-30-10 diff palette: monochrome white additions, warm amber deletions
                      const tone =
                        line.type === 'add'
                          ? 'bg-[#FAFAFA]/[0.06] text-[#FAFAFA]'
                          : line.type === 'del'
                            ? 'bg-[#F59E0B]/[0.08] text-[#F59E0B]'
                            : 'text-[#8E8E98]';
                      const prefix =
                        line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';

                      return (
                        <div key={idx} className={`flex px-4 ${tone}`}>
                          <span className="w-7 shrink-0 text-right pr-3 text-[#52525B] select-none tabular-nums">
                            {line.lineNumber ?? ''}
                          </span>
                          <span className="w-4 shrink-0 select-none opacity-80">{prefix}</span>
                          <span className="whitespace-pre">{line.content || ' '}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Bottom Action Footer */}
            <div className="p-5 border-t border-[#222227] bg-[#0B0B0E] shrink-0">
              {selectedStep.outcome === 'auto_reverted' ? (
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <span className="text-[14px] font-medium text-[#FAFAFA]">
                    Status: Automatically Reverted (Safe)
                  </span>

                  <button
                    type="button"
                    onClick={() => onOverrideForceDelete(selectedStep.id)}
                    className="px-3.5 py-2 rounded-md bg-[#16161A] hover:bg-[#1E1E24] border border-[#2E2E34] hover:border-[#F59E0B]/50 text-[13px] font-medium text-[#8E8E98] hover:text-[#F59E0B] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Override & Force Delete
                  </button>
                </div>
              ) : selectedStep.outcome === 'backup' ? (
                <div className="space-y-3">
                  <p className="text-[13px] text-[#8E8E98]">
                    {subsequentActiveSteps.length > 0
                      ? `Roll back ${subsequentRange} and restore Backup #${selectedStep.backupNumber}.`
                      : 'Workspace is already at this backup snapshot.'}
                  </p>
                  <button
                    type="button"
                    disabled={subsequentActiveSteps.length === 0}
                    onClick={() => onManualRewindToStep(selectedStep.id)}
                    className={`w-full py-2.5 px-4 rounded-md text-[14px] font-medium border transition-colors flex items-center justify-center gap-2 whitespace-nowrap ${
                      subsequentActiveSteps.length > 0
                        ? 'bg-[#1C1C21] hover:bg-[#26262E] border-[#2E2E34] text-[#FAFAFA] cursor-pointer'
                        : 'bg-[#111114] border-[#222227] text-[#52525B] cursor-not-allowed'
                    }`}
                  >
                    <RotateCcw className="w-4 h-4 text-[#D4D4D8]" />
                    <span>Manual Rewind to This Backup</span>
                  </button>
                </div>
              ) : selectedStep.outcome === 'overridden' ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-[14px] font-medium text-[#F59E0B]">
                    Manual override applied by you.
                  </span>
                  <button
                    type="button"
                    onClick={onResetSession}
                    className="px-3.5 py-2 rounded-md bg-[#1C1C21] hover:bg-[#26262E] border border-[#2E2E34] text-[13px] font-medium text-[#FAFAFA] transition-colors cursor-pointer"
                  >
                    Restore Safe State
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-[14px] text-[#8E8E98]">
                    {selectedStep.outcome === 'self_corrected'
                      ? 'Verified clean after autonomous agent self-correction.'
                      : selectedStep.outcome === 'manual_rewound'
                        ? 'Rolled back cleanly during manual rewind.'
                        : 'Read-only step — no manual action required.'}
                  </span>
                  {session.isModified && (
                    <button
                      type="button"
                      onClick={onResetSession}
                      className="px-3 py-1.5 rounded-md bg-[#1C1C21] hover:bg-[#26262E] border border-[#2E2E34] text-[13px] font-medium text-[#FAFAFA] transition-colors cursor-pointer"
                    >
                      Reset Trace
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
