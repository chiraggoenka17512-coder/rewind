import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimePolicy } from './types.ts';

export interface RewindRuntimeConfig {
  dataDir: string;
  workspaceBaseDir: string;
  policy: RuntimePolicy;
  configSource: 'env+file' | 'file' | 'env' | 'defaults';
  authMode: 'open_preview' | 'bearer_token' | 'multi_tenant_keys';
  /** Map of tenantId -> Bearer token (never sent to frontend) */
  tenantTokens: Map<string, string>;
  globalMcpToken: string | null;
  olostep: {
    /** Server-only API key (never sent to frontend or serialized to disk) */
    apiKey: string | null;
    mcpUrl: string;
    apiBaseUrl: string;
    configured: boolean;
  };
}

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
}

export function getNvidiaModel(): string {
  return process.env.NVIDIA_MODEL?.trim() || 'nvidia/nemotron-3.5-bolt-e4b';
}

export function getNvidiaApiBaseUrl(): string {
  return (process.env.NVIDIA_API_BASE_URL?.trim() || 'https://integrate.api.nvidia.com/v1').replace(
    /\/+$/,
    '',
  );
}

export function usesThinkingLevel(model: string): boolean {
  return /gemini-(?:3|4)/i.test(model);
}

export const DEFAULT_RUNTIME_POLICY: RuntimePolicy = {
  autoPromoteGhost: false,
  maxFileSizeKb: 64,
  protectedPatterns: ['.env', '.env.*', '*.pem', '*.key', 'secrets.*'],
  maxRetries: 3,
  maxRewindDepth: 10,
  onCompensationFailure: 'escalate_human',
  requireHumanApprovalForIrreversible: false,
  requireApprovalForWebhooks: false,
  maxPaymentCents: 1_000_000, // $10,000 safety validator ceiling
  leaseTtlMs: 30_000,
  blockPromptInjection: true,
  strictSecretScan: true,
};

function parsePositiveInt(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function parseBool(val: unknown, fallback: boolean): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  return fallback;
}

export function sanitizeTenantId(raw: string | undefined | null): string {
  const cleaned = String(raw ?? 'default')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 40);
  return cleaned || 'default';
}

