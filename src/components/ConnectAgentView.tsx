import { useEffect, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { AccountUser } from '../../server/accountStore';
import { SETUP_CLIENTS, type SetupClientKey } from '../data/rewindData';
import { getByokHeaders } from '../utils/apiFetch';

interface ConnectAgentViewProps {
  selectedClient: SetupClientKey;
  onSelectClient: (client: SetupClientKey) => void;
  user: AccountUser | null;
  mcpToken: string | null;
  onRotateMcpToken: () => Promise<void>;
  onOpenAuth: () => void;
  onSimulateSelfHealingRun: () => void;
}

interface McpToolItem {
  name: string;
  description: string;
}

interface McpTestResult {
  ok: boolean;
  protocolVersion?: string;
  serverName?: string;
  latencyMs: number;
  tools: McpToolItem[];
  error?: string;
}

function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => false);
  }
  return Promise.resolve(false);
}

export function ConnectAgentView({
  selectedClient,
  onSelectClient,
  user,
  mcpToken,
  onRotateMcpToken,
  onOpenAuth,
  onSimulateSelfHealingRun,
}: ConnectAgentViewProps) {
  const [copiedKey, setCopiedKey] = useState<'init' | 'cmd' | 'manual' | 'url' | 'token' | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [testingMcp, setTestingMcp] = useState(false);
  const [mcpTest, setMcpTest] = useState<McpTestResult | null>(null);
  const [origin, setOrigin] = useState('http://localhost:3000');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOrigin(window.location.origin);
    }
  }, []);

  const activeSpec =
    SETUP_CLIENTS.find((c) => c.id === selectedClient) ?? SETUP_CLIENTS[0];

  const liveMcpUrl = `${origin}/mcp`;

  const oneLineInitCommand = (() => {
    const clientFlag =
      selectedClient === 'cursor'
        ? '--cursor'
        : selectedClient === 'claude'
          ? '--claude'
          : '--antigravity';
    return mcpToken
      ? `npx tsx cli/rewind.ts init ${clientFlag} --token ${mcpToken}`
      : `npx tsx cli/rewind.ts init ${clientFlag}`;
  })();

  const defaultAntigravityCmd = 'npx tsx cli/rewind.ts init --antigravity';

  const configSnippet = (() => {
    if (activeSpec.isCodeSnippet) {
      return mcpToken
        ? activeSpec.manualSnippet.replace(
            'baseUrl: "http://localhost:3000"',
            `baseUrl: "http://localhost:3000", token: "${mcpToken}"`,
          )
        : activeSpec.manualSnippet;
    }
    try {
      const parsed = JSON.parse(activeSpec.manualSnippet) as {
        mcpServers: { rewind: Record<string, unknown> };
      };
      if (parsed.mcpServers.rewind.serverUrl) {
        parsed.mcpServers.rewind.serverUrl = liveMcpUrl;
      } else if (parsed.mcpServers.rewind.url) {
        parsed.mcpServers.rewind.url = liveMcpUrl;
      }
      if (mcpToken) {
        parsed.mcpServers.rewind.headers = { Authorization: `Bearer ${mcpToken}` };
      }
      return JSON.stringify(parsed, null, 2);
    } catch {
      return activeSpec.manualSnippet;
    }
  })();

  const handleCopy = async (
    key: 'init' | 'cmd' | 'manual' | 'url' | 'token',
    value: string,
  ) => {
    await copyText(value);
    setCopiedKey(key);
    window.setTimeout(() => {
      setCopiedKey((curr) => (curr === key ? null : curr));
    }, 1500);
  };

  const handleRotate = async () => {
    setRotating(true);
    try {
      await onRotateMcpToken();
    } finally {
      setRotating(false);
    }
  };

  const handleTestMcpConnection = async () => {
    setTestingMcp(true);
    const start = performance.now();
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...getByokHeaders(),
        ...(mcpToken ? { Authorization: `Bearer ${mcpToken}` } : {}),
      };
      const initRes = await fetch('/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'rewind-console', version: '1.0.0' },
          },
        }),
      });
      const initJson = (await initRes.json()) as {
        result?: { protocolVersion?: string; serverInfo?: { name?: string } };
        error?: { message?: string };
      };
      if (!initRes.ok || initJson.error) {
        throw new Error(initJson.error?.message || `MCP initialize failed (${initRes.status})`);
      }

      const listRes = await fetch('/mcp', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {},
        }),
      });
      const listJson = (await listRes.json()) as {
        result?: { tools?: McpToolItem[] };
        error?: { message?: string };
      };
      if (!listRes.ok || listJson.error) {
        throw new Error(listJson.error?.message || `MCP tools/list failed (${listRes.status})`);
      }

      const tools = Array.isArray(listJson.result?.tools) ? listJson.result!.tools! : [];
      setMcpTest({
        ok: true,
        protocolVersion: initJson.result?.protocolVersion ?? '2025-03-26',
        serverName: initJson.result?.serverInfo?.name ?? 'rewind-mcp-gateway',
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
        tools,
      });
    } catch (err) {
      setMcpTest({
        ok: false,
        latencyMs: Math.max(1, Math.round(performance.now() - start)),
        tools: [],
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTestingMcp(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-4xl mx-auto p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="font-display text-xl font-bold tracking-[-0.02em] text-[#F4F8FF]">
            Connect MCP
          </h1>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onSimulateSelfHealingRun}
              className="px-4 py-2 border border-[#C3E4F2]/[0.16] bg-[#070B12] hover:border-[#C3E4F2]/40 text-sm font-medium text-[#F4F8FF] cursor-pointer whitespace-nowrap"
            >
              Run Rogue Agent Demo
            </button>
            <button
              type="button"
              disabled={testingMcp}
              onClick={() => void handleTestMcpConnection()}
              className="icy-crystal-cta inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60"
            >
              <Activity className="w-4 h-4 text-[#A5F3FC]" />
              <span>{testingMcp ? 'Testing...' : 'Test MCP Connection'}</span>
            </button>
          </div>
        </div>

        {/* One-Command Auto-Installer */}
        <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-base font-semibold text-[#F4F8FF]">
              <Terminal className="w-4 h-4 text-[#94A3B8]" />
              <span>One-Command Installer</span>
            </div>

            <button
              type="button"
              onClick={() => void handleCopy('init', oneLineInitCommand)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer"
            >
              {copiedKey === 'init' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedKey === 'init' ? 'Copied' : 'Copy Command'}</span>
            </button>
          </div>

          <div className="p-3.5 bg-[#04060A]/85 border border-[#C3E4F2]/[0.14] flex items-center justify-between gap-3 overflow-x-auto">
            <code className="font-mono text-sm text-[#F4F8FF] whitespace-nowrap">
              {defaultAntigravityCmd}
            </code>
          </div>
        </section>

        {/* Live MCP Ping Result */}
        {mcpTest && (
          <section className="p-6 border border-[#C3E4F2]/[0.18] bg-[#070B12]/85 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-sm font-semibold">
                {mcpTest.ok ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-[#A5E8F7]" />
                    <span className="text-[#F4F8FF]">
                      {mcpTest.serverName} · MCP {mcpTest.protocolVersion}
                    </span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-4 h-4 text-[#FCA5A5]" />
                    <span className="text-[#FCA5A5]">{mcpTest.error}</span>
                  </>
                )}
              </div>
              <span className="font-mono text-sm text-[#94A3B8] tabular-nums">
                {mcpTest.tools.length} tools · {mcpTest.latencyMs}ms
              </span>
            </div>

            {mcpTest.tools.length > 0 && (
              <div className="max-h-56 overflow-y-auto divide-y divide-[#C3E4F2]/[0.08] border border-[#C3E4F2]/[0.12] bg-[#04060A]/85">
                {mcpTest.tools.map((tool) => (
                  <div
                    key={tool.name}
                    className="px-4 py-2.5 flex items-baseline justify-between gap-4"
                  >
                    <span className="font-mono text-sm text-[#F4F8FF] shrink-0">{tool.name}</span>
                    <span className="text-sm text-[#94A3B8] truncate">{tool.description}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Endpoint & Bearer Token */}
        <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] divide-y divide-[#C3E4F2]/[0.1]">
          <div className="p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <div className="text-sm text-[#94A3B8]">MCP Endpoint</div>
              <code className="font-mono text-sm text-[#F4F8FF] block truncate">{liveMcpUrl}</code>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy('url', liveMcpUrl)}
              className="px-3.5 py-2 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer"
            >
              {copiedKey === 'url' ? 'Copied' : 'Copy'}
            </button>
          </div>

          <div className="p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-2 text-sm text-[#94A3B8]">
                <KeyRound className="w-4 h-4 text-[#94A3B8]" />
                <span>Bearer Token</span>
                {user && <span className="font-mono text-[#CBD5E1]">({user.tenantId})</span>}
              </div>
              {user && mcpToken ? (
                <code className="font-mono text-sm text-[#F4F8FF] block truncate">
                  {showToken ? mcpToken : `${mcpToken.slice(0, 12)}••••••••••••••••••••`}
                </code>
              ) : (
                <span className="text-sm text-[#94A3B8]">Sign in for a personal token</span>
              )}
            </div>

            {user && mcpToken ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label={showToken ? 'Hide token' : 'Show token'}
                  className="p-2 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 text-[#94A3B8] hover:text-white cursor-pointer"
                >
                  {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopy('token', mcpToken)}
                  className="px-3.5 py-2 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer"
                >
                  {copiedKey === 'token' ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  disabled={rotating}
                  onClick={() => void handleRotate()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-[#C3E4F2]/[0.16] bg-[#04060A]/80 hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-4 h-4 ${rotating ? 'animate-spin' : ''}`} />
                  <span>Rotate</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={onOpenAuth}
                className="px-4 py-2 border border-[#C3E4F2]/[0.18] bg-[#04060A] text-sm text-[#F4F8FF] cursor-pointer"
              >
                Sign In
              </button>
            )}
          </div>
        </section>

        {/* Client Config Tabs */}
        <div role="tablist" aria-label="Choose AI client" className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {SETUP_CLIENTS.map((client) => {
            const isActive = client.id === activeSpec.id;
            return (
              <button
                key={client.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelectClient(client.id)}
                className={`px-4 py-2.5 text-sm font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-[#070B12] border-[#C3E4F2]/50 text-[#F4F8FF]'
                    : 'bg-[#04060A]/75 border-[#C3E4F2]/[0.12] text-[#94A3B8] hover:text-[#F4F8FF]'
                }`}
              >
                {client.label}
              </button>
            );
          })}
        </div>

        {/* Manual JSON Config + CLI Command */}
        <section className="bg-[#070B12]/80 backdrop-blur-md border border-[#C3E4F2]/[0.14] overflow-hidden">
          <div className="px-6 py-3.5 border-b border-[#C3E4F2]/[0.12] flex items-center justify-between gap-3">
            <span className="font-mono text-sm text-[#94A3B8]">{activeSpec.configPath}</span>
            <button
              type="button"
              onClick={() => void handleCopy('manual', configSnippet)}
              className="inline-flex items-center gap-1.5 text-sm text-[#F4F8FF] hover:text-[#A5E8F7] cursor-pointer"
            >
              {copiedKey === 'manual' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedKey === 'manual' ? 'Copied' : 'Copy Config'}</span>
            </button>
          </div>
          <pre className="p-6 font-mono text-sm leading-relaxed text-[#CBD5E1] overflow-x-auto m-0">
            {configSnippet}
          </pre>
          <div className="px-6 py-3.5 border-t border-[#C3E4F2]/[0.12] flex items-center justify-between gap-4 bg-[#04060A]/70">
            <code className="font-mono text-sm text-[#F4F8FF] truncate">{activeSpec.command}</code>
            <button
              type="button"
              onClick={() => void handleCopy('cmd', activeSpec.command)}
              className="px-3.5 py-1.5 border border-[#C3E4F2]/[0.16] bg-[#070B12] hover:border-[#C3E4F2]/40 text-sm text-[#F4F8FF] cursor-pointer shrink-0"
            >
              {copiedKey === 'cmd' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
