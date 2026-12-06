import { useState } from 'react';
import type { AutonomousRule } from '../data/rewindData';

interface SafetyRulesViewProps {
  rules: AutonomousRule[];
  onToggleRule: (ruleId: AutonomousRule['id']) => Promise<void> | void;
}

export function SafetyRulesView({ rules, onToggleRule }: SafetyRulesViewProps) {
  const [savedRuleId, setSavedRuleId] = useState<AutonomousRule['id'] | null>(null);

  const handleToggle = async (ruleId: AutonomousRule['id']) => {
    await onToggleRule(ruleId);
    setSavedRuleId(ruleId);
    window.setTimeout(() => {
      setSavedRuleId((curr) => (curr === ruleId ? null : curr));
    }, 1500);
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-2xl mx-auto py-8 px-6 space-y-4">
        <div className="flex items-center justify-between">
          <h1 className="font-display text-[20px] font-bold tracking-[-0.02em] text-[#F4F8FF]">
            Safety Rules
          </h1>
          <span className="font-mono text-[11px] px-2 py-0.5 border border-[#10B981]/35 text-[#6EE7B7]">
            LIVE POLICY
          </span>
        </div>

        <div className="bg-[#070B12]/75 backdrop-blur-md border border-[#C3E4F2]/[0.16] shadow-[inset_0_1px_0_rgba(235,248,255,0.08)] divide-y divide-[#C3E4F2]/[0.1]">
          {rules.map((rule) => {
            const justSaved = savedRuleId === rule.id;
            return (
              <div key={rule.id} className="p-4 flex items-center justify-between gap-4">
                <div className="min-w-0 flex items-center gap-3 flex-wrap">
                  <span className="text-[14px] font-medium text-[#F4F8FF]">{rule.title}</span>
                  <span
                    className={`font-mono text-[11px] px-1.5 py-0.5 border ${
                      rule.enabled
                        ? 'border-[#10B981]/40 bg-[#10B981]/10 text-[#6EE7B7]'
                        : 'border-[#C3E4F2]/[0.14] text-[#94A3B8]'
                    }`}
                  >
                    {rule.enabled ? 'ON' : 'OFF'}
                  </span>
                  {justSaved && (
                    <span className="font-mono text-[11px] text-[#A5E8F7]">Saved</span>
                  )}
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={rule.enabled}
                  aria-label={rule.title}
                  onClick={() => void handleToggle(rule.id)}
                  className={`w-10 h-5 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 flex items-center ${
                    rule.enabled ? 'bg-[#10B981]' : 'bg-[#1E293B]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-4 h-4 rounded-full transition-transform ${
                      rule.enabled
                        ? 'translate-x-5 bg-[#04120B]'
                        : 'translate-x-0 bg-[#F4F8FF]'
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
