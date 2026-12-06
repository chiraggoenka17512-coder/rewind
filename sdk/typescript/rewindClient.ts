import crypto from 'node:crypto';
import type { EffectClass, KernelSnapshot, SafetyTier, StepValidatorResult } from '../../server/types.ts';
import { createOlostepTools, type CreateOlostepToolsOptions, type OlostepTools } from './olostepTools.ts';

export { createOlostepTools } from './olostepTools.ts';
export type {
  CreateOlostepToolsOptions,
  OlostepAnswerParams,
  OlostepCallOptions,
  OlostepCrawlParams,
  OlostepFormat,
  OlostepScrapeParams,
  OlostepSearchParams,
  OlostepToolExecutionResult,
  OlostepTools,
} from './olostepTools.ts';

export interface RewindToolContext {
  idempotencyKey: string;
  tenantId?: string;
}

export interface RewindToolAdapter<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
  TSnapshot = Record<string, unknown>,
> {
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
  readonly effectClass: EffectClass;
  readonly tier: SafetyTier;
  readonly inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  readonly outputSchema?: Record<string, unknown>;
  readonly capabilities: {
    snapshot: boolean;
    undo: boolean;
    replay: boolean;
    validator: boolean;
    idempotent: boolean;
  };
  validate(input: TInput): Promise<StepValidatorResult> | StepValidatorResult;
  snapshot(input: TInput, ctx: RewindToolContext): Promise<TSnapshot> | TSnapshot;
  execute(
    input: TInput,
    ctx: RewindToolContext,
  ): Promise<{ output: TOutput; snapshot?: TSnapshot; idempotentReplay?: boolean }>;
  undo(snapshot: TSnapshot, reason: string): Promise<{ summary: string }>;
  replay(input: TInput, ctx: RewindToolContext): Promise<{ output: TOutput }>;
}

/** Typed helper for authoring a Rewind-compliant transactional tool adapter. */
export function defineTool<
  TInput extends Record<string, unknown>,
  TOutput extends Record<string, unknown>,
  TSnapshot = Record<string, unknown>,
>(adapter: RewindToolAdapter<TInput, TOutput, TSnapshot>): RewindToolAdapter<TInput, TOutput, TSnapshot> {
  return adapter;
}

export interface RewindClientOptions {
  baseUrl?: string;
  token?: string;
  tenantId?: string;
}

/** Zero-dependency TypeScript SDK client for the Rewind Transactional MCP Runtime. */
export class RewindClient {
  readonly baseUrl: string;
  readonly tenantId: string;
  private readonly token?: string;

  constructor(options?: RewindClientOptions) {
    this.baseUrl = (options?.baseUrl ?? 'http://localhost:3000').replace(/\/+$/, '');
    this.token = options?.token;
    this.tenantId = options?.tenantId ?? 'default';
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Rewind-Tenant': this.tenantId,
    };
    if (this.token) {
      h.Authorization = `Bearer ${this.token}`;
    }
    return h;
  }

  private async requestJson<T>(pathName: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${this.baseUrl}${pathName}`, {
      ...init,
      headers: { ...this.headers(), ...(init?.headers ?? {}) },
    });
    const data = (await res.json()) as T & { error?: string };
    if (!res.ok) {
      throw new Error(data?.error ?? `Rewind HTTP ${res.status}`);
    }
    return data;
  }

  static generateIdempotencyKey(prefix = 'step'): string {
    return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
  }

  async getState(): Promise<KernelSnapshot> {
    return this.requestJson<KernelSnapshot>('/api/state');
  }

  async acquireLease(owner: string, ttlMs?: number): Promise<{ leaseId: string; expiresAt: number }> {
    const res = await this.requestJson<{ lease: { leaseId: string; expiresAt: number } }>('/api/lease/acquire', {
      method: 'POST',
      body: JSON.stringify({ owner, ttlMs }),
    });
    return res.lease;
  }

  async releaseLease(leaseId: string): Promise<void> {
    await this.requestJson('/api/lease/release', {
      method: 'POST',
      body: JSON.stringify({ leaseId }),
    });
  }

  async callTool<TArgs extends Record<string, unknown>>(
    toolName: string,
    args: TArgs,
    options?: {
      idempotencyKey?: string;
      leaseId?: string;
      branchId?: string;
      ghostMode?: boolean;
      replayMode?: boolean;
    },
  ) {
    return this.requestJson<{
      result: {
        checkpoint: KernelSnapshot['checkpoints'][number];
        outcome: string;
        errorReason?: string;
      };
      snapshot: KernelSnapshot;
    }>('/api/tools/call', {
      method: 'POST',
      body: JSON.stringify({
        toolName,
        args,
        idempotencyKey: options?.idempotencyKey ?? RewindClient.generateIdempotencyKey(toolName),
        leaseId: options?.leaseId,
        branchId: options?.branchId,
        ghostMode: options?.ghostMode,
        replayMode: options?.replayMode,
      }),
    });
  }

  /** Returns typed transactional Olostep tools (`scrapeUrl`, `searchWeb`, `crawlSite`, `answerQuery`) */
  olostepTools(options?: CreateOlostepToolsOptions): OlostepTools {
    return createOlostepTools(this, options);
  }

  async rewindToCheckpoint(checkpointId: string, reason: string, leaseId?: string) {
    return this.requestJson<{ revertedCount: number; snapshot: KernelSnapshot }>('/api/rewind', {
      method: 'POST',
      body: JSON.stringify({ checkpointId, reason, leaseId }),
    });
  }

  async flushCommitBarrier(leaseId?: string) {
    return this.requestJson<{ flushedCount: number; snapshot: KernelSnapshot }>('/api/commit-barrier/flush', {
      method: 'POST',
      body: JSON.stringify({ leaseId }),
    });
  }

  async replayCheckpoint(checkpointId: string) {
    return this.requestJson<{ snapshot: KernelSnapshot }>('/api/checkpoints/replay', {
      method: 'POST',
      body: JSON.stringify({ checkpointId }),
    });
  }

  async resumeTask() {
    return this.requestJson<{ finalText: string; snapshot: KernelSnapshot }>('/api/agent/resume', {
      method: 'POST',
    });
  }

  async mcpRpc(method: string, params: Record<string, unknown> = {}) {
    return this.requestJson<Record<string, unknown>>('/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }),
    });
  }
}
