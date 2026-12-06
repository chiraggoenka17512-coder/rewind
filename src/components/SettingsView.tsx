import { useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  Copy,
  Eye,
  EyeOff,
  FolderCog,
  KeyRound,
  LogOut,
  RefreshCw,
  Shield,
} from 'lucide-react';
import type { AccountUser } from '../../server/accountStore';
import type { KernelSnapshot } from '../../server/types';
import type { AutonomousRule } from '../data/rewindData';
import {
  apiFetchJson,
  getStoredByokKeys,
  saveStoredByokKeys,
} from '../utils/apiFetch';

interface SettingsViewProps {
  user: AccountUser | null;
  mcpToken: string | null;
  liveSnapshot: KernelSnapshot | null;
  rules: AutonomousRule[];
  onToggleRule: (ruleId: AutonomousRule['id']) => Promise<void> | void;
  onTargetSwitched: (snapshot: KernelSnapshot) => void;
  onKeysChanged?: () => void;
  onSignOut: () => Promise<void>;
  onOpenLogin: () => void;
  onRotateMcpToken: () => Promise<void>;
  onClearLocalSnapshots: () => Promise<void>;
}

export function SettingsView({
  user,
  mcpToken,
  liveSnapshot,
  rules,
  onToggleRule,
  onTargetSwitched,
  onKeysChanged,
  onSignOut,
  onOpenLogin,
  onRotateMcpToken,
  onClearLocalSnapshots,
}: SettingsViewProps) {
  const [targetDir, setTargetDir] = useState(liveSnapshot?.workspaceRoot ?? './rewind-workspace');
  const [switchingTarget, setSwitchingTarget] = useState(false);
  const [targetNotice, setTargetNotice] = useState<string | null>(null);
  const [targetError, setTargetError] = useState<string | null>(null);

  const [savedRuleId, setSavedRuleId] = useState<AutonomousRule['id'] | null>(null);

  const [geminiKey, setGeminiKey] = useState('');
  const [nvidiaKey, setNvidiaKey] = useState('');
  const [olostepKey, setOlostepKey] = useState('');
  const [showGemini, setShowGemini] = useState(false);
  const [showNvidia, setShowNvidia] = useState(false);
  const [showOlostep, setShowOlostep] = useState(false);
  const [keysNotice, setKeysNotice] = useState<string | null>(null);

  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [copied, setCopied] = useState(false);
  const [rotating, setRotating] = useState(false);

  useEffect(() => {
    if (liveSnapshot?.workspaceRoot) {
      setTargetDir(liveSnapshot.workspaceRoot);
    }
  }, [liveSnapshot?.workspaceRoot]);

  useEffect(() => {
    const stored = getStoredByokKeys();
    setGeminiKey(stored.geminiApiKey);
    setNvidiaKey(stored.nvidiaApiKey);
    setOlostepKey(stored.olostepApiKey);
  }, []);

  const handleSwitchTarget = async (e: FormEvent) => {
    e.preventDefault();
    if (!targetDir.trim()) return;
    setSwitchingTarget(true);
    setTargetError(null);
    setTargetNotice(null);
    try {
      const res = await apiFetchJson<{
        workspaceRoot: string;
        snapshot: KernelSnapshot;
      }>('/api/workspace/target', {
        method: 'POST',
        body: JSON.stringify({ targetPath: targetDir.trim() }),
      });
      onTargetSwitched(res.snapshot);
      setTargetDir(res.workspaceRoot);
      setTargetNotice('Active workspace updated');
      window.setTimeout(() => setTargetNotice(null), 2500);
    } catch (err) {
      setTargetError(err instanceof Error ? err.message : 'Unable to switch target directory.');
    } finally {
      setSwitchingTarget(false);
    }
  };

  const handleRuleToggle = async (ruleId: AutonomousRule['id']) => {
    await onToggleRule(ruleId);
    setSavedRuleId(ruleId);
    window.setTimeout(() => {
      setSavedRuleId((curr) => (curr === ruleId ? null : curr));
    }, 1500);
  };

  const handleSaveKeys = (e: FormEvent) => {
    e.preventDefault();
    saveStoredByokKeys({
      geminiApiKey: geminiKey,
      nvidiaApiKey: nvidiaKey,
      olostepApiKey: olostepKey,
    });
    onKeysChanged?.();
    setKeysNotice('Saved');
    window.setTimeout(() => setKeysNotice(null), 2000);
  };

  const handleClearKeys = () => {
    setGeminiKey('');
    setNvidiaKey('');
    setOlostepKey('');
    saveStoredByokKeys({ geminiApiKey: '', nvidiaApiKey: '', olostepApiKey: '' });
    onKeysChanged?.();
    setKeysNotice('Cleared');
    window.setTimeout(() => setKeysNotice(null), 2000);
  };

  const handleClearWorkspace = async () => {
    setClearing(true);
    try {
      await onClearLocalSnapshots();
      setCleared(true);
      window.setTimeout(() => setCleared(false), 2000);
    } finally {
      setClearing(false);
    }
  };

  const handleCopyToken = async () => {
    if (!mcpToken) return;
    try {
      await navigator.clipboard.writeText(mcpToken);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  const handleRotate = async () => {
    setRotating(true);
    try {
      await onRotateMcpToken();
    } finally {
      setRotating(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-3xl mx-auto p-6 space-y-5">
        <h1 className="font-display text-xl font-bold tracking-[-0.02em] text-[#F4F8FF]">
          Settings
        </h1>

        {/* Target Directory */}
        <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F4F8FF]">
              <FolderCog className="w-4 h-4 text-[#94A3B8]" />
              <span>Target Directory</span>
            </div>
            <span className="font-mono text-sm px-3 py-1 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 text-[#CBD5E1] max-w-full truncate">
              {liveSnapshot?.workspaceRoot ?? './rewind-workspace'}
            </span>
          </div>

          <form onSubmit={handleSwitchTarget} className="flex flex-wrap sm:flex-nowrap items-center gap-3">
            <input
              type="text"
              aria-label="Target Directory"
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
              placeholder="./rewind-workspace or C:\\path\\to\\project"
              className="flex-1 min-w-0 px-3.5 py-2.5 bg-[#04060A]/85 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/60 focus:outline-none font-mono text-sm text-[#F4F8FF] placeholder:text-[#64748B]"
            />
            <button
              type="submit"
              disabled={switchingTarget || !targetDir.trim()}
              className="icy-crystal-cta px-5 py-2.5 text-sm font-semibold cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              {switchingTarget ? 'Switching...' : 'Switch'}
            </button>
          </form>

          {targetNotice && <div className="text-sm text-[#A5E8F7]">{targetNotice}</div>}
          {targetError && <div className="text-sm text-[#FCA5A5]">{targetError}</div>}
        </section>

        {/* Safety Rules */}
        <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] divide-y divide-[#C3E4F2]/[0.1]">
          <div className="p-6 py-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F4F8FF]">
              <Shield className="w-4 h-4 text-[#94A3B8]" />
              <span>Safety Rules</span>
            </div>
            <span className="text-sm text-[#94A3B8]">Live Policy</span>
          </div>

          {rules.map((rule) => {
            const justSaved = savedRuleId === rule.id;
            return (
              <div key={rule.id} className="px-6 py-4 flex items-center justify-between gap-4">
                <div className="min-w-0 flex items-center gap-3 flex-wrap">
                  <span className="text-sm font-medium text-[#F4F8FF]">{rule.title}</span>
                  {justSaved && <span className="text-sm text-[#A5E8F7]">Saved</span>}
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={rule.enabled}
                  aria-label={rule.title}
                  onClick={() => void handleRuleToggle(rule.id)}
                  className={`w-11 h-6 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 flex items-center border ${
                    rule.enabled
                      ? 'bg-[#A5E8F7]/85 border-[#A5E8F7]'
                      : 'bg-[#04060A] border-[#C3E4F2]/[0.2]'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-4 h-4 rounded-full transition-transform ${
                      rule.enabled
                        ? 'translate-x-5 bg-[#04060A]'
                        : 'translate-x-0 bg-[#94A3B8]'
                    }`}
                  />
                </button>
              </div>
            );
          })}
        </section>

        {/* API Keys */}
        <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F4F8FF]">
              <KeyRound className="w-4 h-4 text-[#94A3B8]" />
              <span>API Keys</span>
            </div>
            {keysNotice && <span className="text-sm text-[#A5E8F7]">{keysNotice}</span>}
          </div>

          <form onSubmit={handleSaveKeys} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-sm">
                  <label htmlFor="settings-gemini" className="text-[#CBD5E1]">
                    Gemini API Key
                  </label>
                  <span className="text-[#94A3B8]">
                    {liveSnapshot?.geminiConfigured ? '.env active' : 'optional'}
                  </span>
                </div>
                <div className="relative flex items-center">
                  <input
                    id="settings-gemini"
                    type={showGemini ? 'text' : 'password'}
                    value={geminiKey}
                    onChange={(e) => setGeminiKey(e.target.value)}
                    placeholder="AIza..."
                    autoComplete="off"
                    className="w-full pr-10 pl-3.5 py-2 bg-[#04060A]/85 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/60 focus:outline-none font-mono text-sm text-[#F4F8FF] placeholder:text-[#64748B]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowGemini((v) => !v)}
                    aria-label={showGemini ? 'Hide Gemini key' : 'Show Gemini key'}
                    className="absolute right-2.5 text-[#94A3B8] hover:text-white cursor-pointer"
                  >
                    {showGemini ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-sm">
                  <label htmlFor="settings-nvidia" className="text-[#CBD5E1]">
                    NVIDIA API Key
                  </label>
                  <span className="text-[#94A3B8]">
                    {liveSnapshot?.nvidiaConfigured ? '.env active' : 'nemotron-3.5-bolt-e4b'}
                  </span>
                </div>
                <div className="relative flex items-center">
                  <input
                    id="settings-nvidia"
                    type={showNvidia ? 'text' : 'password'}
                    value={nvidiaKey}
                    onChange={(e) => setNvidiaKey(e.target.value)}
                    placeholder="nvapi-..."
                    autoComplete="off"
                    className="w-full pr-10 pl-3.5 py-2 bg-[#04060A]/85 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/60 focus:outline-none font-mono text-sm text-[#F4F8FF] placeholder:text-[#64748B]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNvidia((v) => !v)}
                    aria-label={showNvidia ? 'Hide NVIDIA key' : 'Show NVIDIA key'}
                    className="absolute right-2.5 text-[#94A3B8] hover:text-white cursor-pointer"
                  >
                    {showNvidia ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-sm">
                  <label htmlFor="settings-olostep" className="text-[#CBD5E1]">
                    Olostep API Key
                  </label>
                  <span className="text-[#94A3B8]">
                    {liveSnapshot?.olostepConfigured ? '.env active' : 'optional'}
                  </span>
                </div>
                <div className="relative flex items-center">
                  <input
                    id="settings-olostep"
                    type={showOlostep ? 'text' : 'password'}
                    value={olostepKey}
                    onChange={(e) => setOlostepKey(e.target.value)}
                    placeholder="olo_..."
                    autoComplete="off"
                    className="w-full pr-10 pl-3.5 py-2 bg-[#04060A]/85 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/60 focus:outline-none font-mono text-sm text-[#F4F8FF] placeholder:text-[#64748B]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOlostep((v) => !v)}
                    aria-label={showOlostep ? 'Hide Olostep key' : 'Show Olostep key'}
                    className="absolute right-2.5 text-[#94A3B8] hover:text-white cursor-pointer"
                  >
                    {showOlostep ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={handleClearKeys}
                className="px-4 py-2 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#CBD5E1] cursor-pointer"
              >
                Clear Keys
              </button>
              <button
                type="submit"
                className="px-4 py-2 border border-[#C3E4F2]/[0.2] bg-[#04060A] hover:border-[#C3E4F2]/45 text-sm font-medium text-[#F4F8FF] cursor-pointer"
              >
                Save Keys
              </button>
            </div>
          </form>
        </section>

        {/* Account, MCP Token & Reset */}
        <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] divide-y divide-[#C3E4F2]/[0.1]">
          <div className="p-6 flex flex-wrap items-center justify-between gap-4">
            {user ? (
              <>
                <div className="space-y-0.5">
                  <div className="text-base font-semibold text-[#F4F8FF]">{user.name}</div>
                  <div className="font-mono text-sm text-[#94A3B8]">
                    {user.email} · {user.tenantId}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onSignOut()}
                  className="inline-flex items-center gap-2 px-4 py-2 border border-[#C3E4F2]/[0.18] bg-[#04060A]/80 hover:border-[#C3E4F2]/45 text-sm font-medium text-[#F4F8FF] cursor-pointer"
                >
                  <LogOut className="w-4 h-4 text-[#94A3B8]" />
                  <span>Sign Out</span>
                </button>
              </>
            ) : (
              <>
                <span className="text-sm text-[#94A3B8]">Not signed in</span>
                <button
                  type="button"
                  onClick={onOpenLogin}
                  className="px-4 py-2 border border-[#C3E4F2]/[0.18] bg-[#04060A] text-sm font-medium text-[#F4F8FF] cursor-pointer"
                >
                  Sign In
                </button>
              </>
            )}
          </div>

          {user && mcpToken && (
            <div className="p-6 space-y-2.5">
              <div className="flex items-center justify-between text-sm text-[#94A3B8]">
                <span>MCP Bearer Token</span>
                <button
                  type="button"
                  disabled={rotating}
                  onClick={() => void handleRotate()}
                  className="inline-flex items-center gap-1.5 text-sm text-[#CBD5E1] hover:text-white cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
                  <span>Rotate Token</span>
                </button>
              </div>
              <div className="flex items-center gap-2 p-3 bg-[#04060A]/85 border border-[#C3E4F2]/[0.14]">
                <code className="flex-1 font-mono text-sm text-[#F4F8FF] truncate">
                  {showToken ? mcpToken : `${mcpToken.slice(0, 12)}••••••••••••••••••••`}
                </code>
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label={showToken ? 'Hide token' : 'Show token'}
                  className="p-1.5 text-[#94A3B8] hover:text-white cursor-pointer"
                >
                  {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyToken()}
                  aria-label="Copy token"
                  className="p-1.5 text-[#CBD5E1] hover:text-white cursor-pointer"
                >
                  {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          <div className="p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-[#F4F8FF]">Workspace Snapshots</div>
              {cleared && <div className="text-sm text-[#A5E8F7]">Cleared</div>}
            </div>
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearWorkspace()}
              className="px-4 py-2 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer"
            >
              {clearing ? 'Resetting...' : 'Reset Workspace'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
