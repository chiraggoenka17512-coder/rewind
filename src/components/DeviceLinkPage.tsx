import { useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Copy, Eye, EyeOff, KeyRound, RefreshCw } from 'lucide-react';
import type { AccountUser } from '../../server/accountStore';
import { AuthPage } from './AuthPage';
import { IcyAmbientBackdrop } from './IcyAmbientBackdrop';

interface DeviceLinkPageProps {
  user: AccountUser | null;
  mcpToken: string | null;
  clientKey: string;
  onEmailLogin: (email: string, password: string) => Promise<void>;
  onEmailSignup: (name: string, email: string, password: string) => Promise<void>;
  onRotateMcpToken: () => Promise<void>;
  onOpenConsole: () => void;
  onGoHome: () => void;
}

export function DeviceLinkPage({
  user,
  mcpToken,
  clientKey,
  onEmailLogin,
  onEmailSignup,
  onRotateMcpToken,
  onOpenConsole,
  onGoHome,
}: DeviceLinkPageProps) {
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [showToken, setShowToken] = useState(false);
  const [copied, setCopied] = useState<'token' | 'config' | null>(null);
  const [rotating, setRotating] = useState(false);

  if (!user) {
    return (
      <AuthPage
        initialMode={authMode}
        onEmailLogin={onEmailLogin}
        onEmailSignup={onEmailSignup}
        onSwitchMode={setAuthMode}
        onGoHome={onGoHome}
      />
    );
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const isAntigravity = clientKey.toLowerCase().includes('antigravity');
  const tokenValue = mcpToken ?? user.mcpTokenPrefix;

  const configSnippet = JSON.stringify(
    {
      mcpServers: {
        rewind: {
          ...(isAntigravity ? { serverUrl: `${origin}/mcp` } : { type: 'http', url: `${origin}/mcp` }),
          headers: {
            Authorization: `Bearer ${tokenValue}`,
          },
        },
      },
    },
    null,
    2,
  );

  const copyValue = async (which: 'token' | 'config', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
      window.setTimeout(() => setCopied((c) => (c === which ? null : c)), 1500);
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
    <div className="relative min-h-screen w-full overflow-y-auto bg-[#04060A] text-[#F4F8FF] flex flex-col">
      <IcyAmbientBackdrop />

      <header className="relative z-10 h-16 px-6 sm:px-10 border-b border-[#C3E4F2]/[0.14] bg-[#04060A]/65 backdrop-blur-md flex items-center justify-between shrink-0">
        <button
          type="button"
          onClick={onOpenConsole}
          className="inline-flex items-center gap-2 text-sm font-medium text-[#CBD5E1] hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Console</span>
        </button>

        <span className="font-mono text-sm text-[#94A3B8]">{user.email}</span>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center p-6">
        <div className="w-full max-w-xl bg-[#070B12]/85 backdrop-blur-xl border border-[#C3E4F2]/[0.18] p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <KeyRound className="w-5 h-5 text-[#94A3B8]" />
              <h1 className="font-display text-xl font-bold text-[#F4F8FF]">
                MCP Token &amp; Connect
              </h1>
            </div>
            <span className="font-mono text-sm px-2.5 py-1 border border-[#C3E4F2]/[0.16] bg-[#04060A]/70 text-[#CBD5E1]">
              {user.tenantId}
            </span>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-sm text-[#94A3B8]">
              <span>Bearer Token</span>
              <button
                type="button"
                disabled={rotating}
                onClick={() => void handleRotate()}
                className="inline-flex items-center gap-1.5 text-sm text-[#CBD5E1] hover:text-white cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
                <span>Rotate</span>
              </button>
            </div>

            <div className="flex items-center gap-2 p-3 bg-[#04060A]/85 border border-[#C3E4F2]/[0.14]">
              <code className="flex-1 font-mono text-sm text-[#F4F8FF] truncate">
                {showToken ? tokenValue : `${tokenValue.slice(0, 12)}••••••••••••••••••••`}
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
                onClick={() => void copyValue('token', tokenValue)}
                aria-label="Copy token"
                className="px-3 py-1.5 border border-[#C3E4F2]/[0.16] bg-[#070B12] text-sm text-[#F4F8FF] hover:border-[#C3E4F2]/40 cursor-pointer"
              >
                {copied === 'token' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-sm text-[#94A3B8]">
              <span>MCP Config</span>
              <button
                type="button"
                onClick={() => void copyValue('config', configSnippet)}
                className="inline-flex items-center gap-1.5 text-sm text-[#CBD5E1] hover:text-white cursor-pointer"
              >
                {copied === 'config' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copied === 'config' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="p-4 bg-[#04060A]/90 border border-[#C3E4F2]/[0.14] font-mono text-sm text-[#CBD5E1] overflow-x-auto m-0">
              {configSnippet}
            </pre>
          </div>

          <button
            type="button"
            onClick={onOpenConsole}
            className="icy-crystal-cta w-full py-2.5 px-4 inline-flex items-center justify-center gap-2 text-sm font-semibold cursor-pointer"
          >
            <span>Open Console</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </main>
    </div>
  );
}
