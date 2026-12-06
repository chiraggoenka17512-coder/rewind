import { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, RotateCcw } from 'lucide-react';

type MistakeKey = 'delete_customers' | 'double_charge' | 'overwrite_settings';

interface MistakeAction {
  key: MistakeKey;
  label: string;
  target: string;
  beforeText: string;
  afterText: string;
  restoreMs: number;
}

const MISTAKE_ACTIONS: MistakeAction[] = [
  {
    key: 'delete_customers',
    label: 'Delete customer data',
    target: 'Customer records',
    beforeText: '48,210 active accounts verified',
    afterText: '0 rows — table dropped by agent',
    restoreMs: 11,
  },
  {
    key: 'double_charge',
    label: 'Double-charge card',
    target: 'Billing ledger',
    beforeText: '$14,800.00 settled once',
    afterText: '$29,600.00 duplicate charge fired',
    restoreMs: 9,
  },
  {
    key: 'overwrite_settings',
    label: 'Overwrite settings',
    target: 'Production config',
    beforeText: '14 production keys intact',
    afterText: 'Config wiped (0 bytes)',
    restoreMs: 8,
  },
];

export function TryItCrystalSandbox() {
  const [triggered, setTriggered] = useState<MistakeKey[]>([]);
  const [scrubber, setScrubber] = useState<number>(0); // 0 = clean, 100 = corrupted
  const [restoredMs, setRestoredMs] = useState<number | null>(null);

  const activeSet = useMemo(() => {
    if (triggered.length === 0 || scrubber <= 0) return new Set<MistakeKey>();
    const count = Math.ceil((scrubber / 100) * triggered.length);
    return new Set<MistakeKey>(triggered.slice(0, count));
  }, [triggered, scrubber]);

  const isCorrupted = activeSet.size > 0;

  const fireAction = (action: MistakeAction) => {
    setRestoredMs(null);
    setTriggered((prev) => (prev.includes(action.key) ? prev : [...prev, action.key]));
    setScrubber(100);
  };

  const commitUndo = () => {
    const avg =
      triggered.length > 0
        ? Math.round(
            triggered.reduce((sum, key) => {
              const found = MISTAKE_ACTIONS.find((a) => a.key === key);
              return sum + (found ? found.restoreMs : 11);
            }, 0) / triggered.length,
          )
        : 11;
    setScrubber(0);
    setTriggered([]);
    setRestoredMs(avg);
  };

  const handleScrub = (val: number) => {
    setScrubber(val);
    if (val === 0 && triggered.length > 0) {
      commitUndo();
    }
  };

  return (
    <section
      id="sandbox"
      aria-label="Interactive Rewind try-it sandbox"
      className="relative z-10 w-full max-w-[1120px] mx-auto px-10 sm:px-16 lg:px-20 py-24 sm:py-28 scroll-mt-20 border-t border-[#C3E4F2]/[0.14]"
    >
      <div className="mb-10 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[12px] tracking-[0.14em] text-[#A5E8F7] mb-3">
            TRY IT LIVE
          </p>
          <h2 className="font-display text-[30px] sm:text-[38px] font-bold tracking-[-0.03em] leading-[1.12] text-[#F4F8FF] [text-wrap:balance]">
            Break something. Snap it right back.
          </h2>
        </div>
        <p className="text-[14px] text-[#94A3B8] max-w-[360px]">
          Click an AI mistake below to fracture state, then drag the scrubber left or click Undo.
        </p>
      </div>

      {/* Luminous Icy-Cyan Frosted Glass Interactive Card (Unified with Hero Material) */}
      <motion.div
        animate={isCorrupted ? { x: [0, -3, 3, -1.5, 0] } : { x: 0 }}
        transition={{ duration: 0.25 }}
        className={`relative overflow-hidden icy-glass-panel transition-all duration-300 ${
          isCorrupted
            ? '!border-[#EF4444]/65 shadow-[0_0_32px_rgba(239,68,68,0.16)]'
            : restoredMs !== null
              ? '!border-[#10B981]/55 shadow-[0_0_28px_rgba(16,185,129,0.14)]'
              : ''
        }`}
      >
        {/* Subtle diagonal icy specular sheen matching the hero light palette */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(126deg, rgba(242, 251, 255, 0.16) 0%, rgba(195, 228, 242, 0.0) 24%, rgba(235, 248, 255, 0.18) 44%, rgba(195, 228, 242, 0.0) 58%, rgba(235, 248, 255, 0.12) 78%, rgba(195, 228, 242, 0.0) 100%)',
          }}
        />

        {/* Subtle micro-frost grain inside glass card */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 crystal-grain-overlay opacity-35"
        />

        {/* Crisp Hairline Fracture SVG Overlay when corrupted (zero neon glow) */}
        {isCorrupted && (
          <svg
            aria-hidden="true"
            viewBox="0 0 1000 320"
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 w-full h-full z-20"
          >
            <g fill="none" strokeLinecap="round" strokeLinejoin="miter">
              {/* Crisp dark refractive shadow hairline */}
              <polyline
                points="0,42 130,86 240,68 380,140 520,118 680,174 845,148 1000,192"
                stroke="rgba(4, 10, 18, 0.82)"
                strokeWidth="1.5"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points="380,140 430,224 510,270 595,320"
                stroke="rgba(4, 10, 18, 0.78)"
                strokeWidth="1.2"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points="680,174 742,88 830,36 910,0"
                stroke="rgba(4, 10, 18, 0.78)"
                strokeWidth="1.2"
                vectorEffect="non-scaling-stroke"
              />
              {/* Adjacent tight silver-white specular highlight */}
              <polyline
                points="0,42 130,86 240,68 380,140 520,118 680,174 845,148 1000,192"
                stroke="rgba(235, 248, 255, 0.65)"
                strokeWidth="1"
                transform="translate(1.2, 1)"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points="380,140 430,224 510,270 595,320"
                stroke="rgba(235, 248, 255, 0.58)"
                strokeWidth="0.9"
                transform="translate(1.1, 0.9)"
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                points="680,174 742,88 830,36 910,0"
                stroke="rgba(235, 248, 255, 0.6)"
                strokeWidth="0.9"
                transform="translate(1.1, 0.9)"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          </svg>
        )}

        {/* Top Status Bar */}
        <div className="relative z-10 px-6 py-4 border-b border-[rgba(235,248,255,0.24)] flex flex-wrap items-center justify-between gap-3">
          <div className="font-mono text-[12px] tracking-[0.08em] text-[#E6F4FA]">
            SANDBOX CHECKPOINT #01
          </div>
          <div className="font-mono text-[12px] tabular-nums flex items-center gap-2">
            {isCorrupted ? (
              <span className="inline-flex items-center gap-1.5 text-[#FEE2E2] font-medium">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F87171]" />
                <span>
                  State corrupted — {activeSet.size} unsaved mistake{activeSet.size > 1 ? 's' : ''}
                </span>
              </span>
            ) : restoredMs !== null ? (
              <span className="inline-flex items-center gap-1.5 text-[#6EE7B7] font-medium">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399]" />
                <span>State restored in {restoredMs}ms</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[#6EE7B7]">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#34D399]" />
                <span>All records clean</span>
              </span>
            )}
          </div>
        </div>

        {/* Main Split: Triggers + Live State Rows */}
        <div className="relative z-10 grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[rgba(235,248,255,0.20)]">
          {/* Left: 3 Destructive Action Triggers */}
          <div className="lg:col-span-5 p-6 flex flex-col gap-3">
            <span className="font-mono text-[11px] tracking-[0.12em] text-[#D2EBF6]/80 mb-1">
              TRIGGER AN AI MISTAKE
            </span>
            {MISTAKE_ACTIONS.map((action) => {
              const fired = activeSet.has(action.key);
              return (
                <button
                  key={action.key}
                  type="button"
                  onClick={() => fireAction(action)}
                  className={`w-full px-4 py-3.5 border text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    fired
                      ? 'border-[#EF4444]/65 bg-[#EF4444]/[0.18] text-[#FEE2E2]'
                      : 'border-[rgba(235,248,255,0.32)] bg-[rgba(225,242,250,0.09)] hover:bg-[rgba(225,242,250,0.18)] hover:border-[rgba(240,250,255,0.58)] text-[#F8FCFF]'
                  }`}
                >
                  <span className="text-[14px] font-medium whitespace-nowrap">{action.label}</span>
                  <span
                    className={`font-mono text-[11px] whitespace-nowrap shrink-0 ${
                      fired ? 'text-[#FECACA]' : 'text-[#CFF0FC]'
                    }`}
                  >
                    {fired ? 'Broken' : 'Run →'}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right: Live State Inspection Rows */}
          <div className="lg:col-span-7 p-6 flex flex-col justify-between gap-4">
            <span className="font-mono text-[11px] tracking-[0.12em] text-[#D2EBF6]/80">
              LIVE SYSTEM STATE
            </span>
            <div className="space-y-2.5">
              {MISTAKE_ACTIONS.map((action) => {
                const broken = activeSet.has(action.key);
                return (
                  <div
                    key={action.key}
                    className={`px-4 py-3 border transition-colors duration-200 flex flex-wrap items-center justify-between gap-2 ${
                      broken
                        ? 'border-[#EF4444]/55 bg-[#EF4444]/[0.16]'
                        : 'border-[rgba(235,248,255,0.22)] bg-[rgba(8,20,32,0.22)]'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-baseline gap-x-3 gap-y-0.5">
                      <span className="text-[13px] font-medium text-[#E6F4FA]">
                        {action.target}
                      </span>
                      <span
                        className={`font-mono text-[12.5px] ${
                          broken ? 'text-[#FECACA] font-semibold' : 'text-[#6EE7B7]'
                        }`}
                      >
                        {broken ? action.afterText : action.beforeText}
                      </span>
                    </div>
                    <span
                      className={`font-mono text-[11px] uppercase tracking-[0.08em] whitespace-nowrap ${
                        broken ? 'text-[#FCA5A5]' : 'text-[#B8DCEB]'
                      }`}
                    >
                      {broken ? 'Corrupted' : 'Safe'}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom Tactile Rewind Scrubber + Undo Button */}
        <div className="relative z-10 px-6 py-4 border-t border-[rgba(235,248,255,0.24)] bg-[rgba(195,228,242,0.08)] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
          <div className="flex-1 flex flex-col gap-1.5">
            <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
              <span className="text-[#6EE7B7]">Clean Save Point</span>
              <span className={isCorrupted ? 'text-[#FECACA]' : 'text-[#D2EBF6]'}>
                {isCorrupted
                  ? `Drag left to undo (${scrubber}%)`
                  : restoredMs !== null
                    ? `Restored in ${restoredMs}ms`
                    : 'Ready'}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={scrubber}
              onChange={(e) => handleScrub(Number(e.target.value))}
              disabled={triggered.length === 0}
              aria-label="Rewind timeline scrubber"
              className="rewind-scrubber w-full disabled:opacity-45 disabled:cursor-not-allowed"
            />
          </div>

          <button
            type="button"
            onClick={commitUndo}
            disabled={!isCorrupted}
            className={`inline-flex items-center justify-center gap-2 px-5 py-2.5 text-[13px] font-semibold transition-all whitespace-nowrap shrink-0 ${
              isCorrupted
                ? 'icy-crystal-cta cursor-pointer'
                : 'border border-[rgba(235,248,255,0.25)] text-[#B8DCEB]/75 cursor-not-allowed'
            }`}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Undo</span>
          </button>
        </div>
      </motion.div>
    </section>
  );
}
