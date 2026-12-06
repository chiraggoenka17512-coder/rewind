import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Trash2, X } from 'lucide-react';
import { getStoredByokKeys, saveStoredByokKeys } from '../utils/apiFetch';

interface ByokApiKeysModalProps {
  open: boolean;
  onClose: () => void;
  serverGeminiConfigured: boolean;
  serverNvidiaConfigured?: boolean;
  serverOlostepConfigured: boolean;
  onKeysChanged?: () => void;
}

export function ByokApiKeysModal({
  open,
  onClose,
  serverGeminiConfigured,
  serverNvidiaConfigured = false,
  serverOlostepConfigured,
  onKeysChanged,
}: ByokApiKeysModalProps) {
  const [geminiKey, setGeminiKey] = useState('');
  const [nvidiaKey, setNvidiaKey] = useState('');
  const [olostepKey, setOlostepKey] = useState('');
  const [showGemini, setShowGemini] = useState(false);
  const [showNvidia, setShowNvidia] = useState(false);
  const [showOlostep, setShowOlostep] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const stored = getStoredByokKeys();
    setGeminiKey(stored.geminiApiKey);
    setNvidiaKey(stored.nvidiaApiKey);
    setOlostepKey(stored.olostepApiKey);
    setSavedNotice(null);
  }, [open]);

  if (!open) return null;

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    saveStoredByokKeys({
      geminiApiKey: geminiKey,
      nvidiaApiKey: nvidiaKey,
      olostepApiKey: olostepKey,
    });
    setSavedNotice('Saved to browser storage');
    onKeysChanged?.();
  };

  const handleClear = () => {
    setGeminiKey('');
    setNvidiaKey('');
    setOlostepKey('');
    saveStoredByokKeys({ geminiApiKey: '', nvidiaApiKey: '', olostepApiKey: '' });
    setSavedNotice('Cleared');
    onKeysChanged?.();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="API Keys"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
    >
      <div className="w-full max-w-md bg-[#070B12]/90 backdrop-blur-xl border border-[#C3E4F2]/[0.22] shadow-[inset_0_1px_0_rgba(235,248,255,0.12),0_24px_60px_rgba(2,6,16,0.7)] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#C3E4F2]/[0.12] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#A5E8F7]" />
            <h2 className="font-display text-[15px] font-semibold text-[#F4F8FF]">API Keys</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close API keys modal"
            className="p-1 text-[#94A3B8] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <label htmlFor="byok-gemini" className="text-[#CBD5E1] uppercase">
                Gemini Key
              </label>
              <span className="text-[#94A3B8]">
                {serverGeminiConfigured ? '.env active' : 'optional'}
              </span>
            </div>
            <div className="relative flex items-center">
              <input
                id="byok-gemini"
                type={showGemini ? 'text' : 'password'}
                value={geminiKey}
                onChange={(e) => setGeminiKey(e.target.value)}
                placeholder="AIza..."
                autoComplete="off"
                className="w-full pr-10 pl-3 py-2 bg-[#04060A]/80 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/65 focus:outline-none font-mono text-[12.5px] text-[#F4F8FF] placeholder:text-[#64748B]"
              />
              <button
                type="button"
                onClick={() => setShowGemini((v) => !v)}
                className="absolute right-2.5 text-[#94A3B8] hover:text-white cursor-pointer"
              >
                {showGemini ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <label htmlFor="byok-nvidia" className="text-[#CBD5E1] uppercase">
                NVIDIA Key (Nemotron 3.5 Bolt E4B)
              </label>
              <span className="text-[#94A3B8]">
                {serverNvidiaConfigured ? '.env active' : 'optional'}
              </span>
            </div>
            <div className="relative flex items-center">
              <input
                id="byok-nvidia"
                type={showNvidia ? 'text' : 'password'}
                value={nvidiaKey}
                onChange={(e) => setNvidiaKey(e.target.value)}
                placeholder="nvapi-..."
                autoComplete="off"
                className="w-full pr-10 pl-3 py-2 bg-[#04060A]/80 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/65 focus:outline-none font-mono text-[12.5px] text-[#F4F8FF] placeholder:text-[#64748B]"
              />
              <button
                type="button"
                onClick={() => setShowNvidia((v) => !v)}
                className="absolute right-2.5 text-[#94A3B8] hover:text-white cursor-pointer"
              >
                {showNvidia ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between font-mono text-[11px]">
              <label htmlFor="byok-olostep" className="text-[#CBD5E1] uppercase">
                Olostep Key
              </label>
              <span className="text-[#94A3B8]">
                {serverOlostepConfigured ? '.env active' : 'optional'}
              </span>
            </div>
            <div className="relative flex items-center">
              <input
                id="byok-olostep"
                type={showOlostep ? 'text' : 'password'}
                value={olostepKey}
                onChange={(e) => setOlostepKey(e.target.value)}
                placeholder="olo_..."
                autoComplete="off"
                className="w-full pr-10 pl-3 py-2 bg-[#04060A]/80 border border-[#C3E4F2]/[0.16] focus:border-[#67E8F9]/65 focus:outline-none font-mono text-[12.5px] text-[#F4F8FF] placeholder:text-[#64748B]"
              />
              <button
                type="button"
                onClick={() => setShowOlostep((v) => !v)}
                className="absolute right-2.5 text-[#94A3B8] hover:text-white cursor-pointer"
              >
                {showOlostep ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {savedNotice && (
            <div className="px-3 py-1.5 border border-[#10B981]/40 bg-[#10B981]/10 font-mono text-[11px] text-[#6EE7B7]">
              {savedNotice}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#C3E4F2]/[0.1]">
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#C3E4F2]/[0.14] text-[#94A3B8] hover:text-white font-mono text-[11px] cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 border border-[#C3E4F2]/[0.14] text-[#CBD5E1] font-mono text-[11px] cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                className="icy-crystal-cta px-4 py-1.5 text-[12px] font-semibold cursor-pointer"
              >
                Save Keys
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