export function loadRuntimeConfig(cwd = process.cwd()): RewindRuntimeConfig {
  const configPath = path.resolve(cwd, process.env.REWIND_CONFIG_FILE || 'rewind.config.json');
  let filePolicy: Partial<RuntimePolicy> = {};
  let hasFile = false;

  if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
        policy?: Partial<RuntimePolicy>;
      };
      if (raw && typeof raw === 'object' && raw.policy && typeof raw.policy === 'object') {
        filePolicy = raw.policy;
        hasFile = true;
      }
    } catch {
      // Malformed config file falls back cleanly to defaults + env
    }
  }

  const envKeys = [
    'REWIND_MAX_RETRIES',
    'REWIND_MAX_DEPTH',
    'REWIND_ON_COMPENSATION_FAILURE',
    'REWIND_REQUIRE_HUMAN_APPROVAL',
    'REWIND_AUTO_PROMOTE_GHOST',
    'REWIND_MAX_PAYMENT_CENTS',
    'REWIND_LEASE_TTL_MS',
    'REWIND_MAX_FILE_SIZE_KB',
    'REWIND_BLOCK_PROMPT_INJECTION',
    'REWIND_STRICT_SECRET_SCAN',
    'OLOSTEP_API_KEY',
    'OLOSTEP_MCP_URL',
  ];
  const hasEnv = envKeys.some((k) => Boolean(process.env[k]?.trim()));

  const onCompFailRaw =
    process.env.REWIND_ON_COMPENSATION_FAILURE ?? filePolicy.onCompensationFailure;
  const onCompensationFailure: RuntimePolicy['onCompensationFailure'] =
    onCompFailRaw === 'halt' ? 'halt' : 'escalate_human';

  const policy: RuntimePolicy = {
    autoPromoteGhost: parseBool(
      process.env.REWIND_AUTO_PROMOTE_GHOST ?? filePolicy.autoPromoteGhost,
      DEFAULT_RUNTIME_POLICY.autoPromoteGhost,
    ),
    maxFileSizeKb: parsePositiveInt(
      process.env.REWIND_MAX_FILE_SIZE_KB ?? filePolicy.maxFileSizeKb,
      4,
      512,
      DEFAULT_RUNTIME_POLICY.maxFileSizeKb,
    ),
    protectedPatterns: Array.isArray(filePolicy.protectedPatterns)
      ? filePolicy.protectedPatterns.map((p) => String(p).trim()).filter(Boolean)
      : [...DEFAULT_RUNTIME_POLICY.protectedPatterns],
    maxRetries: parsePositiveInt(
      process.env.REWIND_MAX_RETRIES ?? filePolicy.maxRetries,
      1,
      20,
      DEFAULT_RUNTIME_POLICY.maxRetries,
    ),
    maxRewindDepth: parsePositiveInt(
      process.env.REWIND_MAX_DEPTH ?? filePolicy.maxRewindDepth,
      1,
      50,
      DEFAULT_RUNTIME_POLICY.maxRewindDepth,
    ),
    onCompensationFailure,
    requireHumanApprovalForIrreversible: parseBool(
      process.env.REWIND_REQUIRE_HUMAN_APPROVAL ??
        filePolicy.requireHumanApprovalForIrreversible ??
        filePolicy.requireApprovalForWebhooks,
      DEFAULT_RUNTIME_POLICY.requireHumanApprovalForIrreversible,
    ),
    requireApprovalForWebhooks: parseBool(
      process.env.REWIND_REQUIRE_HUMAN_APPROVAL ??
        filePolicy.requireApprovalForWebhooks ??
        filePolicy.requireHumanApprovalForIrreversible,
      DEFAULT_RUNTIME_POLICY.requireHumanApprovalForIrreversible,
    ),
    maxPaymentCents: parsePositiveInt(
      process.env.REWIND_MAX_PAYMENT_CENTS ?? filePolicy.maxPaymentCents,
      100,
      100_000_000,
      DEFAULT_RUNTIME_POLICY.maxPaymentCents,
    ),
    leaseTtlMs: parsePositiveInt(
      process.env.REWIND_LEASE_TTL_MS ?? filePolicy.leaseTtlMs,
      5_000,
      300_000,
      DEFAULT_RUNTIME_POLICY.leaseTtlMs,
    ),
    blockPromptInjection: parseBool(
      process.env.REWIND_BLOCK_PROMPT_INJECTION ?? filePolicy.blockPromptInjection,
      true,
    ),
    strictSecretScan: parseBool(
      process.env.REWIND_STRICT_SECRET_SCAN ?? filePolicy.strictSecretScan,
      true,
    ),
  };

  // Multi-tenant API keys via REWIND_TENANTS="acme:secret1,beta:secret2"
  const tenantTokens = new Map<string, string>();
  const rawTenants = process.env.REWIND_TENANTS?.trim();
  if (rawTenants) {
    for (const pair of rawTenants.split(',')) {
      const idx = pair.indexOf(':');
      if (idx <= 0) continue;
      const tid = sanitizeTenantId(pair.slice(0, idx));
      const token = pair.slice(idx + 1).trim();
      if (tid && token) {
        tenantTokens.set(tid, token);
      }
    }
  }

  const globalMcpToken = process.env.REWIND_MCP_TOKEN?.trim() || null;

  const authMode: RewindRuntimeConfig['authMode'] =
    tenantTokens.size > 0
      ? 'multi_tenant_keys'
      : globalMcpToken
        ? 'bearer_token'
        : 'open_preview';

  const configSource: RewindRuntimeConfig['configSource'] =
    hasEnv && hasFile ? 'env+file' : hasFile ? 'file' : hasEnv ? 'env' : 'defaults';

  const isVercel = Boolean(process.env.VERCEL);
  const dataDir = process.env.REWIND_DATA_DIR
    ? path.resolve(cwd, process.env.REWIND_DATA_DIR)
    : isVercel
      ? path.join(os.tmpdir(), 'rewind-data')
      : path.resolve(cwd, 'rewind-data');
  const workspaceBaseDir = process.env.REWIND_WORKSPACE_DIR
    ? path.resolve(cwd, process.env.REWIND_WORKSPACE_DIR)
    : isVercel
      ? path.join(os.tmpdir(), 'rewind-workspace')
      : path.resolve(cwd, 'rewind-workspace');

  const olostepApiKey = process.env.OLOSTEP_API_KEY?.trim() || null;
  const olostepMcpUrl =
    process.env.OLOSTEP_MCP_URL?.trim() || 'https://mcp.olostep.com/mcp';
  const olostepApiBaseUrl =
    process.env.OLOSTEP_API_BASE_URL?.trim() || 'https://api.olostep.com/v1';

  return {
    dataDir,
    workspaceBaseDir,
    policy,
    configSource,
    authMode,
    tenantTokens,
    globalMcpToken,
    olostep: {
      apiKey: olostepApiKey,
      mcpUrl: olostepMcpUrl,
      apiBaseUrl: olostepApiBaseUrl,
      configured: Boolean(olostepApiKey),
    },
  };
}
