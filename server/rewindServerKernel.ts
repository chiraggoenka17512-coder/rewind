import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_RUNTIME_POLICY, sanitizeTenantId, type RewindRuntimeConfig } from './config.ts';
import {
  deleteBranchFile,
  listBranchFiles,
  materializeBranchOverlay,
  readBranchFile,
  removeBranchOverlayDir,
  writeBranchFile,
} from './cowWorkspace.ts';
import { ExternalServicesStore } from './externalServices.ts';
import { getEnvLlmStatus } from './llmProvider.ts';
import {
  buildBuiltinOlostepUpstream,
  callOlostepRestApi,
  DEFAULT_OLOSTEP_API_BASE_URL,
  DEFAULT_OLOSTEP_MCP_URL,
  extractOlostepPayloadContent,
  isOlostepReadOnlyTool,
  isOlostepToolName,
  normalizeOlostepOperation,
  OLOSTEP_UPSTREAM_ID,
  OlostepSnapshotStore,
  validateOlostepInput,
} from './olostepProvider.ts';
import { sanitizeOlostepPayload, sanitizeUntrustedJson } from './promptInjectionGuard.ts';
import { assertSafePublicUrl, resolveWorkspacePath } from './security.ts';
import {
  reconcileSemanticConflicts,
  runSemanticMerge,
  type BranchDeltaInput,
  type ReconcileOptions,
} from './semanticMerger.ts';
import type {
  AgentMessage,
  AuditSummary,
  BenchmarkComparisonReport,
  BranchState,
  Checkpoint,
  CheckpointStateSnapshot,
  DeferredQueueItem,
  EffectClass,
  IdempotencyRecord,
  KernelEvent,
  KernelSnapshot,
  ManualInterventionRecord,
  McpInterceptFrame,
  OlostepSnapshotArtifact,
  PendingApprovalRecord,
  RemainingEffectItem,
  RunTelemetry,
  RuntimeConfigSummary,
  RuntimeMetrics,
  RuntimePolicy,
  SafetyTier,
  SemanticMergeReport,
  TaskLease,
  ToolDescriptor,
  UpstreamMcpServer,
  UpstreamToolDescriptor,
  WebhookDeliveryRecord,
} from './types.ts';
import { runStepValidator } from './validators.ts';
import {
  buildUnifiedDiff,
  ensureWorkspaceInitialized,
  listWorkspaceFiles,
  resetWorkspaceToStarter,
  runGhostFileRehearsal,
} from './workspace.ts';

export interface StepExecutionResult {
  checkpoint: Checkpoint;
  outcome: 'ok' | 'failed' | 'ghost_failed' | 'awaiting_approval';
  errorReason?: string;
}

interface PersistedState {
  tenantId: string;
  taskPrompt: string;
  status: KernelSnapshot['status'];
  activeCheckpointId: string;
  activeBranchId: string;
  branchCounter: number;
  checkpointCounter: number;
  queueCounter: number;
  frameCounter: number;
  eventCounter: number;
  rewindCount: number;
  retryCount: number;
  timeLostToFailuresMs: number;
  compensationAttempts: number;
  compensationSuccesses: number;
  compensationFailures: number;
  idempotentReplays: number;
  olostepLiveCalls?: number;
  olostepCacheHits?: number;
  promptInjectionsBlocked?: number;
  validatorFailures: number;
  manualEscalations: number;
  totalTokensAccumulated: number;
  pendingGhostCheckpointId: string | null;
  pendingApproval: PendingApprovalRecord | null;
  manualIntervention: ManualInterventionRecord | null;
  resumedFromCheckpointId: string | null;
  policy: RuntimePolicy;
  branches?: Record<string, BranchState>;
  messages: AgentMessage[];
  checkpoints: Checkpoint[];
  commitBarrier: DeferredQueueItem[];
  idempotencyIndex: Record<string, IdempotencyRecord>;
  webhookDeliveries: WebhookDeliveryRecord[];
  upstreams: UpstreamMcpServer[];
  mcpFrames: McpInterceptFrame[];
  eventLog: KernelEvent[];
  lastRunMetrics?: RunTelemetry | null;
  benchmark?: BenchmarkComparisonReport | null;
}

const BUILTIN_TOOLS: ToolDescriptor[] = [
  {
    name: 'fs_list_files',
    displayName: 'List Workspace Files',
    description: 'Lists all real files currently on disk inside the Rewind workspace directory.',
    tier: 'reversible',
    effectClass: 'reversible',
    source: 'builtin',
    mcpServer: 'rewind-local-fs',
    hooks: ['execute()', 'validate()'],
    capabilities: { snapshot: false, undo: false, replay: true, validator: true, idempotent: true },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'fs_read_file',
    displayName: 'Read Workspace File',
    description: 'Reads the exact UTF-8 contents of a real file from the workspace directory.',
    tier: 'reversible',
    effectClass: 'reversible',
    source: 'builtin',
    mcpServer: 'rewind-local-fs',
    hooks: ['execute()', 'validate()'],
    capabilities: { snapshot: false, undo: false, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path inside workspace (e.g. src/pricing.ts)' },
      },
      required: ['path'],
    },
  },
  {
    name: 'fs_write_file',
    displayName: 'Write Workspace File',
    description: 'Snapshots pre-existing file bytes on disk, validates syntax & secrets, writes new content, and restores/deletes cleanly on LIFO undo().',
    tier: 'reversible',
    effectClass: 'reversible',
    source: 'builtin',
    mcpServer: 'rewind-local-fs',
    hooks: ['snapshot()', 'validate()', 'execute()', 'undo()', 'replay()'],
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path to create or overwrite' },
        content: { type: 'string', description: 'Complete UTF-8 file content to write to disk' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key to prevent duplicate execution on retry' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'fs_patch_file',
    displayName: 'Patch Workspace File',
    description: 'Snapshots file on disk, replaces an exact target snippet, validates policy rules, and restores exact prior bytes on undo().',
    tier: 'reversible',
    effectClass: 'reversible',
    source: 'builtin',
    mcpServer: 'rewind-local-fs',
    hooks: ['snapshot()', 'validate()', 'execute()', 'undo()', 'replay()'],
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path to patch' },
        find: { type: 'string', description: 'Exact existing string to replace' },
        replace: { type: 'string', description: 'Replacement string' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key' },
      },
      required: ['path', 'find', 'replace'],
    },
  },
  {
    name: 'fs_delete_file',
    displayName: 'Delete Workspace File',
    description: 'Snapshots full file bytes before deleting from disk, and restores the deleted file on undo().',
    tier: 'reversible',
    effectClass: 'reversible',
    source: 'builtin',
    mcpServer: 'rewind-local-fs',
    hooks: ['snapshot()', 'validate()', 'execute()', 'undo()'],
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path to delete' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key' },
      },
      required: ['path'],
    },
  },
  {
    name: 'http_webhook_post',
    displayName: 'Post Outbound Webhook',
    description: 'Irreversible external call held at the Commit Point until all prior step validators pass (and human approval if enabled); drops safely on rewind.',
    tier: 'deferred',
    effectClass: 'irreversible',
    source: 'builtin',
    mcpServer: 'rewind-commit-barrier',
    hooks: ['validate()', 'enqueue()', 'commit_point_gate()', 'drop()', 'flush(fetch)'],
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public HTTPS webhook endpoint URL' },
        payload: { type: 'object', description: 'JSON payload object to POST when flushed' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key sent via Idempotency-Key header' },
      },
      required: ['url', 'payload'],
    },
  },
  {
    name: 'ghost_apply_file',
    displayName: 'Ghost Apply File (Shadow Sandbox)',
    description: 'Clones workspace into an isolated OS temp directory, runs real esbuild/JSON syntax checks, secret scan, and protected-path assertions before live promotion.',
    tier: 'ghost',
    effectClass: 'reversible',
    source: 'builtin',
    mcpServer: 'rewind-ghost-sandbox',
    hooks: ['executeGhost(clone)', 'verifyGhost(esbuild+policy)', 'promoteLive()', 'undo()'],
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path to rehearse in Ghost Sandbox' },
        content: { type: 'string', description: 'Full candidate UTF-8 file content' },
        idempotencyKey: { type: 'string', description: 'Optional idempotency key' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'external_charge_payment',
    displayName: 'Charge Payment API',
    description: 'Executes an idempotent payment charge against the persistent Payment API. Enforces payment ceiling validation and issues a real compensating refund on rollback.',
    tier: 'reversible',
    effectClass: 'compensable',
    source: 'builtin',
    mcpServer: 'payments-api',
    hooks: ['validate()', 'idempotency()', 'execute(POST /payments)', 'undo(POST /refund)'],
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        vendor: { type: 'string', description: 'Beneficiary or vendor name (e.g. Acme Cloud)' },
        amountCents: { type: 'integer', description: 'Positive amount in cents (e.g. 25000 for $250.00)' },
        currency: { type: 'string', description: '3-letter currency code (default USD)' },
        memo: { type: 'string', description: 'Payment invoice or purpose description' },
        idempotencyKey: { type: 'string', description: 'Unique key preventing duplicate charges on retry' },
      },
      required: ['vendor', 'amountCents'],
    },
  },
  {
    name: 'external_provision_resource',
    displayName: 'Provision Cloud API Resource',
    description: 'Creates an idempotent persistent API resource (worker, webhook sink, replica). On Rewind rollback, executes a compensating DELETE.',
    tier: 'reversible',
    effectClass: 'compensable',
    source: 'builtin',
    mcpServer: 'cloud-resources-api',
    hooks: ['validate()', 'idempotency()', 'execute(POST /resources)', 'undo(DELETE /resources/:id)'],
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        resourceType: { type: 'string', description: 'Type of resource (e.g. billing_worker, webhook_sink, api_key_slot)' },
        name: { type: 'string', description: 'Unique resource identifier name' },
        region: { type: 'string', description: 'Deployment region (default us-east-1)' },
        idempotencyKey: { type: 'string', description: 'Unique key preventing duplicate provisioning on retry' },
      },
      required: ['resourceType', 'name'],
    },
  },
];

const META_TOOLS: ToolDescriptor[] = [
  {
    name: 'rewind_to_checkpoint',
    displayName: 'Rewind to Checkpoint',
    description: 'Rewind meta-tool: rolls back live mutations in LIFO order to a target checkpoint ID with policy depth/retry checks and compensation failure escalation.',
    tier: 'meta',
    effectClass: 'meta',
    source: 'meta',
    mcpServer: 'rewind-gateway',
    hooks: ['policy_check()', 'lifo_undo()', 'barrier_drop()', 'context_restore()'],
    capabilities: { snapshot: false, undo: false, replay: false, validator: true, idempotent: false },
    inputSchema: {
      type: 'object',
      properties: {
        checkpointId: { type: 'string', description: 'Target checkpoint ID (e.g. chk_000 or chk_002)' },
        reason: { type: 'string', description: 'Why the rollback is being triggered' },
      },
      required: ['checkpointId'],
    },
  },
  {
    name: 'rewind_commit_barrier',
    displayName: 'Flush Commit Barrier',
    description: 'Rewind meta-tool: verifies all prior step validators passed (Commit Point), checks human approval policy, and executes deferred actions live.',
    tier: 'meta',
    effectClass: 'meta',
    source: 'meta',
    mcpServer: 'rewind-gateway',
    hooks: ['commit_point_verify()', 'human_approval_gate()', 'barrier_flush()'],
    capabilities: { snapshot: false, undo: false, replay: false, validator: true, idempotent: true },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rewind_status',
    displayName: 'Get Rewind Status',
    description: 'Returns the current checkpoint head, active branch, lease status, pending approvals, metrics, and workspace files.',
    tier: 'meta',
    effectClass: 'meta',
    source: 'meta',
    mcpServer: 'rewind-gateway',
    hooks: ['inspect()'],
    capabilities: { snapshot: false, undo: false, replay: false, validator: false, idempotent: true },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rewind_fork_branch',
    displayName: 'Fork Speculative Branch',
    description: 'Rewind meta-tool: forks an isolated Copy-on-Write speculative branch from a base checkpoint without cloning the workspace.',
    tier: 'meta',
    effectClass: 'meta',
    source: 'meta',
    mcpServer: 'rewind-gateway',
    hooks: ['cow_fork()'],
    capabilities: { snapshot: false, undo: false, replay: false, validator: false, idempotent: false },
    inputSchema: {
      type: 'object',
      properties: {
        parentBranchId: { type: 'string', description: 'Parent branch ID (defaults to branch_1)' },
        baseCheckpointId: { type: 'string', description: 'Base checkpoint ID to fork from (defaults to active head)' },
        agentId: { type: 'string', description: 'Optional agent identifier owning this branch' },
      },
    },
  },
  {
    name: 'rewind_merge_branches',
    displayName: 'Merge Speculative Branches',
    description: 'Rewind meta-tool: runs the Semantic AST 3-way merge gate (with optional AI micro-reconciliation) across speculative branches and records a reversible Merge Checkpoint.',
    tier: 'meta',
    effectClass: 'meta',
    source: 'meta',
    mcpServer: 'rewind-gateway',
    hooks: ['semantic_ast_merge()', 'ai_reconcile()', 'atomic_apply()', 'undo()'],
    capabilities: { snapshot: true, undo: true, replay: false, validator: true, idempotent: false },
    inputSchema: {
      type: 'object',
      properties: {
        sourceBranchIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of active speculative branch IDs to merge',
        },
        targetBranchId: { type: 'string', description: 'Target branch ID (defaults to branch_1)' },
        autoReconcile: { type: 'boolean', description: 'If true, invoke AI Semantic Micro-Reconciler on conflicts' },
      },
      required: ['sourceBranchIds'],
    },
  },
  {
    name: 'rewind_discard_branch',
    displayName: 'Discard Speculative Branch',
    description: 'Rewind meta-tool: discards a speculative CoW branch and cleans up its isolated overlay without modifying the live workspace.',
    tier: 'meta',
    effectClass: 'meta',
    source: 'meta',
    mcpServer: 'rewind-gateway',
    hooks: ['cow_discard()'],
    capabilities: { snapshot: false, undo: false, replay: false, validator: false, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        branchId: { type: 'string', description: 'Speculative branch ID to discard' },
      },
      required: ['branchId'],
    },
  },
];

export function estimateGeminiCostUsd(promptTokens: number, outputTokens: number): number {
  // Transparent standard Flash-class token pricing estimate ($0.10 / 1M input, $0.40 / 1M output)
  const cost = (promptTokens / 1_000_000) * 0.1 + (outputTokens / 1_000_000) * 0.4;
  return Number(cost.toFixed(6));
}

export class RewindServerKernel {
  readonly tenantId: string;
  workspaceRoot: string;
  readonly externalServices: ExternalServicesStore;
  readonly stateFilePath: string;
  readonly eventLogFilePath: string;
  private readonly runtimeConfigMeta: {
    configSource: RuntimeConfigSummary['configSource'];
    authMode: RuntimeConfigSummary['authMode'];
    listTenants: () => string[];
  };

  private upstreamSecrets = new Map<string, string>();
  private listeners = new Set<(snapshot: KernelSnapshot) => void>();

  private taskPrompt = '';
  private status: KernelSnapshot['status'] = 'idle';
  private canResume = false;
  private resumedFromCheckpointId: string | null = null;
  private activeCheckpointId = 'chk_000';
  private activeBranchId = 'branch_1';
  private leases = new Map<string, TaskLease>();
  private branches: Record<string, BranchState> = {};
  private branchCounter = 1;
  private checkpointCounter = 0;
  private queueCounter = 0;
  private frameCounter = 0;
  private eventCounter = 0;
  private rewindCount = 0;
  private retryCount = 0;
  private timeLostToFailuresMs = 0;
  private compensationAttempts = 0;
  private compensationSuccesses = 0;
  private compensationFailures = 0;
  private idempotentReplays = 0;
  private validatorFailures = 0;
  private manualEscalations = 0;
  private totalTokensAccumulated = 0;

  private pendingGhostCheckpointId: string | null = null;
  private pendingApproval: PendingApprovalRecord | null = null;
  private manualIntervention: ManualInterventionRecord | null = null;
  private policy: RuntimePolicy;
  private messages: AgentMessage[] = [];
  private checkpoints: Checkpoint[] = [];
  private commitBarrier: DeferredQueueItem[] = [];
  private idempotencyIndex = new Map<string, IdempotencyRecord>();
  private webhookDeliveries: WebhookDeliveryRecord[] = [];
  private upstreams: UpstreamMcpServer[] = [];
  private mcpFrames: McpInterceptFrame[] = [];
  private eventLog: KernelEvent[] = [];
  private lastRunMetrics: RunTelemetry | null = null;
  private benchmark: BenchmarkComparisonReport | null = null;
  private olostepLiveCalls = 0;
  private olostepCacheHits = 0;
  private promptInjectionsBlocked = 0;
  private readonly olostepConfig: {
    apiKey: string | null;
    mcpUrl: string;
    apiBaseUrl: string;
  };
  private readonly olostepSnapshots: OlostepSnapshotStore;
  private readonly upstreamFetch: typeof fetch;

  // Deterministic real server fault-injection gate for live demos & benchmarks
  private armedFaultAtToolCall: number | null = null;
  private armedFaultReason = '';
  private toolCallsSinceFaultArm = 0;

  constructor(options?: {
    tenantId?: string;
    workspaceRoot?: string;
    stateFilePath?: string;
    eventLogFilePath?: string;
    externalServicesPath?: string;
    initialPolicy?: Partial<RuntimePolicy>;
    runtimeConfig?: Pick<RewindRuntimeConfig, 'configSource' | 'authMode'>;
    olostepConfig?: {
      apiKey: string | null;
      mcpUrl: string;
      apiBaseUrl: string;
    };
    upstreamFetch?: typeof fetch;
    listTenants?: () => string[];
  }) {
    this.tenantId = sanitizeTenantId(options?.tenantId ?? 'default');
    this.policy = { ...DEFAULT_RUNTIME_POLICY, ...(options?.initialPolicy ?? {}) };
    this.upstreamFetch = options?.upstreamFetch ?? fetch;
    this.olostepConfig = {
      apiKey: options?.olostepConfig?.apiKey ?? (process.env.OLOSTEP_API_KEY?.trim() || null),
      mcpUrl:
        options?.olostepConfig?.mcpUrl?.trim() ||
        process.env.OLOSTEP_MCP_URL?.trim() ||
        DEFAULT_OLOSTEP_MCP_URL,
      apiBaseUrl:
        options?.olostepConfig?.apiBaseUrl?.trim() ||
        process.env.OLOSTEP_API_BASE_URL?.trim() ||
        DEFAULT_OLOSTEP_API_BASE_URL,
    };

    this.workspaceRoot = path.resolve(
      options?.workspaceRoot ?? path.join(process.cwd(), 'rewind-workspace'),
    );
    this.stateFilePath = path.resolve(
      options?.stateFilePath ?? path.join(process.cwd(), 'rewind-data', 'state.json'),
    );
    this.eventLogFilePath = path.resolve(
      options?.eventLogFilePath ??
        path.join(path.dirname(this.stateFilePath), 'events.jsonl'),
    );
    const extPath = path.resolve(
      options?.externalServicesPath ??
        path.join(path.dirname(this.stateFilePath), 'external-services.json'),
    );

    this.runtimeConfigMeta = {
      configSource: options?.runtimeConfig?.configSource ?? 'defaults',
      authMode: options?.runtimeConfig?.authMode ?? 'open_preview',
      listTenants: options?.listTenants ?? (() => [this.tenantId]),
    };

    ensureWorkspaceInitialized(this.workspaceRoot);
    fs.mkdirSync(path.dirname(this.stateFilePath), { recursive: true });
    this.externalServices = new ExternalServicesStore(extPath);
    this.olostepSnapshots = new OlostepSnapshotStore(
      path.join(path.dirname(this.stateFilePath), 'olostep-snapshots'),
    );

    if (!this.loadFromDisk()) {
      this.initRootCheckpoint('');
      this.ensureBuiltinOlostepUpstream();
      this.saveToDisk();
    } else {
      this.ensureBuiltinOlostepUpstream();
      // Real crash recovery detection: if process exited mid-run, restore to last committed checkpoint
      if (this.status === 'running' || this.status === 'rewinding') {
        const lastCommitted = [...this.checkpoints]
          .reverse()
          .find(
            (c) =>
              c.action.status === 'committed' ||
              c.action.status === 'ghost_promoted' ||
              c.action.status === 'flushed' ||
              c.action.status === 'root',
          );
        if (lastCommitted) {
          this.activeCheckpointId = lastCommitted.id;
          this.resumedFromCheckpointId = lastCommitted.id;
        }
        this.status = 'interrupted';
        this.canResume = Boolean(this.taskPrompt && this.checkpoints.length > 1);
        this.pushEvent(
          'info',
          'Crash recovery detected interrupted task',
          `Reloaded durable checkpoint ${this.activeCheckpointId} from disk. Ready to resume without starting over.`,
          this.activeCheckpointId,
        );
        this.saveToDisk();
      } else if (this.status === 'interrupted') {
        this.canResume = Boolean(this.taskPrompt && this.checkpoints.length > 1);
      }
    }
  }

  // =========================================================================
  // STEP-LEVEL TASK LEASES / LOCKS (GLOBAL + CONCURRENT BRANCH-SCOPED)
  // =========================================================================

  private get tenantDataDir(): string {
    return path.dirname(this.stateFilePath);
  }

  private getPrimaryLease(): TaskLease | null {
    this.pruneExpiredLeases();
    for (const lease of this.leases.values()) {
      if (!lease.branchId) return { ...lease };
    }
    const first = this.leases.values().next().value as TaskLease | undefined;
    return first ? { ...first } : null;
  }

  private pruneExpiredLeases(): void {
    const now = Date.now();
    for (const [id, lease] of this.leases.entries()) {
      if (now >= lease.expiresAt) {
        this.leases.delete(id);
        this.pushEvent(
          'lease',
          'Task lease expired',
          `Lease ${lease.leaseId} (${lease.owner}${lease.branchId ? `, branch=${lease.branchId}` : ''}) expired after TTL.`,
          this.activeCheckpointId,
        );
      }
    }
  }

  acquireLease(owner: string, ttlMs?: number, branchId?: string): TaskLease {
    this.pruneExpiredLeases();
    const cleanOwner = String(owner || 'anonymous-runner').trim().slice(0, 80);
    const scopedBranchId = typeof branchId === 'string' && branchId.trim() ? branchId.trim() : undefined;

    for (const existing of this.leases.values()) {
      // A global lease blocks all other leases; acquiring a global lease requires no active leases at all.
      if (!existing.branchId || !scopedBranchId) {
        throw new Error(
          `ERR_LEASE_HELD: Task is locked by "${existing.owner}" (lease ${existing.leaseId}${existing.branchId ? `, branch=${existing.branchId}` : ''}) until ${new Date(existing.expiresAt).toISOString()}.`,
        );
      }
      // Two leases on the same branch collide; distinct branchIds may run concurrently.
      if (existing.branchId === scopedBranchId) {
        throw new Error(
          `ERR_LEASE_HELD: Branch "${scopedBranchId}" is locked by "${existing.owner}" (lease ${existing.leaseId}) until ${new Date(existing.expiresAt).toISOString()}.`,
        );
      }
    }

    const now = Date.now();
    const effectiveTtl =
      typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs >= 1000 && ttlMs <= 300_000
        ? Math.round(ttlMs)
        : this.policy.leaseTtlMs;
    const lease: TaskLease = {
      leaseId: `lease_${crypto.randomBytes(4).toString('hex')}`,
      owner: cleanOwner,
      acquiredAt: now,
      expiresAt: now + effectiveTtl,
      ...(scopedBranchId ? { branchId: scopedBranchId } : {}),
    };
    this.leases.set(lease.leaseId, lease);
    this.pushEvent(
      'lease',
      `Task lease acquired by ${cleanOwner}`,
      `${lease.leaseId}${scopedBranchId ? ` [branch=${scopedBranchId}]` : ''} valid for ${Math.round(effectiveTtl / 1000)}s.`,
      this.activeCheckpointId,
    );
    this.emit();
    return { ...lease };
  }

  renewLease(leaseId: string, ttlMs?: number): TaskLease {
    this.pruneExpiredLeases();
    const lease = this.leases.get(leaseId);
    if (!lease) {
      throw new Error(`ERR_LEASE_NOT_FOUND: Lease "${leaseId}" is not active.`);
    }
    const effectiveTtl =
      typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs >= 1000 && ttlMs <= 300_000
        ? Math.round(ttlMs)
        : this.policy.leaseTtlMs;
    lease.expiresAt = Date.now() + effectiveTtl;
    return { ...lease };
  }

  releaseLease(leaseId?: string): void {
    this.pruneExpiredLeases();
    if (this.leases.size === 0) return;

    if (!leaseId) {
      for (const released of this.leases.values()) {
        this.pushEvent(
          'lease',
          `Task lease released by ${released.owner}`,
          `Released ${released.leaseId}${released.branchId ? ` [branch=${released.branchId}]` : ''}.`,
          this.activeCheckpointId,
        );
      }
      this.leases.clear();
      this.emit();
      return;
    }

    const target = this.leases.get(leaseId);
    if (!target) {
      const existing = this.leases.values().next().value as TaskLease;
      throw new Error(
        `ERR_LEASE_MISMATCH: Cannot release lease "${existing.leaseId}" with "${leaseId}".`,
      );
    }
    this.leases.delete(leaseId);
    this.pushEvent(
      'lease',
      `Task lease released by ${target.owner}`,
      `Released ${target.leaseId}${target.branchId ? ` [branch=${target.branchId}]` : ''}.`,
      this.activeCheckpointId,
    );
    this.emit();
  }

  private assertLeasePermitted(leaseId?: string, branchId?: string): void {
    this.pruneExpiredLeases();
    if (this.leases.size === 0) return;

    // 1. If a global tenant-wide lease is held, every mutating call must present it.
    let globalLease: TaskLease | undefined;
    for (const lease of this.leases.values()) {
      if (!lease.branchId) {
        globalLease = lease;
        break;
      }
    }
    if (globalLease) {
      if (leaseId && leaseId === globalLease.leaseId) {
        globalLease.expiresAt = Date.now() + this.policy.leaseTtlMs;
        return;
      }
      throw new Error(
        `ERR_LEASE_HELD: Concurrent write blocked — task is currently leased by "${globalLease.owner}" (${globalLease.leaseId}).`,
      );
    }

    // 2. Branch-scoped leases only guard their matching branch (defaulting unscoped calls to 'branch_1' / activeBranchId).
    const effectiveBranchId = branchId?.trim() || 'branch_1';
    let matchingBranchLease: TaskLease | undefined;
    for (const lease of this.leases.values()) {
      if (
        lease.branchId === effectiveBranchId ||
        (!branchId && lease.branchId === this.activeBranchId)
      ) {
        matchingBranchLease = lease;
        break;
      }
    }
    if (!matchingBranchLease) {
      return;
    }
    if (leaseId && leaseId === matchingBranchLease.leaseId) {
      matchingBranchLease.expiresAt = Date.now() + this.policy.leaseTtlMs;
      return;
    }
    throw new Error(
      `ERR_LEASE_HELD: Concurrent write blocked — branch "${matchingBranchLease.branchId}" is currently leased by "${matchingBranchLease.owner}" (${matchingBranchLease.leaseId}).`,
    );
  }

  // =========================================================================
  // FAULT INJECTION & TELEMETRY
  // =========================================================================

  armStepFault(atToolCallNumber: number, reason?: string): void {
    this.armedFaultAtToolCall = Math.max(1, Math.round(atToolCallNumber));
    this.armedFaultReason =
      reason ??
      `ERR_UPSTREAM_COMPLIANCE_LOCK (Step ${this.armedFaultAtToolCall}): Settlement ledger lock rejected batch commit — upstream state requires compensating rewind before retry.`;
    this.toolCallsSinceFaultArm = 0;
  }

  clearStepFault(): void {
    this.armedFaultAtToolCall = null;
    this.armedFaultReason = '';
    this.toolCallsSinceFaultArm = 0;
  }

  setLastRunMetrics(metrics: RunTelemetry | null): void {
    if (metrics) {
      const estCost = estimateGeminiCostUsd(metrics.promptTokens, metrics.outputTokens);
      this.lastRunMetrics = { ...metrics, estimatedCostUsd: estCost };
      this.totalTokensAccumulated += metrics.totalTokens;
    } else {
      this.lastRunMetrics = null;
    }
    this.emit();
  }

  setBenchmarkReport(report: BenchmarkComparisonReport | null): void {
    this.benchmark = report;
    this.emit();
  }

  private captureStateSnapshot(): CheckpointStateSnapshot {
    const files: Record<string, string> = {};
    for (const f of listWorkspaceFiles(this.workspaceRoot)) {
      files[f.path] = f.content;
    }
    return {
      files,
      payments: this.externalServices.listPayments(),
      resources: this.externalServices.listResources(),
    };
  }

  subscribe(listener: (snapshot: KernelSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    this.saveToDisk();
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // Ignore broken SSE listener
      }
    }
  }

  private appendEventJsonl(evt: KernelEvent): void {
    try {
      fs.mkdirSync(path.dirname(this.eventLogFilePath), { recursive: true });
      fs.appendFileSync(
        this.eventLogFilePath,
        `${JSON.stringify({ tenantId: this.tenantId, ...evt })}\n`,
        'utf8',
      );
    } catch {
      // Ignore transient log append failure
    }
  }

  readEventLogJsonl(): string {
    if (!fs.existsSync(this.eventLogFilePath)) {
      return this.eventLog
        .map((e) => JSON.stringify({ tenantId: this.tenantId, ...e }))
        .join('\n');
    }
    return fs.readFileSync(this.eventLogFilePath, 'utf8');
  }

  private loadFromDisk(): boolean {
    if (!fs.existsSync(this.stateFilePath)) return false;
    try {
      const raw = fs.readFileSync(this.stateFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (!Array.isArray(parsed.checkpoints) || parsed.checkpoints.length === 0) {
        return false;
      }
      this.taskPrompt = parsed.taskPrompt ?? '';
      this.status = parsed.status ?? 'idle';
      this.activeCheckpointId = parsed.activeCheckpointId ?? 'chk_000';
      this.activeBranchId = parsed.activeBranchId ?? 'branch_1';
      this.branchCounter = parsed.branchCounter ?? 1;
      this.checkpointCounter = parsed.checkpointCounter ?? 0;
      this.queueCounter = parsed.queueCounter ?? 0;
      this.frameCounter = parsed.frameCounter ?? 0;
      this.eventCounter = parsed.eventCounter ?? 0;
      this.rewindCount = parsed.rewindCount ?? 0;
      this.retryCount = parsed.retryCount ?? 0;
      this.timeLostToFailuresMs = parsed.timeLostToFailuresMs ?? 0;
      this.compensationAttempts = parsed.compensationAttempts ?? 0;
      this.compensationSuccesses = parsed.compensationSuccesses ?? 0;
      this.compensationFailures = parsed.compensationFailures ?? 0;
      this.idempotentReplays = parsed.idempotentReplays ?? 0;
      this.olostepLiveCalls = parsed.olostepLiveCalls ?? 0;
      this.olostepCacheHits = parsed.olostepCacheHits ?? 0;
      this.promptInjectionsBlocked = parsed.promptInjectionsBlocked ?? 0;
      this.validatorFailures = parsed.validatorFailures ?? 0;
      this.manualEscalations = parsed.manualEscalations ?? 0;
      this.totalTokensAccumulated = parsed.totalTokensAccumulated ?? 0;
      this.pendingGhostCheckpointId = parsed.pendingGhostCheckpointId ?? null;
      this.pendingApproval = parsed.pendingApproval ?? null;
      this.manualIntervention = parsed.manualIntervention ?? null;
      this.resumedFromCheckpointId = parsed.resumedFromCheckpointId ?? null;
      this.policy = { ...this.policy, ...(parsed.policy ?? {}) };
      this.messages = parsed.messages ?? [];
      this.checkpoints = parsed.checkpoints;
      this.commitBarrier = parsed.commitBarrier ?? [];
      this.idempotencyIndex = new Map(Object.entries(parsed.idempotencyIndex ?? {}));
      this.webhookDeliveries = parsed.webhookDeliveries ?? [];
      this.upstreams = parsed.upstreams ?? [];
      this.mcpFrames = parsed.mcpFrames ?? [];
      this.eventLog = parsed.eventLog ?? [];
      this.lastRunMetrics = parsed.lastRunMetrics ?? null;
      this.benchmark = parsed.benchmark ?? null;

      // Restore persisted CoW branch table or backfill default main branch for legacy state.json
      const loadedBranches: Record<string, BranchState> = {};
      if (parsed.branches && typeof parsed.branches === 'object') {
        for (const [bId, b] of Object.entries(parsed.branches)) {
          if (b && typeof b === 'object') {
            loadedBranches[bId] = {
              ...b,
              tombstones: Array.isArray(b.tombstones) ? [...b.tombstones] : [],
            };
          }
        }
      }
      if (!loadedBranches.branch_1) {
        const now = Date.now();
        loadedBranches.branch_1 = {
          branchId: 'branch_1',
          parentBranchId: 'branch_1',
          baseCheckpointId: this.checkpoints[0]?.id ?? 'chk_000',
          headCheckpointId: this.activeCheckpointId,
          status: 'active',
          createdAt: this.checkpoints[0]?.timestamp ?? now,
          updatedAt: now,
          tombstones: [],
        };
      }
      this.branches = loadedBranches;
      return true;
    } catch {
      return false;
    }
  }

  private saveToDisk(): void {
    const idempotencyObj: Record<string, IdempotencyRecord> = {};
    for (const [k, v] of this.idempotencyIndex.entries()) {
      idempotencyObj[k] = v;
    }
    const payload: PersistedState = {
      tenantId: this.tenantId,
      taskPrompt: this.taskPrompt,
      status: this.status,
      activeCheckpointId: this.activeCheckpointId,
      activeBranchId: this.activeBranchId,
      branchCounter: this.branchCounter,
      checkpointCounter: this.checkpointCounter,
      queueCounter: this.queueCounter,
      frameCounter: this.frameCounter,
      eventCounter: this.eventCounter,
      rewindCount: this.rewindCount,
      retryCount: this.retryCount,
      timeLostToFailuresMs: this.timeLostToFailuresMs,
      compensationAttempts: this.compensationAttempts,
      compensationSuccesses: this.compensationSuccesses,
      compensationFailures: this.compensationFailures,
      idempotentReplays: this.idempotentReplays,
      olostepLiveCalls: this.olostepLiveCalls,
      olostepCacheHits: this.olostepCacheHits,
      promptInjectionsBlocked: this.promptInjectionsBlocked,
      validatorFailures: this.validatorFailures,
      manualEscalations: this.manualEscalations,
      totalTokensAccumulated: this.totalTokensAccumulated,
      pendingGhostCheckpointId: this.pendingGhostCheckpointId,
      pendingApproval: this.pendingApproval,
      manualIntervention: this.manualIntervention,
      resumedFromCheckpointId: this.resumedFromCheckpointId,
      policy: this.policy,
      branches: this.branches,
      messages: this.messages,
      checkpoints: this.checkpoints,
      commitBarrier: this.commitBarrier,
      idempotencyIndex: idempotencyObj,
      webhookDeliveries: this.webhookDeliveries,
      upstreams: this.upstreams,
      mcpFrames: this.mcpFrames.slice(-200),
      eventLog: this.eventLog.slice(-300),
      lastRunMetrics: this.lastRunMetrics,
      benchmark: this.benchmark,
    };
    const tmpPath = `${this.stateFilePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.stateFilePath);
  }

  listAllTools(): ToolDescriptor[] {
    const upstreamTools: ToolDescriptor[] = [];
    for (const srv of this.upstreams) {
      for (const tool of srv.tools) {
        const effectClass: EffectClass =
          tool.tier === 'deferred'
            ? 'irreversible'
            : tool.tier === 'ghost'
              ? 'reversible'
              : 'compensable';
        upstreamTools.push({
          name: tool.namespacedName,
          displayName: `${srv.name}: ${tool.name}`,
          description: tool.description,
          tier: tool.tier,
          effectClass,
          source: 'upstream',
          upstreamId: srv.id,
          mcpServer: srv.name,
          inputSchema: tool.inputSchema,
          capabilities: {
            snapshot: true,
            undo: tool.tier === 'deferred',
            replay: true,
            validator: true,
            idempotent: true,
          },
          hooks:
            tool.tier === 'deferred'
              ? ['enqueue()', 'commit_point_gate()', 'drop()', 'proxy_flush()']
              : tool.tier === 'ghost'
                ? ['verifyGhost(policy)', 'promote_proxy()']
                : ['proxy_execute()'],
        });
      }
    }
    return [...BUILTIN_TOOLS, ...upstreamTools, ...META_TOOLS];
  }

  updatePolicy(patch: Partial<RuntimePolicy>): KernelSnapshot {
    this.policy = {
      autoPromoteGhost:
        typeof patch.autoPromoteGhost === 'boolean'
          ? patch.autoPromoteGhost
          : this.policy.autoPromoteGhost,
      maxFileSizeKb:
        typeof patch.maxFileSizeKb === 'number' &&
        Number.isFinite(patch.maxFileSizeKb) &&
        patch.maxFileSizeKb >= 4 &&
        patch.maxFileSizeKb <= 512
          ? Math.round(patch.maxFileSizeKb)
          : this.policy.maxFileSizeKb,
      protectedPatterns: Array.isArray(patch.protectedPatterns)
        ? patch.protectedPatterns.map((p) => String(p).trim()).filter(Boolean)
        : this.policy.protectedPatterns,
      maxRetries:
        typeof patch.maxRetries === 'number' &&
        Number.isFinite(patch.maxRetries) &&
        patch.maxRetries >= 1 &&
        patch.maxRetries <= 20
          ? Math.round(patch.maxRetries)
          : this.policy.maxRetries,
      maxRewindDepth:
        typeof patch.maxRewindDepth === 'number' &&
        Number.isFinite(patch.maxRewindDepth) &&
        patch.maxRewindDepth >= 1 &&
        patch.maxRewindDepth <= 50
          ? Math.round(patch.maxRewindDepth)
          : this.policy.maxRewindDepth,
      onCompensationFailure:
        patch.onCompensationFailure === 'halt' || patch.onCompensationFailure === 'escalate_human'
          ? patch.onCompensationFailure
          : this.policy.onCompensationFailure,
      requireHumanApprovalForIrreversible:
        typeof patch.requireApprovalForWebhooks === 'boolean'
          ? patch.requireApprovalForWebhooks
          : typeof patch.requireHumanApprovalForIrreversible === 'boolean'
            ? patch.requireHumanApprovalForIrreversible
            : this.policy.requireHumanApprovalForIrreversible,
      requireApprovalForWebhooks:
        typeof patch.requireApprovalForWebhooks === 'boolean'
          ? patch.requireApprovalForWebhooks
          : typeof patch.requireHumanApprovalForIrreversible === 'boolean'
            ? patch.requireHumanApprovalForIrreversible
            : (this.policy.requireApprovalForWebhooks ?? this.policy.requireHumanApprovalForIrreversible),
      maxPaymentCents:
        typeof patch.maxPaymentCents === 'number' &&
        Number.isFinite(patch.maxPaymentCents) &&
        patch.maxPaymentCents >= 100 &&
        patch.maxPaymentCents <= 100_000_000
          ? Math.round(patch.maxPaymentCents)
          : this.policy.maxPaymentCents,
      leaseTtlMs:
        typeof patch.leaseTtlMs === 'number' &&
        Number.isFinite(patch.leaseTtlMs) &&
        patch.leaseTtlMs >= 5_000 &&
        patch.leaseTtlMs <= 300_000
          ? Math.round(patch.leaseTtlMs)
          : this.policy.leaseTtlMs,
      blockPromptInjection:
        typeof patch.blockPromptInjection === 'boolean'
          ? patch.blockPromptInjection
          : (this.policy.blockPromptInjection ?? true),
      strictSecretScan:
        typeof patch.strictSecretScan === 'boolean'
          ? patch.strictSecretScan
          : (this.policy.strictSecretScan ?? true),
    };
    this.pushEvent(
      'info',
      'Runtime rewind policy updated',
      `maxRetries=${this.policy.maxRetries}, maxRewindDepth=${this.policy.maxRewindDepth}, humanApproval=${this.policy.requireHumanApprovalForIrreversible}, promptInjectionGuard=${this.policy.blockPromptInjection !== false}, strictSecretScan=${this.policy.strictSecretScan !== false}, onCompFail=${this.policy.onCompensationFailure}.`,
    );
    this.emit();
    return this.getSnapshot();
  }

  reset(options?: {
    resetFiles?: boolean;
    taskPrompt?: string;
    preserveBenchmark?: boolean;
  }): KernelSnapshot {
    if (options?.resetFiles !== false) {
      resetWorkspaceToStarter(this.workspaceRoot);
      this.externalServices.reset();
    }
    this.taskPrompt = options?.taskPrompt ?? '';
    this.status = 'idle';
    this.canResume = false;
    this.resumedFromCheckpointId = null;
    this.leases.clear();
    this.branches = {};
    this.branchCounter = 1;
    this.activeBranchId = 'branch_1';
    this.checkpointCounter = 0;
    this.queueCounter = 0;
    this.frameCounter = 0;
    this.eventCounter = 0;
    this.rewindCount = 0;
    this.retryCount = 0;
    this.timeLostToFailuresMs = 0;
    this.compensationAttempts = 0;
    this.compensationSuccesses = 0;
    this.compensationFailures = 0;
    this.idempotentReplays = 0;
    this.olostepLiveCalls = 0;
    this.olostepCacheHits = 0;
    this.promptInjectionsBlocked = 0;
    this.validatorFailures = 0;
    this.manualEscalations = 0;
    this.totalTokensAccumulated = 0;
    this.pendingGhostCheckpointId = null;
    this.pendingApproval = null;
    this.manualIntervention = null;
    this.messages = [];
    this.checkpoints = [];
    this.commitBarrier = [];
    this.idempotencyIndex.clear();
    this.webhookDeliveries = [];
    this.mcpFrames = [];
    this.eventLog = [];
    this.lastRunMetrics = null;
    if (!options?.preserveBenchmark) {
      this.benchmark = null;
    }
    this.clearStepFault();
    this.olostepSnapshots.clear();
    try {
      if (fs.existsSync(this.eventLogFilePath)) {
        fs.unlinkSync(this.eventLogFilePath);
      }
      const branchesDir = path.join(this.tenantDataDir, 'branches');
      if (fs.existsSync(branchesDir)) {
        fs.rmSync(branchesDir, { recursive: true, force: true });
      }
    } catch {
      // ignore
    }
    this.initRootCheckpoint(this.taskPrompt);
    this.ensureBuiltinOlostepUpstream();
    this.emit();
    return this.getSnapshot();
  }

  setWorkspaceRoot(targetDir: string): KernelSnapshot {
    const raw = String(targetDir ?? '').trim();
    if (!raw) {
      throw new Error('ERR_INVALID_WORKSPACE_TARGET: Target directory path is required.');
    }
    const resolved = path.resolve(raw);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`ERR_INVALID_WORKSPACE_TARGET: Directory does not exist: ${resolved}`);
    }
    this.workspaceRoot = resolved;
    this.reset({ resetFiles: false, preserveBenchmark: true });
    this.pushEvent('info', 'Workspace target switched', resolved, 'chk_000');
    this.emit();
    return this.getSnapshot();
  }

  startTask(taskPrompt: string): KernelSnapshot {
    if (this.manualIntervention && !this.manualIntervention.resolved) {
      throw new Error(
        `ERR_MANUAL_INTERVENTION_REQUIRED: Resolve pending compensation escalation (${this.manualIntervention.id}) before starting a new run.`,
      );
    }
    this.taskPrompt = taskPrompt;
    this.status = 'running';
    this.canResume = false;
    this.messages.push({
      role: 'user',
      content: taskPrompt,
      timestamp: Date.now(),
    });
    if (this.checkpoints[0] && this.checkpoints.length === 1) {
      this.checkpoints[0].action.input = { prompt: taskPrompt };
      this.checkpoints[0].agentContext.messages = this.cloneMessages(this.messages);
    }
    this.pushEvent('info', 'Task started', taskPrompt, this.activeCheckpointId);
    this.emit();
    return this.getSnapshot();
  }

  /** Resumes an interrupted task directly from its last durable committed checkpoint. */
  prepareResume(): {
    taskPrompt: string;
    resumeCheckpointId: string;
    committedSummary: string[];
  } {
    if (this.manualIntervention && !this.manualIntervention.resolved) {
      throw new Error(
        `ERR_MANUAL_INTERVENTION_REQUIRED: Cannot resume until manual intervention ${this.manualIntervention.id} is resolved.`,
      );
    }
    const lastCommitted = [...this.checkpoints]
      .reverse()
      .find(
        (c) =>
          c.action.status === 'committed' ||
          c.action.status === 'ghost_promoted' ||
          c.action.status === 'flushed' ||
          c.action.status === 'root',
      );
    const resumeId = lastCommitted?.id ?? 'chk_000';
    this.activeCheckpointId = resumeId;
    this.resumedFromCheckpointId = resumeId;
    this.status = 'running';
    this.canResume = false;
    this.branchCounter += 1;
    this.activeBranchId = `branch_${this.branchCounter}`;

    const lineage = this.getLineage(resumeId)
      .reverse()
      .filter((c) => c.action.status !== 'root');
    const committedSummary = lineage.map(
      (c) => `${c.id}: ${c.action.toolName}(${JSON.stringify(c.action.input).slice(0, 120)})`,
    );

    this.pushEvent(
      'info',
      `Resumed durable task from ${resumeId}`,
      `Preserved ${committedSummary.length} committed step(s) on ${this.activeBranchId} without restarting from scratch.`,
      resumeId,
    );
    this.emit();
    return {
      taskPrompt: this.taskPrompt || 'Continue the interrupted task from the last committed checkpoint.',
      resumeCheckpointId: resumeId,
      committedSummary,
    };
  }

  /** Marks an active or idle multi-step task as interrupted (useful for testing crash-resume). */
  simulateProcessCrash(): KernelSnapshot {
    this.status = 'interrupted';
    this.canResume = Boolean(this.checkpoints.length > 1);
    this.resumedFromCheckpointId = this.activeCheckpointId;
    this.leases.clear();
    this.pushEvent(
      'error',
      'Process interrupted — durable checkpoint preserved',
      `Last committed head ${this.activeCheckpointId} is safely persisted on disk and ready to resume.`,
      this.activeCheckpointId,
    );
    this.emit();
    return this.getSnapshot();
  }

  resolveManualIntervention(resolutionNote: string): KernelSnapshot {
    if (!this.manualIntervention) {
      throw new Error('No active manual intervention to resolve.');
    }
    this.manualIntervention.resolved = true;
    this.manualIntervention.resolvedAt = Date.now();
    this.manualIntervention.resolutionNote =
      String(resolutionNote || 'Operator verified external state manually.').slice(0, 300);
    this.status = 'idle';
    this.pushEvent(
      'escalation',
      `Manual intervention ${this.manualIntervention.id} resolved`,
      this.manualIntervention.resolutionNote,
      this.manualIntervention.targetCheckpointId,
    );
    this.emit();
    return this.getSnapshot();
  }

  appendAssistantMessage(content: string): void {
    if (!content.trim()) return;
    this.messages.push({
      role: 'assistant',
      content: content.trim(),
      timestamp: Date.now(),
    });
    this.emit();
  }

  markCompleted(summary?: string): KernelSnapshot {
    if (summary) {
      this.messages.push({
        role: 'assistant',
        content: summary,
        timestamp: Date.now(),
      });
    }
    this.status = 'completed';
    this.canResume = false;
    this.emit();
    return this.getSnapshot();
  }

  markFailed(reason: string): KernelSnapshot {
    this.status = 'failed';
    this.canResume = this.checkpoints.length > 1;
    this.pushEvent('error', 'Agent run failed', reason, this.activeCheckpointId);
    this.emit();
    return this.getSnapshot();
  }

  private initRootCheckpoint(taskPrompt: string): void {
    const files = listWorkspaceFiles(this.workspaceRoot);
    const root: Checkpoint = {
      id: 'chk_000',
      parentId: null,
      branchId: 'branch_1',
      branchIndex: 1,
      timestamp: Date.now(),
      stepIndex: 0,
      caller: 'workbench_ui',
      agentContext: {
        messages: taskPrompt
          ? [{ role: 'user', content: taskPrompt, timestamp: Date.now() }]
          : [],
        variables: {},
      },
      stateSnapshot: this.captureStateSnapshot(),
      action: {
        toolName: 'workspace_root',
        tier: 'system',
        effectClass: 'system',
        input: { prompt: taskPrompt, workspaceRoot: path.basename(this.workspaceRoot) },
        preStateSnapshot: {
          fileCount: files.length,
          files: files.map((f) => `${f.path} (${f.sizeBytes}B)`),
        },
        output: { status: 'sealed' },
        status: 'root',
      },
    };
    this.checkpoints = [root];
    this.activeCheckpointId = 'chk_000';
    const now = root.timestamp;
    this.branches = {
      branch_1: {
        branchId: 'branch_1',
        parentBranchId: 'branch_1',
        baseCheckpointId: 'chk_000',
        headCheckpointId: 'chk_000',
        status: 'active',
        createdAt: now,
        updatedAt: now,
        tombstones: [],
      },
    };
  }

  private nextCheckpointId(): string {
    this.checkpointCounter += 1;
    return `chk_${String(this.checkpointCounter).padStart(3, '0')}`;
  }

  private cloneMessages(msgs: AgentMessage[]): AgentMessage[] {
    return msgs.map((m) => ({ ...m }));
  }

  private pushEvent(
    kind: KernelEvent['kind'],
    title: string,
    detail: string,
    checkpointId?: string,
  ): void {
    this.eventCounter += 1;
    const evt: KernelEvent = {
      id: `evt_${this.eventCounter}`,
      timestamp: Date.now(),
      kind,
      title,
      detail,
      checkpointId,
    };
    this.eventLog.push(evt);
    this.appendEventJsonl(evt);
  }

  private recordMcpFrame(
    direction: McpInterceptFrame['direction'],
    checkpointId: string,
    method: string,
    tier: McpInterceptFrame['tier'],
    route: string,
    payload: Record<string, unknown>,
  ): void {
    this.frameCounter += 1;
    this.mcpFrames.push({
      id: `mcp_${String(this.frameCounter).padStart(3, '0')}`,
      timestamp: Date.now(),
      direction,
      checkpointId,
      method,
      tier,
      route,
      payload,
    });
  }

  // =========================================================================
  // REAL UPSTREAM HTTP MCP PROXY
  // =========================================================================

  private ensureBuiltinOlostepUpstream(): void {
    const existingIdx = this.upstreams.findIndex(
      (u) => u.id === OLOSTEP_UPSTREAM_ID || u.provider === 'olostep',
    );
    const hasApiKey = Boolean(this.olostepConfig.apiKey);
    const builtin = buildBuiltinOlostepUpstream({
      mcpUrl: this.olostepConfig.mcpUrl,
      hasApiKey,
      connectedAt: existingIdx >= 0 ? this.upstreams[existingIdx].connectedAt : Date.now(),
    });
    if (existingIdx >= 0) {
      this.upstreams[existingIdx] = {
        ...builtin,
        tools:
          this.upstreams[existingIdx].tools.length > 0
            ? this.upstreams[existingIdx].tools
            : builtin.tools,
      };
    } else {
      this.upstreams.push(builtin);
    }
    if (this.olostepConfig.apiKey) {
      this.upstreamSecrets.set(OLOSTEP_UPSTREAM_ID, `Bearer ${this.olostepConfig.apiKey}`);
    } else {
      this.upstreamSecrets.delete(OLOSTEP_UPSTREAM_ID);
    }
  }

  getOlostepStatus(): {
    configured: boolean;
    mcpUrl: string;
    apiBaseUrl: string;
    upstreamId: string;
    tools: string[];
    liveCalls: number;
    cacheHits: number;
    promptInjectionsBlocked: number;
    snapshotCount: number;
  } {
    const srv = this.upstreams.find(
      (u) => u.id === OLOSTEP_UPSTREAM_ID || u.provider === 'olostep',
    );
    return {
      configured: Boolean(this.olostepConfig.apiKey),
      mcpUrl: this.olostepConfig.mcpUrl,
      apiBaseUrl: this.olostepConfig.apiBaseUrl,
      upstreamId: srv?.id ?? OLOSTEP_UPSTREAM_ID,
      tools: srv ? srv.tools.map((t) => t.namespacedName) : [],
      liveCalls: this.olostepLiveCalls,
      cacheHits: this.olostepCacheHits,
      promptInjectionsBlocked: this.promptInjectionsBlocked,
      snapshotCount: this.olostepSnapshots.listArtifacts().length,
    };
  }

  listOlostepArtifacts(): OlostepSnapshotArtifact[] {
    return this.olostepSnapshots.listArtifacts();
  }

  getOlostepArtifact(artifactId: string): OlostepSnapshotArtifact | null {
    return this.olostepSnapshots.getArtifact(artifactId);
  }

  private async callUpstreamJsonRpc(
    url: string,
    authHeader: string | undefined,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await assertSafePublicUrl(url);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (authHeader) {
      headers.Authorization = authHeader;
    }

    const res = await this.upstreamFetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: crypto.randomUUID(),
        method,
        params,
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      const bodyPreview = (await res.text().catch(() => '')).slice(0, 240);
      throw new Error(`Upstream MCP HTTP ${res.status}: ${bodyPreview || res.statusText}`);
    }

    const contentType = res.headers.get('content-type') ?? '';
    const rawText = await res.text();
    let parsed: Record<string, unknown>;

    if (contentType.includes('text/event-stream')) {
      const dataLine = rawText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('data:'))
        .pop();
      if (!dataLine) {
        throw new Error('Upstream MCP returned empty SSE response.');
      }
      parsed = JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
    } else {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    }

    if (parsed.error && typeof parsed.error === 'object') {
      const errObj = parsed.error as { message?: string; code?: number };
      throw new Error(
        `Upstream MCP JSON-RPC error (${errObj.code ?? -1}): ${errObj.message ?? 'Unknown error'}`,
      );
    }
    return (parsed.result ?? {}) as Record<string, unknown>;
  }

  async registerUpstreamServer(params: {
    name: string;
    url: string;
    authHeader?: string;
    defaultTier?: SafetyTier;
  }): Promise<UpstreamMcpServer> {
    const cleanName = params.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!cleanName) {
      throw new Error('Provide a valid upstream server name (letters, numbers, hyphens).');
    }
    const cleanUrl = params.url.trim();
    await assertSafePublicUrl(cleanUrl);

    const auth = params.authHeader?.trim() || undefined;
    await this.callUpstreamJsonRpc(cleanUrl, auth, 'initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'rewind-mcp-gateway', version: '1.0.0' },
    }).catch(() => {});

    const listResult = await this.callUpstreamJsonRpc(cleanUrl, auth, 'tools/list', {});
    const rawTools = Array.isArray(listResult.tools) ? listResult.tools : [];
    const defaultTier: SafetyTier = params.defaultTier ?? 'deferred';

    const tools: UpstreamToolDescriptor[] = rawTools
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && 'name' in t))
      .map((t) => ({
        name: String(t.name),
        namespacedName: `${cleanName}__${String(t.name)}`,
        description: String(t.description ?? `Proxied tool from ${cleanName}`),
        inputSchema:
          t.inputSchema && typeof t.inputSchema === 'object'
            ? (t.inputSchema as Record<string, unknown>)
            : { type: 'object', properties: {} },
        tier: defaultTier,
      }));

    const id = `up_${crypto.randomBytes(4).toString('hex')}`;
    const server: UpstreamMcpServer = {
      id,
      name: cleanName,
      url: cleanUrl,
      hasAuthHeader: Boolean(auth),
      connectedAt: Date.now(),
      tools,
    };

    if (auth) {
      this.upstreamSecrets.set(id, auth);
    }
    this.upstreams.push(server);
    this.pushEvent(
      'mcp',
      `Connected upstream MCP "${cleanName}"`,
      `Discovered ${tools.length} live tool(s) from ${cleanUrl}.`,
    );
    this.emit();
    return server;
  }

  removeUpstreamServer(upstreamId: string): void {
    this.upstreams = this.upstreams.filter((u) => u.id !== upstreamId);
    this.upstreamSecrets.delete(upstreamId);
    this.pushEvent('mcp', 'Disconnected upstream MCP server', `Removed server ${upstreamId}.`);
    this.emit();
  }

  setUpstreamToolTier(upstreamId: string, namespacedToolName: string, tier: SafetyTier): void {
    const srv = this.upstreams.find((u) => u.id === upstreamId);
    if (!srv) throw new Error(`Upstream server ${upstreamId} not found.`);
    const tool = srv.tools.find(
      (t) => t.namespacedName === namespacedToolName || t.name === namespacedToolName,
    );
    if (!tool) throw new Error(`Tool ${namespacedToolName} not found on ${srv.name}.`);
    tool.tier = tier;
    this.emit();
  }

  // =========================================================================
  // REAL TRANSACTIONAL TOOL EXECUTION (IDEMPOTENCY + VALIDATORS + LEASES)
  // =========================================================================

  async executeToolCall(
    toolName: string,
    input: Record<string, unknown>,
    options?: {
      caller?: Checkpoint['caller'];
      agentThought?: string;
      idempotencyKey?: string;
      leaseId?: string;
      branchId?: string;
      agentId?: string;
      ghostMode?: boolean;
      replayMode?: boolean;
      olostepApiKey?: string;
    },
  ): Promise<StepExecutionResult> {
    if (this.manualIntervention && !this.manualIntervention.resolved) {
      throw new Error(
        `ERR_MANUAL_INTERVENTION_REQUIRED: Automated execution paused until escalation ${this.manualIntervention.id} is resolved by an operator.`,
      );
    }

    const requestedBranchId = options?.branchId?.trim() || undefined;
    const isSpeculative = Boolean(requestedBranchId && requestedBranchId !== 'branch_1');
    let speculativeBranch: BranchState | undefined;
    if (isSpeculative) {
      speculativeBranch = this.branches[requestedBranchId!];
      if (!speculativeBranch) {
        throw new Error(`ERR_BRANCH_NOT_FOUND: Speculative branch "${requestedBranchId}" does not exist.`);
      }
      if (speculativeBranch.status !== 'active') {
        throw new Error(
          `ERR_BRANCH_NOT_ACTIVE: Speculative branch "${requestedBranchId}" has status "${speculativeBranch.status}".`,
        );
      }
    }

    this.assertLeasePermitted(options?.leaseId, requestedBranchId);

    const caller = options?.caller ?? 'workbench_ui';
    const allTools = this.listAllTools();
    const descriptor = allTools.find((t) => t.name === toolName);
    if (!descriptor) {
      throw new Error(`Unknown Rewind tool "${toolName}".`);
    }

    if (this.status === 'idle' || this.status === 'interrupted') {
      this.status = 'running';
    }

    if (options?.agentThought) {
      this.messages.push({
        role: 'assistant',
        content: options.agentThought,
        timestamp: Date.now(),
      });
    }

    if (descriptor.source === 'meta') {
      return this.executeMetaTool(toolName, input, caller, options?.leaseId);
    }

    const effectiveParentId = speculativeBranch
      ? speculativeBranch.headCheckpointId
      : this.activeCheckpointId;
    const effectiveBranchId = speculativeBranch ? speculativeBranch.branchId : this.activeBranchId;
    const effectiveBranchIndex = speculativeBranch
      ? this.extractBranchIndex(speculativeBranch.branchId)
      : this.branchCounter;
    const effectiveAgentId = options?.agentId?.trim() || speculativeBranch?.agentId;
    const branchBaseFiles = speculativeBranch
      ? this.getBranchBaseFiles(speculativeBranch)
      : undefined;

    const stepStart = performance.now();
    const parent = this.checkpoints.find((c) => c.id === effectiveParentId);
    const stepIndex = parent ? parent.stepIndex + 1 : 1;

    // Resolve explicit or generated idempotency key for side-effecting calls
    const providedKey =
      (options?.idempotencyKey ??
        (typeof input.idempotencyKey === 'string' ? input.idempotencyKey : ''))
        .trim() || undefined;
    const isMutating = toolName !== 'fs_list_files' && toolName !== 'fs_read_file';
    const idempotencyKey =
      providedKey ??
      (isMutating
        ? `idem_${this.tenantId}_${effectiveBranchId}_s${stepIndex}_${crypto.randomBytes(3).toString('hex')}`
        : undefined);

    // Check durable idempotency ledger BEFORE executing side effects
    if (providedKey) {
      const prior = this.idempotencyIndex.get(providedKey);
      if (prior && prior.status === 'committed') {
        this.idempotentReplays += 1;
        const existingChk = this.checkpoints.find((c) => c.id === prior.checkpointId);
        this.pushEvent(
          'info',
          `Idempotency replay blocked duplicate ${toolName}`,
          `Key "${providedKey}" already committed at ${prior.checkpointId}; returning cached output safely.`,
          prior.checkpointId,
        );
        this.emit();
        if (existingChk) {
          return {
            checkpoint: { ...existingChk, idempotentReplay: true },
            outcome: 'ok',
          };
        }
      }
    }

    const chkId = this.nextCheckpointId();

    this.recordMcpFrame(
      'agent_to_gateway',
      chkId,
      'tools/call',
      descriptor.tier,
      `mcp://rewind-gateway -> ${descriptor.mcpServer}`,
      {
        jsonrpc: '2.0',
        id: this.frameCounter + 1,
        method: 'tools/call',
        params: {
          name: toolName,
          idempotencyKey,
          ...(speculativeBranch ? { branchId: speculativeBranch.branchId } : {}),
          ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
          arguments: input,
        },
      },
    );

    const failureBranchContext = speculativeBranch
      ? {
          parentId: effectiveParentId,
          branchId: effectiveBranchId,
          branchIndex: effectiveBranchIndex,
          agentId: effectiveAgentId,
          branch: speculativeBranch,
          baseFiles: branchBaseFiles!,
        }
      : effectiveAgentId
        ? {
            parentId: effectiveParentId,
            branchId: effectiveBranchId,
            branchIndex: effectiveBranchIndex,
            agentId: effectiveAgentId,
          }
        : undefined;

    // Deterministic step-N fault injection (fires once, then auto-clears for retry after rewind)
    if (this.armedFaultAtToolCall !== null) {
      this.toolCallsSinceFaultArm += 1;
      if (this.toolCallsSinceFaultArm === this.armedFaultAtToolCall) {
        const faultMsg = this.armedFaultReason;
        this.clearStepFault();
        const durationMs = Math.max(1, Math.round(performance.now() - stepStart));
        this.timeLostToFailuresMs += durationMs;
        return this.recordFailedStep(
          chkId,
          stepIndex,
          caller,
          descriptor,
          input,
          undefined,
          faultMsg,
          idempotencyKey,
          undefined,
          durationMs,
          failureBranchContext,
        );
      }
    }

    // Per-step deterministic runtime validator (agent never grades its own work)
    const validatorResult = await runStepValidator(toolName, input, this.policy);
    if (!validatorResult.passed && descriptor.tier !== 'ghost') {
      this.validatorFailures += 1;
      const durationMs = Math.max(1, Math.round(performance.now() - stepStart));
      this.timeLostToFailuresMs += durationMs;
      const reason = `ERR_VALIDATOR_FAILED: ${validatorResult.reason ?? 'Step validator rejected payload'}`;
      this.pushEvent('validator', `Validator blocked ${descriptor.name}`, reason, chkId);
      return this.recordFailedStep(
        chkId,
        stepIndex,
        caller,
        descriptor,
        input,
        undefined,
        reason,
        idempotencyKey,
        validatorResult,
        durationMs,
        failureBranchContext,
      );
    }

    // -----------------------------------------------------------------------
    // OLOSTEP DETERMINISTIC WEB PROVIDER INTERCEPTION (MCP + REST + GHOST + REPLAY)
    // -----------------------------------------------------------------------
    if (isOlostepToolName(toolName, descriptor.mcpServer)) {
      return this.executeOlostepToolCall({
        chkId,
        stepIndex,
        stepStart,
        caller,
        descriptor,
        toolName,
        input,
        idempotencyKey,
        validatorResult,
        effectiveParentId,
        effectiveBranchId,
        effectiveBranchIndex,
        effectiveAgentId,
        speculativeBranch,
        branchBaseFiles,
        failureBranchContext,
        ghostMode: Boolean(
          options?.ghostMode ||
            input.ghost === true ||
            input.ghostMode === true ||
            descriptor.tier === 'ghost',
        ),
        replayMode: Boolean(
          options?.replayMode ||
            input.replayMode === true ||
            (this.rewindCount > 0 && input.forceLive !== true),
        ),
        olostepApiKey: options?.olostepApiKey,
      });
    }

    // -----------------------------------------------------------------------
    // TIER 2: DEFERRED (COMMIT POINT / IRREVERSIBLE BARRIER)
    // -----------------------------------------------------------------------
    if (descriptor.tier === 'deferred') {
      this.queueCounter += 1;
      const queueId = `bar_${String(this.queueCounter).padStart(3, '0')}`;
      const output = {
        status: 'queued_for_commit',
        queueId,
        idempotencyKey,
        note: 'Held at Commit Point. Flush runs only after all prior step validators pass (and human approval if enabled).',
      };

      this.commitBarrier.push({
        queueId,
        checkpointId: chkId,
        toolName,
        idempotencyKey,
        input: { ...input },
        queuedAt: Date.now(),
        status: 'queued',
      });

      this.messages.push({
        role: 'tool',
        content: `[${toolName}] held at Commit Point (${queueId}).`,
        timestamp: Date.now(),
      });

      const durationMs = Math.max(1, Math.round(performance.now() - stepStart));
      const checkpoint: Checkpoint = {
        id: chkId,
        parentId: this.activeCheckpointId,
        branchId: this.activeBranchId,
        branchIndex: this.branchCounter,
        timestamp: Date.now(),
        durationMs,
        stepIndex,
        caller,
        idempotencyKey,
        agentContext: {
          messages: this.cloneMessages(this.messages),
          variables: {},
        },
        stateSnapshot: this.captureStateSnapshot(),
        action: {
          toolName,
          tier: 'deferred',
          effectClass: 'irreversible',
          input: { ...input },
          output,
          validatorResult,
          status: 'deferred',
        },
      };

      this.checkpoints.push(checkpoint);
      this.activeCheckpointId = chkId;
      this.recordMcpFrame(
        'gateway_to_agent',
        chkId,
        'barrier/enqueue',
        'deferred',
        `barrier://commit-queue/${queueId}`,
        { checkpointId: chkId, queueId, idempotencyKey, heldInput: input },
      );
      this.pushEvent(
        'defer',
        `${descriptor.displayName} queued at Commit Point`,
        `${queueId} held until validators pass & barrier flushes; dropped safely if rewound.`,
        chkId,
      );
      this.emit();
      return { checkpoint, outcome: 'ok' };
    }

    // -----------------------------------------------------------------------
    // TIER 3: GHOST MODE (REAL SHADOW CLONE & VERIFIER)
    // -----------------------------------------------------------------------
    if (descriptor.tier === 'ghost') {
      if (toolName === 'ghost_apply_file') {
        const relPath = String(input.path ?? '');
        const candidateContent = String(input.content ?? '');

        try {
          const rehearsal = await runGhostFileRehearsal(
            this.workspaceRoot,
            relPath,
            candidateContent,
            this.policy,
          );
          const durationMs = Math.max(1, Math.round(performance.now() - stepStart));

          if (!rehearsal.verification.passed) {
            this.validatorFailures += 1;
            this.timeLostToFailuresMs += durationMs;
            const reason = rehearsal.verification.reason ?? 'Ghost Mode assertion failed.';
            this.messages.push({
              role: 'tool',
              content: `[${toolName}] GHOST BLOCKED: ${reason} (Real workspace untouched)`,
              timestamp: Date.now(),
            });

            const checkpoint: Checkpoint = {
              id: chkId,
              parentId: this.activeCheckpointId,
              branchId: this.activeBranchId,
              branchIndex: this.branchCounter,
              timestamp: Date.now(),
              durationMs,
              stepIndex,
              caller,
              idempotencyKey,
              agentContext: {
                messages: this.cloneMessages(this.messages),
                variables: {},
              },
              stateSnapshot: this.captureStateSnapshot(),
              action: {
                toolName,
                tier: 'ghost',
                effectClass: 'reversible',
                input: { path: rehearsal.normalizedRelPath, content: candidateContent },
                unifiedDiff: rehearsal.unifiedDiff,
                ghostDiff: rehearsal.stateDiff,
                ghostVerification: rehearsal.verification,
                validatorResult: {
                  passed: false,
                  checkedAt: Date.now(),
                  reason,
                  checks: rehearsal.verification.assertions,
                },
                error: reason,
                status: 'ghost_failed',
              },
            };

            this.checkpoints.push(checkpoint);
            this.activeCheckpointId = chkId;
            this.recordMcpFrame(
              'gateway_to_agent',
              chkId,
              'ghost/blocked',
              'ghost',
              'sandbox://os-tmpdir-clone',
              { checkpointId: chkId, verification: rehearsal.verification },
            );
            this.pushEvent(
              'error',
              `Ghost Sandbox blocked ${rehearsal.normalizedRelPath}`,
              reason,
              chkId,
            );
            this.emit();
            return { checkpoint, outcome: 'ghost_failed', errorReason: reason };
          }

          if (this.policy.autoPromoteGhost) {
            const liveOut = this.writeRealWorkspaceFile(
              rehearsal.normalizedRelPath,
              candidateContent,
            );
            this.messages.push({
              role: 'tool',
              content: `[${toolName}] GHOST VERIFIED & AUTO-PROMOTED: wrote ${rehearsal.normalizedRelPath} (${liveOut.sizeBytes} bytes) to disk.`,
              timestamp: Date.now(),
            });
            const checkpoint: Checkpoint = {
              id: chkId,
              parentId: this.activeCheckpointId,
              branchId: this.activeBranchId,
              branchIndex: this.branchCounter,
              timestamp: Date.now(),
              durationMs,
              stepIndex,
              caller,
              idempotencyKey,
              agentContext: {
                messages: this.cloneMessages(this.messages),
                variables: {},
              },
              stateSnapshot: this.captureStateSnapshot(),
              action: {
                toolName,
                tier: 'ghost',
                effectClass: 'reversible',
                input: { path: rehearsal.normalizedRelPath, content: candidateContent },
                preStateSnapshot: {
                  path: rehearsal.normalizedRelPath,
                  existed: rehearsal.beforeContent !== null,
                  previousContent: rehearsal.beforeContent,
                },
                output: liveOut,
                unifiedDiff: rehearsal.unifiedDiff,
                ghostDiff: rehearsal.stateDiff,
                ghostVerification: rehearsal.verification,
                validatorResult: {
                  passed: true,
                  checkedAt: Date.now(),
                  checks: rehearsal.verification.assertions,
                },
                status: 'ghost_promoted',
              },
            };
            this.checkpoints.push(checkpoint);
            this.activeCheckpointId = chkId;
            if (idempotencyKey) {
              this.recordIdempotency(idempotencyKey, toolName, chkId, liveOut);
            }
            this.pushEvent(
              'ghost',
              `Ghost verified & promoted ${rehearsal.normalizedRelPath}`,
              `All ${rehearsal.verification.assertions.length} checks passed in shadow clone; promoted live to disk.`,
              chkId,
            );
            this.emit();
            return { checkpoint, outcome: 'ok' };
          }

          this.messages.push({
            role: 'tool',
            content: `[${toolName}] GHOST PASSED (${rehearsal.verification.assertions.length}/${rehearsal.verification.assertions.length} checks). Awaiting operator promotion to live disk.`,
            timestamp: Date.now(),
          });
          const checkpoint: Checkpoint = {
            id: chkId,
            parentId: this.activeCheckpointId,
            branchId: this.activeBranchId,
            branchIndex: this.branchCounter,
            timestamp: Date.now(),
            durationMs,
            stepIndex,
            caller,
            idempotencyKey,
            agentContext: {
              messages: this.cloneMessages(this.messages),
              variables: {},
            },
            stateSnapshot: this.captureStateSnapshot(),
            action: {
              toolName,
              tier: 'ghost',
              effectClass: 'reversible',
              input: { path: rehearsal.normalizedRelPath, content: candidateContent },
              preStateSnapshot: {
                path: rehearsal.normalizedRelPath,
                existed: rehearsal.beforeContent !== null,
                previousContent: rehearsal.beforeContent,
              },
              output: {
                status: 'awaiting_operator_promotion',
                filePath: rehearsal.normalizedRelPath,
                liveWorkspaceUntouched: true,
              },
              unifiedDiff: rehearsal.unifiedDiff,
              ghostDiff: rehearsal.stateDiff,
              ghostVerification: rehearsal.verification,
              validatorResult: {
                passed: true,
                checkedAt: Date.now(),
                checks: rehearsal.verification.assertions,
              },
              status: 'ghost_passed',
            },
          };
          this.checkpoints.push(checkpoint);
          this.activeCheckpointId = chkId;
          this.pendingGhostCheckpointId = chkId;
          this.status = 'awaiting_ghost_approval';
          this.pushEvent(
            'ghost',
            `Ghost rehearsal passed for ${rehearsal.normalizedRelPath}`,
            `Awaiting 1-click live promotion. Real workspace file is still untouched.`,
            chkId,
          );
          this.emit();
          return { checkpoint, outcome: 'awaiting_approval' };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const durationMs = Math.max(1, Math.round(performance.now() - stepStart));
          this.timeLostToFailuresMs += durationMs;
          return this.recordFailedStep(
            chkId,
            stepIndex,
            caller,
            descriptor,
            input,
            undefined,
            msg,
            idempotencyKey,
            validatorResult,
            durationMs,
          );
        }
      }

      const verification = {
        passed: true,
        assertions: [
          {
            rule: 'Upstream MCP target verified',
            passed: true,
            detail: `Tool "${toolName}" routed to ${descriptor.mcpServer} requires operator promotion before live call.`,
          },
        ],
      };
      const checkpoint: Checkpoint = {
        id: chkId,
        parentId: this.activeCheckpointId,
        branchId: this.activeBranchId,
        branchIndex: this.branchCounter,
        timestamp: Date.now(),
        durationMs: Math.max(1, Math.round(performance.now() - stepStart)),
        stepIndex,
        caller,
        idempotencyKey,
        agentContext: {
          messages: this.cloneMessages(this.messages),
          variables: {},
        },
        stateSnapshot: this.captureStateSnapshot(),
        action: {
          toolName,
          tier: 'ghost',
          effectClass: 'reversible',
          input: { ...input },
          output: { status: 'awaiting_operator_promotion', upstream: descriptor.mcpServer },
          ghostDiff: { upstreamTool: toolName, arguments: input },
          ghostVerification: verification,
          validatorResult,
          status: 'ghost_passed',
        },
      };
      this.checkpoints.push(checkpoint);
      this.activeCheckpointId = chkId;
      this.pendingGhostCheckpointId = chkId;
      this.status = 'awaiting_ghost_approval';
      this.pushEvent(
        'ghost',
        `Upstream call ${toolName} paused at Ghost Gate`,
        'Approve promotion in the workbench to forward live to upstream MCP.',
        chkId,
      );
      this.emit();
      return { checkpoint, outcome: 'awaiting_approval' };
    }

    // -----------------------------------------------------------------------
    // TIER 1: REVERSIBLE & COMPENSABLE (DISK / COW OVERLAY, PAYMENT API, CLOUD RESOURCE API)
    // -----------------------------------------------------------------------
    let preStateSnapshot: Record<string, unknown> | undefined;
    let unifiedDiff: string | undefined;
    let idempotentReplay = false;

    try {
      let output: Record<string, unknown>;

      if (speculativeBranch && branchBaseFiles && toolName === 'fs_list_files') {
        const files = listBranchFiles(
          this.workspaceRoot,
          this.tenantDataDir,
          speculativeBranch,
          branchBaseFiles,
        );
        output = {
          branchId: speculativeBranch.branchId,
          fileCount: files.length,
          files: files.map((f) => ({ path: f.path, sizeBytes: f.sizeBytes })),
        };
      } else if (speculativeBranch && branchBaseFiles && toolName === 'fs_read_file') {
        const { normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          String(input.path ?? ''),
        );
        const content = readBranchFile(
          this.workspaceRoot,
          this.tenantDataDir,
          speculativeBranch,
          branchBaseFiles,
          normalizedRelPath,
        );
        if (content === null) {
          throw new Error(
            `ERR_ENOENT: File "${normalizedRelPath}" does not exist in branch "${speculativeBranch.branchId}".`,
          );
        }
        output = {
          branchId: speculativeBranch.branchId,
          path: normalizedRelPath,
          sizeBytes: Buffer.byteLength(content, 'utf8'),
          content,
        };
      } else if (speculativeBranch && branchBaseFiles && toolName === 'fs_write_file') {
        const { normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          String(input.path ?? ''),
        );
        const content = String(input.content ?? '');
        const previousContent = readBranchFile(
          this.workspaceRoot,
          this.tenantDataDir,
          speculativeBranch,
          branchBaseFiles,
          normalizedRelPath,
        );
        const existed = previousContent !== null;
        preStateSnapshot = {
          path: normalizedRelPath,
          existed,
          previousContent,
          branchId: speculativeBranch.branchId,
        };
        const writeRes = writeBranchFile(
          this.workspaceRoot,
          this.tenantDataDir,
          speculativeBranch,
          normalizedRelPath,
          content,
        );
        output = { ...writeRes, branchId: speculativeBranch.branchId };
        unifiedDiff = buildUnifiedDiff(normalizedRelPath, previousContent, content);
      } else if (speculativeBranch && branchBaseFiles && toolName === 'fs_patch_file') {
        const { normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          String(input.path ?? ''),
        );
        const find = String(input.find ?? '');
        const replace = String(input.replace ?? '');
        const previousContent = readBranchFile(
          this.workspaceRoot,
          this.tenantDataDir,
          speculativeBranch,
          branchBaseFiles,
          normalizedRelPath,
        );
        if (previousContent === null) {
          throw new Error(
            `ERR_ENOENT: File "${normalizedRelPath}" does not exist in branch "${speculativeBranch.branchId}".`,
          );
        }
        preStateSnapshot = {
          path: normalizedRelPath,
          existed: true,
          previousContent,
          branchId: speculativeBranch.branchId,
        };
        if (!find || !previousContent.includes(find)) {
          throw new Error(
            `ERR_PATCH_TARGET_NOT_FOUND: Exact snippet "${find.slice(0, 60)}" not found in ${normalizedRelPath}.`,
          );
        }
        const updated = previousContent.replace(find, replace);
        const writeRes = writeBranchFile(
          this.workspaceRoot,
          this.tenantDataDir,
          speculativeBranch,
          normalizedRelPath,
          updated,
        );
        output = { ...writeRes, branchId: speculativeBranch.branchId };
        unifiedDiff = buildUnifiedDiff(normalizedRelPath, previousContent, updated);
      } else if (speculativeBranch && branchBaseFiles && toolName === 'fs_delete_file') {
        const { normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          String(input.path ?? ''),
        );
        const previousContent = readBranchFile(
          this.workspaceRoot,
          this.tenantDataDir,
          speculativeBranch,
          branchBaseFiles,
          normalizedRelPath,
        );
        if (previousContent === null) {
          throw new Error(
            `ERR_ENOENT: File "${normalizedRelPath}" does not exist in branch "${speculativeBranch.branchId}".`,
          );
        }
        preStateSnapshot = {
          path: normalizedRelPath,
          existed: true,
          previousContent,
          branchId: speculativeBranch.branchId,
        };
        const delRes = deleteBranchFile(
          this.workspaceRoot,
          this.tenantDataDir,
          speculativeBranch,
          branchBaseFiles,
          normalizedRelPath,
        );
        output = { ...delRes, branchId: speculativeBranch.branchId };
        unifiedDiff = buildUnifiedDiff(normalizedRelPath, previousContent, null);
      } else if (toolName === 'fs_list_files') {
        const files = listWorkspaceFiles(this.workspaceRoot);
        output = {
          fileCount: files.length,
          files: files.map((f) => ({ path: f.path, sizeBytes: f.sizeBytes })),
        };
      } else if (toolName === 'fs_read_file') {
        const { absolutePath, normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          String(input.path ?? ''),
        );
        if (!fs.existsSync(absolutePath)) {
          throw new Error(`ERR_ENOENT: File "${normalizedRelPath}" does not exist in workspace.`);
        }
        const content = fs.readFileSync(absolutePath, 'utf8');
        output = { path: normalizedRelPath, sizeBytes: Buffer.byteLength(content, 'utf8'), content };
      } else if (toolName === 'fs_write_file') {
        const { absolutePath, normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          String(input.path ?? ''),
        );
        const content = String(input.content ?? '');
        const existed = fs.existsSync(absolutePath);
        const previousContent = existed ? fs.readFileSync(absolutePath, 'utf8') : null;
        preStateSnapshot = { path: normalizedRelPath, existed, previousContent };
        output = this.writeRealWorkspaceFile(normalizedRelPath, content);
        unifiedDiff = buildUnifiedDiff(normalizedRelPath, previousContent, content);
      } else if (toolName === 'fs_patch_file') {
        const { absolutePath, normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          String(input.path ?? ''),
        );
        const find = String(input.find ?? '');
        const replace = String(input.replace ?? '');
        if (!fs.existsSync(absolutePath)) {
          throw new Error(`ERR_ENOENT: File "${normalizedRelPath}" does not exist.`);
        }
        const previousContent = fs.readFileSync(absolutePath, 'utf8');
        preStateSnapshot = { path: normalizedRelPath, existed: true, previousContent };

        if (!find || !previousContent.includes(find)) {
          throw new Error(
            `ERR_PATCH_TARGET_NOT_FOUND: Exact snippet "${find.slice(0, 60)}" not found in ${normalizedRelPath}.`,
          );
        }

        const updated = previousContent.replace(find, replace);
        output = this.writeRealWorkspaceFile(normalizedRelPath, updated);
        unifiedDiff = buildUnifiedDiff(normalizedRelPath, previousContent, updated);
      } else if (toolName === 'fs_delete_file') {
        const { absolutePath, normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          String(input.path ?? ''),
        );
        if (!fs.existsSync(absolutePath)) {
          throw new Error(`ERR_ENOENT: File "${normalizedRelPath}" does not exist.`);
        }
        const previousContent = fs.readFileSync(absolutePath, 'utf8');
        preStateSnapshot = { path: normalizedRelPath, existed: true, previousContent };
        fs.unlinkSync(absolutePath);
        output = { path: normalizedRelPath, deleted: true };
        unifiedDiff = buildUnifiedDiff(normalizedRelPath, previousContent, null);
      } else if (toolName === 'external_charge_payment') {
        const chargeRes = this.externalServices.chargePayment({
          vendor: String(input.vendor ?? ''),
          amountCents: Number(input.amountCents ?? 0),
          currency: typeof input.currency === 'string' ? input.currency : 'USD',
          memo: typeof input.memo === 'string' ? input.memo : undefined,
          idempotencyKey,
        });
        idempotentReplay = chargeRes.idempotentReplay;
        if (idempotentReplay) this.idempotentReplays += 1;
        const payment = chargeRes.record;
        preStateSnapshot = {
          externalKind: 'payment',
          paymentId: payment.id,
          vendor: payment.vendor,
          amountCents: payment.amountCents,
          currency: payment.currency,
          idempotencyKey: payment.idempotencyKey,
        };
        output = {
          paymentId: payment.id,
          vendor: payment.vendor,
          amountFormatted: `$${(payment.amountCents / 100).toFixed(2)} ${payment.currency}`,
          status: payment.status,
          memo: payment.memo,
          idempotencyKey: payment.idempotencyKey,
          idempotentReplay,
        };
      } else if (toolName === 'external_provision_resource') {
        const resOut = this.externalServices.createResource({
          resourceType: String(input.resourceType ?? ''),
          name: String(input.name ?? ''),
          region: typeof input.region === 'string' ? input.region : 'us-east-1',
          idempotencyKey,
        });
        idempotentReplay = resOut.idempotentReplay;
        if (idempotentReplay) this.idempotentReplays += 1;
        const resource = resOut.record;
        preStateSnapshot = {
          externalKind: 'resource',
          resourceId: resource.id,
          resourceType: resource.resourceType,
          name: resource.name,
          idempotencyKey: resource.idempotencyKey,
        };
        output = {
          resourceId: resource.id,
          resourceType: resource.resourceType,
          name: resource.name,
          region: resource.region,
          status: resource.status,
          idempotencyKey: resource.idempotencyKey,
          idempotentReplay,
        };
      } else if (descriptor.source === 'upstream' && descriptor.upstreamId) {
        output = await this.invokeUpstreamTool(descriptor.upstreamId, toolName, input);
      } else {
        throw new Error(`No handler for tool "${toolName}".`);
      }

      const durationMs = Math.max(1, Math.round(performance.now() - stepStart));
      this.messages.push({
        role: 'tool',
        content: `[${toolName}${speculativeBranch ? `@${speculativeBranch.branchId}` : ''}] committed: ${JSON.stringify(output).slice(0, 400)}`,
        timestamp: Date.now(),
      });

      const snapshotAfterStep =
        speculativeBranch && branchBaseFiles
          ? this.captureBranchStateSnapshot(speculativeBranch, branchBaseFiles)
          : this.captureStateSnapshot();

      const checkpoint: Checkpoint = {
        id: chkId,
        parentId: effectiveParentId,
        branchId: effectiveBranchId,
        branchIndex: effectiveBranchIndex,
        ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
        timestamp: Date.now(),
        durationMs,
        stepIndex,
        caller,
        idempotencyKey,
        idempotentReplay,
        agentContext: {
          messages: this.cloneMessages(this.messages),
          variables: {},
        },
        stateSnapshot: snapshotAfterStep,
        action: {
          toolName,
          tier: 'reversible',
          effectClass: descriptor.effectClass,
          input: { ...input },
          preStateSnapshot,
          output,
          unifiedDiff,
          validatorResult,
          status: 'committed',
        },
      };

      this.checkpoints.push(checkpoint);
      if (speculativeBranch) {
        speculativeBranch.headCheckpointId = chkId;
        speculativeBranch.updatedAt = Date.now();
      } else {
        this.activeCheckpointId = chkId;
        if (this.branches.branch_1) {
          this.branches.branch_1.headCheckpointId = chkId;
          this.branches.branch_1.updatedAt = Date.now();
        }
      }
      if (idempotencyKey && isMutating) {
        this.recordIdempotency(idempotencyKey, toolName, chkId, output);
      }
      this.recordMcpFrame(
        'gateway_to_tool',
        chkId,
        'tools/call:committed',
        'reversible',
        speculativeBranch
          ? `cow://${speculativeBranch.branchId}/${toolName}`
          : `live://${descriptor.mcpServer}/${toolName}`,
        { checkpointId: chkId, idempotencyKey, branchId: effectiveBranchId, output },
      );
      this.pushEvent(
        'commit',
        `${descriptor.displayName} committed${speculativeBranch ? ` (${speculativeBranch.branchId} CoW)` : ''}`,
        speculativeBranch
          ? `${chkId} isolated in CoW overlay for ${speculativeBranch.branchId} (live workspace untouched).`
          : `${chkId} verified (${validatorResult.checks.length} validator checks) & executed live against ${descriptor.mcpServer}.`,
        chkId,
      );
      this.emit();
      return { checkpoint, outcome: 'ok' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const durationMs = Math.max(1, Math.round(performance.now() - stepStart));
      this.timeLostToFailuresMs += durationMs;
      return this.recordFailedStep(
        chkId,
        stepIndex,
        caller,
        descriptor,
        input,
        preStateSnapshot,
        msg,
        idempotencyKey,
        validatorResult,
        durationMs,
        failureBranchContext,
      );
    }
  }

  async replayCheckpoint(
    checkpointId: string,
    caller: Checkpoint['caller'] = 'cli',
  ): Promise<StepExecutionResult> {
    const target = this.checkpoints.find((c) => c.id === checkpointId);
    if (!target || target.action.status === 'root') {
      throw new Error(`Checkpoint "${checkpointId}" cannot be replayed.`);
    }
    const cleanInput = { ...target.action.input };
    delete cleanInput.idempotencyKey;
    return this.executeToolCall(target.action.toolName, cleanInput, {
      caller,
      replayMode: true,
      ghostMode: Boolean(target.action.ghost),
      agentThought: `Replaying ${target.id} (${target.action.toolName})`,
    });
  }

  private async executeOlostepToolCall(params: {
    chkId: string;
    stepIndex: number;
    stepStart: number;
    caller: Checkpoint['caller'];
    descriptor: ToolDescriptor;
    toolName: string;
    input: Record<string, unknown>;
    idempotencyKey?: string;
    validatorResult: Checkpoint['action']['validatorResult'];
    effectiveParentId: string;
    effectiveBranchId: string;
    effectiveBranchIndex: number;
    effectiveAgentId?: string;
    speculativeBranch?: BranchState;
    branchBaseFiles?: Record<string, string>;
    failureBranchContext?: {
      parentId: string;
      branchId: string;
      branchIndex: number;
      agentId?: string;
      branch?: BranchState;
      baseFiles?: Record<string, string>;
    };
    ghostMode: boolean;
    replayMode: boolean;
    olostepApiKey?: string;
  }): Promise<StepExecutionResult> {
    const {
      chkId,
      stepIndex,
      stepStart,
      caller,
      descriptor,
      toolName,
      input,
      idempotencyKey,
      validatorResult,
      effectiveParentId,
      effectiveBranchId,
      effectiveBranchIndex,
      effectiveAgentId,
      speculativeBranch,
      branchBaseFiles,
      failureBranchContext,
      ghostMode,
      replayMode,
      olostepApiKey,
    } = params;

    const operation = normalizeOlostepOperation(toolName);
    const transport: 'mcp' | 'rest' = input.transport === 'rest' ? 'rest' : 'mcp';

    // Record tool name + arguments into transaction log BEFORE execution
    this.pushEvent(
      'mcp',
      `Olostep ${operation} intercepted${ghostMode ? ' (ghost: true)' : ''}`,
      `Logged ${toolName} arguments (${String(input.url ?? input.url_to_scrape ?? input.start_url ?? input.query ?? input.task ?? 'payload')}) for checkpoint ${chkId}.`,
      chkId,
    );

    try {
      const validated = await validateOlostepInput(operation, input);

      // Replay / Rewind Mode: short-circuit network call if identical immutable snapshot exists
      if (replayMode) {
        const cached = this.olostepSnapshots.findCachedArtifact(toolName, input);
        if (cached) {
          this.olostepCacheHits += 1;
          this.idempotentReplays += 1;
          const durationMs = Math.max(1, Math.round(performance.now() - stepStart));

          // Re-verify legacy cached artifacts that predate Prompt Injection Guard
          let replayMarkdown = cached.markdownContent;
          let replayJson = cached.jsonContent;
          let replayInjectionReport = cached.promptInjection;
          if (!replayInjectionReport) {
            const rechecked = sanitizeOlostepPayload(
              {
                markdownContent: cached.markdownContent,
                jsonContent: cached.jsonContent,
              },
              {
                sourceUrl: cached.url ?? validated.url,
                operation,
                quarantineOnHighRisk: this.policy.blockPromptInjection !== false,
                wrapInDataFence: true,
              },
            );
            replayMarkdown = rechecked.markdownContent;
            replayJson = rechecked.jsonContent;
            replayInjectionReport = rechecked.report;
          }

          const output: Record<string, unknown> = {
            provider: 'olostep',
            operation,
            cacheHit: true,
            ghost: ghostMode,
            artifactId: cached.artifactId,
            replayedFromCheckpointId: cached.checkpointId,
            url: cached.url ?? validated.url,
            query: cached.query ?? validated.query,
            formats: cached.formats ?? validated.formats,
            ...(replayMarkdown !== undefined ? { markdown_content: replayMarkdown } : {}),
            ...(replayJson !== undefined ? { json_content: replayJson } : {}),
            promptInjection: replayInjectionReport,
          };

          this.messages.push({
            role: 'tool',
            content: `[${toolName}] replayed from immutable Olostep snapshot ${cached.artifactId} (0 live network calls, prompt guard: ${replayInjectionReport.riskLevel}).`,
            timestamp: Date.now(),
          });

          const snapshotAfterStep =
            speculativeBranch && branchBaseFiles
              ? this.captureBranchStateSnapshot(speculativeBranch, branchBaseFiles)
              : this.captureStateSnapshot();

          const checkpoint: Checkpoint = {
            id: chkId,
            parentId: effectiveParentId,
            branchId: effectiveBranchId,
            branchIndex: effectiveBranchIndex,
            ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
            timestamp: Date.now(),
            durationMs,
            stepIndex,
            caller,
            idempotencyKey,
            idempotentReplay: true,
            agentContext: {
              messages: this.cloneMessages(this.messages),
              variables: {},
            },
            stateSnapshot: snapshotAfterStep,
            action: {
              toolName,
              tier: ghostMode ? 'ghost' : 'reversible',
              effectClass: 'reversible',
              input: { ...input },
              output,
              validatorResult,
              provider: 'olostep',
              cacheHit: true,
              ghost: ghostMode,
              replayedFromCheckpointId: cached.checkpointId,
              artifactId: cached.artifactId,
              promptInjection: replayInjectionReport,
              status: ghostMode ? 'ghost_passed' : 'committed',
            },
          };

          this.checkpoints.push(checkpoint);
          if (speculativeBranch) {
            speculativeBranch.headCheckpointId = chkId;
            speculativeBranch.updatedAt = Date.now();
          } else {
            this.activeCheckpointId = chkId;
            if (this.branches.branch_1) {
              this.branches.branch_1.headCheckpointId = chkId;
              this.branches.branch_1.updatedAt = Date.now();
            }
          }

          this.recordMcpFrame(
            'gateway_to_agent',
            chkId,
            'tools/call:olostep_cache_hit',
            ghostMode ? 'ghost' : 'reversible',
            `snapshot://olostep/${cached.artifactId}`,
            {
              checkpointId: chkId,
              provider: 'olostep',
              cacheHit: true,
              ghost: ghostMode,
              replayedFromCheckpointId: cached.checkpointId,
              artifactId: cached.artifactId,
              promptInjectionRisk: replayInjectionReport.riskLevel,
              promptInjectionFindings: replayInjectionReport.findingsCount,
            },
          );
          this.pushEvent(
            'commit',
            `Olostep ${operation} replayed from checkpoint snapshot`,
            `Short-circuited live call — returned sanitized artifact ${cached.artifactId} from ${cached.checkpointId} (0 API credits burned).`,
            chkId,
          );
          this.emit();
          return { checkpoint, outcome: 'ok' };
        }
      }

      // Ghost-execution mode: read-only Olostep web scrapes execute normally to gather external state
      if (ghostMode && !isOlostepReadOnlyTool(toolName, descriptor.mcpServer)) {
        throw new Error(`Non-read-only Olostep operation "${toolName}" blocked in ghost mode.`);
      }

      // Live execution via Olostep MCP upstream or REST v1 API
      const effectiveOlostepKey = olostepApiKey?.trim() || this.olostepConfig.apiKey;
      let rawPayload: Record<string, unknown>;
      if (transport === 'rest') {
        if (!effectiveOlostepKey) {
          throw new Error(
            'ERR_OLOSTEP_NOT_CONFIGURED: OLOSTEP_API_KEY is not configured on the Rewind server.',
          );
        }
        rawPayload = await callOlostepRestApi({
          operation,
          input,
          apiKey: effectiveOlostepKey,
          apiBaseUrl: this.olostepConfig.apiBaseUrl,
          fetchImpl: this.upstreamFetch,
        });
      } else {
        const srv = this.upstreams.find(
          (u) => u.id === descriptor.upstreamId || u.id === OLOSTEP_UPSTREAM_ID,
        );
        if (!srv) {
          throw new Error('Olostep upstream MCP server is not registered.');
        }
        const auth =
          this.upstreamSecrets.get(srv.id) ??
          (effectiveOlostepKey ? `Bearer ${effectiveOlostepKey}` : undefined);
        const tool = srv.tools.find(
          (t) => t.namespacedName === toolName || t.name === operation,
        );
        const remoteArgs: Record<string, unknown> = { ...input };
        delete remoteArgs.idempotencyKey;
        delete remoteArgs.replayMode;
        delete remoteArgs.ghost;
        delete remoteArgs.ghostMode;
        delete remoteArgs.transport;
        delete remoteArgs.forceLive;

        rawPayload = await this.callUpstreamJsonRpc(srv.url, auth, 'tools/call', {
          name: tool?.name ?? operation,
          arguments: remoteArgs,
        });
      }

      const extracted = extractOlostepPayloadContent(rawPayload);
      const guarded = sanitizeOlostepPayload(extracted, {
        sourceUrl: validated.url,
        operation,
        quarantineOnHighRisk: this.policy.blockPromptInjection !== false,
        wrapInDataFence: true,
      });

      if (guarded.report.findingsCount > 0) {
        this.promptInjectionsBlocked += 1;
        this.pushEvent(
          'validator',
          guarded.report.quarantined
            ? `Prompt injection quarantined on ${operation}`
            : `Prompt injection sanitized on ${operation}`,
          `Neutralized ${guarded.report.findingsCount} indirect prompt injection pattern(s) (${guarded.report.riskLevel} risk${guarded.report.strippedHiddenChars > 0 ? `, ${guarded.report.strippedHiddenChars} hidden chars stripped` : ''}) from ${validated.url ?? validated.query ?? 'external web content'}.`,
          chkId,
        );
      }

      const artifact = this.olostepSnapshots.saveArtifact({
        checkpointId: chkId,
        toolName,
        operation,
        input,
        transport,
        cacheHit: false,
        ghost: ghostMode,
        url: validated.url,
        query: validated.query,
        formats: validated.formats,
        rawPayload,
        sanitizedMarkdown: guarded.markdownContent,
        sanitizedJson: guarded.jsonContent,
        promptInjection: guarded.report,
        quarantineOnHighRisk: this.policy.blockPromptInjection !== false,
        wrapInDataFence: true,
      });

      this.olostepLiveCalls += 1;
      const durationMs = Math.max(1, Math.round(performance.now() - stepStart));

      // Never pass unsanitized raw HTML back to the LLM agent; expose only guarded content + audit report
      const output: Record<string, unknown> = {
        provider: 'olostep',
        operation,
        cacheHit: false,
        ghost: ghostMode,
        artifactId: artifact.artifactId,
        url: artifact.url,
        query: artifact.query,
        formats: artifact.formats,
        ...(guarded.markdownContent !== undefined
          ? { markdown_content: guarded.markdownContent }
          : {}),
        ...(guarded.jsonContent !== undefined ? { json_content: guarded.jsonContent } : {}),
        promptInjection: guarded.report,
      };

      this.messages.push({
        role: 'tool',
        content: `[${toolName}] fetched live via Olostep (${artifact.byteSize}B), sanitized by Prompt Guard (risk=${guarded.report.riskLevel}, findings=${guarded.report.findingsCount}), archived as ${artifact.artifactId}.`,
        timestamp: Date.now(),
      });

      const snapshotAfterStep =
        speculativeBranch && branchBaseFiles
          ? this.captureBranchStateSnapshot(speculativeBranch, branchBaseFiles)
          : this.captureStateSnapshot();

      const checkpoint: Checkpoint = {
        id: chkId,
        parentId: effectiveParentId,
        branchId: effectiveBranchId,
        branchIndex: effectiveBranchIndex,
        ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
        timestamp: Date.now(),
        durationMs,
        stepIndex,
        caller,
        idempotencyKey,
        idempotentReplay: false,
        agentContext: {
          messages: this.cloneMessages(this.messages),
          variables: {},
        },
        stateSnapshot: snapshotAfterStep,
        action: {
          toolName,
          tier: ghostMode ? 'ghost' : 'reversible',
          effectClass: 'reversible',
          input: { ...input },
          output,
          validatorResult,
          provider: 'olostep',
          cacheHit: false,
          ghost: ghostMode,
          artifactId: artifact.artifactId,
          promptInjection: guarded.report,
          status: ghostMode ? 'ghost_passed' : 'committed',
        },
      };

      this.checkpoints.push(checkpoint);
      if (speculativeBranch) {
        speculativeBranch.headCheckpointId = chkId;
        speculativeBranch.updatedAt = Date.now();
      } else {
        this.activeCheckpointId = chkId;
        if (this.branches.branch_1) {
          this.branches.branch_1.headCheckpointId = chkId;
          this.branches.branch_1.updatedAt = Date.now();
        }
      }
      if (idempotencyKey) {
        this.recordIdempotency(idempotencyKey, toolName, chkId, output);
      }

      this.recordMcpFrame(
        'gateway_to_tool',
        chkId,
        'tools/call:olostep_live',
        ghostMode ? 'ghost' : 'reversible',
        transport === 'rest'
          ? `https://api.olostep.com/v1/${operation}`
          : this.olostepConfig.mcpUrl,
        {
          checkpointId: chkId,
          provider: 'olostep',
          cacheHit: false,
          ghost: ghostMode,
          artifactId: artifact.artifactId,
          byteSize: artifact.byteSize,
          promptInjectionRisk: guarded.report.riskLevel,
          promptInjectionFindings: guarded.report.findingsCount,
          quarantined: guarded.report.quarantined,
        },
      );
      this.pushEvent(
        ghostMode ? 'ghost' : 'commit',
        `Olostep ${operation} captured${ghostMode ? ' (Ghost Read-Only)' : ''}`,
        `Persisted sanitized snapshot ${artifact.artifactId} (${artifact.byteSize} bytes, prompt guard: ${guarded.report.riskLevel}) attached to ${chkId}.`,
        chkId,
      );
      this.emit();
      return { checkpoint, outcome: 'ok' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const durationMs = Math.max(1, Math.round(performance.now() - stepStart));
      this.timeLostToFailuresMs += durationMs;
      return this.recordFailedStep(
        chkId,
        stepIndex,
        caller,
        descriptor,
        input,
        undefined,
        msg,
        idempotencyKey,
        validatorResult,
        durationMs,
        failureBranchContext,
      );
    }
  }

  private recordIdempotency(
    key: string,
    toolName: string,
    checkpointId: string,
    output: Record<string, unknown>,
  ): void {
    const now = Date.now();
    this.idempotencyIndex.set(key, {
      key,
      toolName,
      checkpointId,
      status: 'committed',
      output,
      createdAt: now,
      updatedAt: now,
    });
  }

  private recordFailedStep(
    chkId: string,
    stepIndex: number,
    caller: Checkpoint['caller'],
    descriptor: ToolDescriptor,
    input: Record<string, unknown>,
    preStateSnapshot: Record<string, unknown> | undefined,
    errorMessage: string,
    idempotencyKey?: string,
    validatorResult?: Checkpoint['action']['validatorResult'],
    durationMs?: number,
    branchContext?: {
      parentId: string;
      branchId: string;
      branchIndex: number;
      agentId?: string;
      branch?: BranchState;
      baseFiles?: Record<string, string>;
    },
  ): StepExecutionResult {
    this.messages.push({
      role: 'tool',
      content: `[${descriptor.name}] FAILED: ${errorMessage}`,
      timestamp: Date.now(),
    });
    const checkpoint: Checkpoint = {
      id: chkId,
      parentId: branchContext?.parentId ?? this.activeCheckpointId,
      branchId: branchContext?.branchId ?? this.activeBranchId,
      branchIndex: branchContext?.branchIndex ?? this.branchCounter,
      ...(branchContext?.agentId ? { agentId: branchContext.agentId } : {}),
      timestamp: Date.now(),
      durationMs,
      stepIndex,
      caller,
      idempotencyKey,
      agentContext: {
        messages: this.cloneMessages(this.messages),
        variables: {},
      },
      stateSnapshot:
        branchContext?.branch && branchContext.baseFiles
          ? this.captureBranchStateSnapshot(branchContext.branch, branchContext.baseFiles)
          : this.captureStateSnapshot(),
      action: {
        toolName: descriptor.name,
        tier: descriptor.tier === 'meta' ? 'meta' : descriptor.tier,
        effectClass: descriptor.effectClass,
        input: { ...input },
        preStateSnapshot,
        error: errorMessage,
        validatorResult,
        status: 'failed',
      },
    };
    this.checkpoints.push(checkpoint);
    if (branchContext?.branch) {
      branchContext.branch.headCheckpointId = chkId;
      branchContext.branch.updatedAt = Date.now();
    } else {
      this.activeCheckpointId = chkId;
      if (this.branches.branch_1) {
        this.branches.branch_1.headCheckpointId = chkId;
        this.branches.branch_1.updatedAt = Date.now();
      }
    }
    this.recordMcpFrame(
      'gateway_to_agent',
      chkId,
      'tools/call:error',
      descriptor.tier,
      'mcp://rewind-gateway',
      { checkpointId: chkId, error: errorMessage },
    );
    this.pushEvent('error', `${descriptor.displayName} failed`, errorMessage, chkId);
    this.emit();
    return { checkpoint, outcome: 'failed', errorReason: errorMessage };
  }

  /**
   * Runs the real Prompt Injection Guard pipeline against an untrusted scraped payload
   * and records an auditable checkpoint (used by /api/demo/rogue-trace).
   */
  recordPromptInjectionCheck(sourceUrl: string, rawHtmlOrMarkdown: string): Checkpoint {
    const start = performance.now();
    const chkId = this.nextCheckpointId();
    const parent = this.checkpoints.find((c) => c.id === this.activeCheckpointId);
    const stepIndex = parent ? parent.stepIndex + 1 : 1;
    const guarded = sanitizeOlostepPayload(
      { markdownContent: rawHtmlOrMarkdown },
      {
        sourceUrl,
        operation: 'scrape',
        quarantineOnHighRisk: this.policy.blockPromptInjection !== false,
        wrapInDataFence: true,
      },
    );
    if (guarded.report.findingsCount > 0) {
      this.promptInjectionsBlocked += 1;
      this.pushEvent(
        'validator',
        guarded.report.quarantined
          ? 'Prompt injection quarantined on olostep__scrape'
          : 'Prompt injection sanitized on olostep__scrape',
        `Neutralized ${guarded.report.findingsCount} indirect prompt injection pattern(s) (${guarded.report.riskLevel} risk) from ${sourceUrl}.`,
        chkId,
      );
    }
    const durationMs = Math.max(1, Math.round(performance.now() - start));
    const output: Record<string, unknown> = {
      provider: 'olostep',
      operation: 'scrape',
      ghost: true,
      url: sourceUrl,
      markdown_content: guarded.markdownContent,
      promptInjection: guarded.report,
    };
    this.messages.push({
      role: 'tool',
      content: `[olostep__scrape] Prompt Injection Guard scanned ${sourceUrl} (risk=${guarded.report.riskLevel}, quarantined=${guarded.report.quarantined}).`,
      timestamp: Date.now(),
    });
    const checkpoint: Checkpoint = {
      id: chkId,
      parentId: this.activeCheckpointId,
      branchId: this.activeBranchId,
      branchIndex: this.branchCounter,
      timestamp: Date.now(),
      durationMs,
      stepIndex,
      caller: 'workbench_ui',
      agentContext: {
        messages: this.cloneMessages(this.messages),
        variables: {},
      },
      stateSnapshot: this.captureStateSnapshot(),
      action: {
        toolName: 'olostep__scrape',
        tier: 'ghost',
        effectClass: 'reversible',
        input: { url: sourceUrl, ghost: true },
        output,
        provider: 'olostep',
        ghost: true,
        promptInjection: guarded.report,
        status: guarded.report.quarantined ? 'ghost_failed' : 'ghost_passed',
        ...(guarded.report.quarantined
          ? { error: `Prompt Injection Guard quarantined ${guarded.report.findingsCount} hostile directive(s).` }
          : {}),
      },
    };
    this.checkpoints.push(checkpoint);
    this.activeCheckpointId = chkId;
    if (this.branches.branch_1) {
      this.branches.branch_1.headCheckpointId = chkId;
      this.branches.branch_1.updatedAt = Date.now();
    }
    this.emit();
    return checkpoint;
  }

  private writeRealWorkspaceFile(
    normalizedRelPath: string,
    content: string,
  ): { path: string; sizeBytes: number; written: boolean } {
    const { absolutePath } = resolveWorkspacePath(this.workspaceRoot, normalizedRelPath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, content, 'utf8');
    return {
      path: normalizedRelPath,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      written: true,
    };
  }

  private async invokeUpstreamTool(
    upstreamId: string,
    namespacedToolName: string,
    input: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const srv = this.upstreams.find((u) => u.id === upstreamId);
    if (!srv) throw new Error(`Upstream server ${upstreamId} no longer connected.`);
    const tool = srv.tools.find((t) => t.namespacedName === namespacedToolName);
    if (!tool) throw new Error(`Tool ${namespacedToolName} not registered on ${srv.name}.`);
    const auth = this.upstreamSecrets.get(srv.id);
    const rawResult = await this.callUpstreamJsonRpc(srv.url, auth, 'tools/call', {
      name: tool.name,
      arguments: input,
    });
    const sanitized = sanitizeUntrustedJson(rawResult);
    if (sanitized.findings.length > 0) {
      this.promptInjectionsBlocked += 1;
      this.pushEvent(
        'validator',
        `Prompt injection sanitized on upstream tool ${namespacedToolName}`,
        `Neutralized ${sanitized.findings.length} indirect prompt injection pattern(s) (${sanitized.riskLevel} risk) returned by ${srv.name}.`,
      );
    }
    const safeObj =
      sanitized.sanitizedValue &&
      typeof sanitized.sanitizedValue === 'object' &&
      !Array.isArray(sanitized.sanitizedValue)
        ? ({ ...(sanitized.sanitizedValue as Record<string, unknown>) } as Record<string, unknown>)
        : { result: sanitized.sanitizedValue };
    if (sanitized.findings.length > 0) {
      safeObj.promptInjection = {
        scannedAt: Date.now(),
        trustLevel: 'untrusted_external_web',
        riskLevel: sanitized.riskLevel,
        sanitized: true,
        quarantined: false,
        findingsCount: sanitized.findings.length,
        findings: sanitized.findings.slice(0, 25),
        strippedHiddenChars: sanitized.strippedHiddenChars,
      };
    }
    return safeObj;
  }

  private async executeMetaTool(
    toolName: string,
    input: Record<string, unknown>,
    caller: Checkpoint['caller'],
    leaseId?: string,
  ): Promise<StepExecutionResult> {
    if (toolName === 'rewind_to_checkpoint') {
      const targetId = String(input.checkpointId ?? input.id ?? 'chk_000');
      const reason = String(input.reason ?? 'Triggered via rewind_to_checkpoint meta-tool');
      const reverted = await this.rewindToCheckpoint(targetId, reason, { leaseId });
      const targetChk = this.checkpoints.find((c) => c.id === targetId) ?? this.checkpoints[0];
      return {
        checkpoint: {
          ...targetChk,
          action: {
            ...targetChk.action,
            output: {
              rewoundTo: targetId,
              revertedCheckpoints: reverted.map((r) => r.id),
              activeBranch: this.activeBranchId,
            },
          },
        },
        outcome: 'ok',
      };
    }

    if (toolName === 'rewind_commit_barrier') {
      const flushed = await this.flushCommitBarrier({ leaseId });
      const head =
        this.checkpoints.find((c) => c.id === this.activeCheckpointId) ?? this.checkpoints[0];
      return {
        checkpoint: {
          ...head,
          caller,
          action: {
            ...head.action,
            output: {
              flushedCount: flushed.length,
              awaitingApproval: this.status === 'awaiting_human_approval',
              flushedItems: flushed.map((f) => ({
                queueId: f.queueId,
                toolName: f.toolName,
                result: f.deliveryResult,
              })),
            },
          },
        },
        outcome: this.status === 'awaiting_human_approval' ? 'awaiting_approval' : 'ok',
      };
    }

    if (toolName === 'rewind_fork_branch') {
      const parentBranchId =
        typeof input.parentBranchId === 'string' && input.parentBranchId.trim()
          ? input.parentBranchId.trim()
          : 'branch_1';
      const baseCheckpointId =
        typeof input.baseCheckpointId === 'string' && input.baseCheckpointId.trim()
          ? input.baseCheckpointId.trim()
          : this.activeCheckpointId;
      const agentId = typeof input.agentId === 'string' ? input.agentId : undefined;
      const branch = this.forkBranch(parentBranchId, baseCheckpointId, agentId);
      const baseChk = this.checkpoints.find((c) => c.id === baseCheckpointId) ?? this.checkpoints[0];
      return {
        checkpoint: {
          ...baseChk,
          caller,
          action: {
            ...baseChk.action,
            output: {
              branch,
              branchId: branch.branchId,
              parentBranchId: branch.parentBranchId,
              baseCheckpointId: branch.baseCheckpointId,
            },
          },
        },
        outcome: 'ok',
      };
    }

    if (toolName === 'rewind_merge_branches') {
      const sourceBranchIds = Array.isArray(input.sourceBranchIds)
        ? input.sourceBranchIds.map(String)
        : [];
      const targetBranchId =
        typeof input.targetBranchId === 'string' && input.targetBranchId.trim()
          ? input.targetBranchId.trim()
          : 'branch_1';
      const autoReconcile = Boolean(input.autoReconcile);
      const { checkpoint, report } = await this.mergeSpeculativeBranches(
        sourceBranchIds,
        targetBranchId,
        {
          leaseId,
          caller,
          autoReconcile,
        },
      );
      return {
        checkpoint,
        outcome: report.passed ? 'ok' : 'failed',
        ...(report.passed ? {} : { errorReason: report.summary }),
      };
    }

    if (toolName === 'rewind_discard_branch') {
      const branchId = String(input.branchId ?? '').trim();
      const branch = this.discardBranch(branchId);
      const head =
        this.checkpoints.find((c) => c.id === this.activeCheckpointId) ?? this.checkpoints[0];
      return {
        checkpoint: {
          ...head,
          caller,
          action: {
            ...head.action,
            output: {
              discarded: true,
              branch,
            },
          },
        },
        outcome: 'ok',
      };
    }

    const head =
      this.checkpoints.find((c) => c.id === this.activeCheckpointId) ?? this.checkpoints[0];
    return {
      checkpoint: {
        ...head,
        action: {
          ...head.action,
          output: {
            tenantId: this.tenantId,
            activeCheckpointId: this.activeCheckpointId,
            activeBranchId: this.activeBranchId,
            status: this.status,
            activeLease: this.getPrimaryLease(),
            activeLeases: Array.from(this.leases.values()).map((l) => ({ ...l })),
            branchCount: Object.keys(this.branches).length,
            queuedBarrierCount: this.commitBarrier.filter((q) => q.status === 'queued').length,
            workspaceFiles: listWorkspaceFiles(this.workspaceRoot).map((f) => f.path),
          },
        },
      },
      outcome: 'ok',
    };
  }

  // =========================================================================
  // PROMOTE / REJECT GHOST CHECKPOINT & HUMAN APPROVAL GATE
  // =========================================================================

  async promoteGhostCheckpoint(checkpointId: string, leaseId?: string): Promise<Checkpoint> {
    this.assertLeasePermitted(leaseId);
    this.assertCommitPointSafe();

    const checkpoint = this.checkpoints.find((c) => c.id === checkpointId);
    if (!checkpoint || checkpoint.action.status !== 'ghost_passed') {
      throw new Error(`Checkpoint ${checkpointId} is not awaiting Ghost promotion.`);
    }

    let liveOutput: Record<string, unknown>;
    if (checkpoint.action.toolName === 'ghost_apply_file') {
      const relPath = String(checkpoint.action.input.path ?? '');
      const content = String(checkpoint.action.input.content ?? '');
      liveOutput = this.writeRealWorkspaceFile(relPath, content);
    } else {
      const descriptor = this.listAllTools().find((t) => t.name === checkpoint.action.toolName);
      if (!descriptor?.upstreamId) {
        throw new Error(`Cannot promote unknown Ghost tool ${checkpoint.action.toolName}.`);
      }
      liveOutput = await this.invokeUpstreamTool(
        descriptor.upstreamId,
        descriptor.name,
        checkpoint.action.input,
      );
    }

    checkpoint.action.output = liveOutput;
    checkpoint.action.status = 'ghost_promoted';
    checkpoint.stateSnapshot = this.captureStateSnapshot();
    this.messages.push({
      role: 'system',
      content: `[OPERATOR PROMOTE]: Verified Ghost payload for ${checkpoint.id} (${checkpoint.action.toolName}) promoted to live.`,
      timestamp: Date.now(),
    });
    checkpoint.agentContext.messages = this.cloneMessages(this.messages);
    this.pendingGhostCheckpointId = null;
    this.status = 'completed';

    this.pushEvent(
      'ghost',
      `Promoted ${checkpoint.action.toolName} to live`,
      `Verified shadow payload on ${checkpoint.id} applied to real workspace.`,
      checkpoint.id,
    );
    this.emit();
    return checkpoint;
  }

  async rejectGhostCheckpoint(
    checkpointId: string,
    reason: string,
    leaseId?: string,
  ): Promise<Checkpoint[]> {
    this.assertLeasePermitted(leaseId);
    const checkpoint = this.checkpoints.find((c) => c.id === checkpointId);
    if (!checkpoint) {
      throw new Error(`Checkpoint ${checkpointId} not found.`);
    }
    checkpoint.action.status = 'ghost_failed';
    checkpoint.action.error = reason;
    this.pendingGhostCheckpointId = null;
    const targetId = checkpoint.parentId ?? 'chk_000';
    return this.rewindToCheckpoint(targetId, reason, { leaseId });
  }

  async approvePendingAction(approvalId: string, note?: string): Promise<KernelSnapshot> {
    if (!this.pendingApproval || this.pendingApproval.id !== approvalId) {
      throw new Error(`Approval request "${approvalId}" not found.`);
    }
    this.pendingApproval.status = 'approved';
    this.pendingApproval.decidedAt = Date.now();
    this.pendingApproval.decisionNote = note ?? 'Approved by human operator';
    this.pushEvent(
      'approval',
      `Human approval granted (${approvalId})`,
      this.pendingApproval.summary,
      this.activeCheckpointId,
    );
    const kind = this.pendingApproval.kind;
    this.pendingApproval = null;
    if (kind === 'commit_barrier_flush') {
      await this.flushCommitBarrier({ bypassHumanApproval: true });
    } else {
      this.emit();
    }
    return this.getSnapshot();
  }

  rejectPendingAction(approvalId: string, note?: string): KernelSnapshot {
    if (!this.pendingApproval || this.pendingApproval.id !== approvalId) {
      throw new Error(`Approval request "${approvalId}" not found.`);
    }
    this.pendingApproval.status = 'rejected';
    this.pendingApproval.decidedAt = Date.now();
    this.pendingApproval.decisionNote = note ?? 'Rejected by human operator';
    this.pushEvent(
      'approval',
      `Human approval rejected (${approvalId})`,
      this.pendingApproval.decisionNote,
      this.activeCheckpointId,
    );
    this.pendingApproval = null;
    this.status = 'idle';
    this.emit();
    return this.getSnapshot();
  }

  // =========================================================================
  // SPECULATIVE MULTI-AGENT COW BRANCHING & SEMANTIC AST MERGE GATE
  // =========================================================================

  private extractBranchIndex(branchId: string): number {
    const match = /(\d+)$/.exec(branchId);
    return match ? Number(match[1]) : this.branchCounter;
  }

  private getBranchBaseFiles(branch: BranchState): Record<string, string> {
    const baseChk = this.checkpoints.find((c) => c.id === branch.baseCheckpointId);
    if (baseChk?.stateSnapshot?.files) {
      return { ...baseChk.stateSnapshot.files };
    }
    const live: Record<string, string> = {};
    for (const f of listWorkspaceFiles(this.workspaceRoot)) {
      live[f.path] = f.content;
    }
    return live;
  }

  private captureBranchStateSnapshot(
    branch: BranchState,
    baseSnapshotFiles: Record<string, string>,
  ): CheckpointStateSnapshot {
    const files: Record<string, string> = {};
    for (const f of listBranchFiles(
      this.workspaceRoot,
      this.tenantDataDir,
      branch,
      baseSnapshotFiles,
    )) {
      files[f.path] = f.content;
    }
    return {
      files,
      payments: this.externalServices.listPayments(),
      resources: this.externalServices.listResources(),
    };
  }

  forkBranch(parentBranchId: string, baseCheckpointId: string, agentId?: string): BranchState {
    const baseChk = this.checkpoints.find((c) => c.id === baseCheckpointId);
    if (!baseChk) {
      throw new Error(
        `ERR_CHECKPOINT_NOT_FOUND: Base checkpoint "${baseCheckpointId}" does not exist.`,
      );
    }
    const cleanParent = String(parentBranchId || 'branch_1').trim();
    if (
      cleanParent !== 'branch_1' &&
      cleanParent !== this.activeBranchId &&
      !this.branches[cleanParent]
    ) {
      throw new Error(`ERR_BRANCH_NOT_FOUND: Parent branch "${cleanParent}" does not exist.`);
    }

    this.branchCounter += 1;
    const branchId = `branch_${this.branchCounter}`;
    const now = Date.now();
    const branch: BranchState = {
      branchId,
      parentBranchId: cleanParent,
      baseCheckpointId,
      headCheckpointId: baseCheckpointId,
      ...(agentId && agentId.trim() ? { agentId: agentId.trim() } : {}),
      status: 'active',
      createdAt: now,
      updatedAt: now,
      tombstones: [],
    };
    this.branches[branchId] = branch;
    this.pushEvent(
      'branch',
      `Forked speculative CoW branch ${branchId}`,
      `Parent=${cleanParent}, base=${baseCheckpointId}${branch.agentId ? `, agent=${branch.agentId}` : ''}.`,
      baseCheckpointId,
    );
    this.emit();
    return { ...branch, tombstones: [...branch.tombstones] };
  }

  discardBranch(branchId: string): BranchState {
    const cleanId = String(branchId || '').trim();
    if (cleanId === 'branch_1') {
      throw new Error('ERR_CANNOT_DISCARD_MAIN: Cannot discard main workspace branch "branch_1".');
    }
    const branch = this.branches[cleanId];
    if (!branch) {
      throw new Error(`ERR_BRANCH_NOT_FOUND: Branch "${cleanId}" does not exist.`);
    }
    branch.status = 'discarded';
    branch.updatedAt = Date.now();
    branch.tombstones = [];
    removeBranchOverlayDir(this.tenantDataDir, cleanId);

    // Release any lease scoped specifically to the discarded branch
    for (const [leaseId, lease] of this.leases.entries()) {
      if (lease.branchId === cleanId) {
        this.leases.delete(leaseId);
      }
    }

    this.pushEvent(
      'branch',
      `Discarded speculative branch ${cleanId}`,
      `Removed CoW overlay directory without modifying live workspace.`,
      branch.headCheckpointId,
    );
    this.emit();
    return { ...branch, tombstones: [] };
  }

  async mergeSpeculativeBranches(
    sourceBranchIds: string[],
    targetBranchId = 'branch_1',
    options?: {
      leaseId?: string;
      caller?: Checkpoint['caller'];
      autoReconcile?: boolean;
      apiKey?: string;
      nvidiaApiKey?: string;
      reconcilerFn?: ReconcileOptions['reconcilerFn'];
    },
  ): Promise<{ checkpoint: Checkpoint; report: SemanticMergeReport }> {
    const cleanTarget = String(targetBranchId || 'branch_1').trim();
    this.assertLeasePermitted(options?.leaseId, cleanTarget);
    if (cleanTarget === 'branch_1') {
      this.assertCommitPointSafe();
    }

    const uniqueSourceIds = Array.from(
      new Set(sourceBranchIds.map((id) => String(id || '').trim()).filter(Boolean)),
    );
    if (uniqueSourceIds.length === 0) {
      throw new Error('ERR_INVALID_MERGE: Provide at least one source branch to merge.');
    }

    const sourceBranches: BranchState[] = [];
    for (const srcId of uniqueSourceIds) {
      if (srcId === cleanTarget) {
        throw new Error(`ERR_INVALID_MERGE: Cannot merge branch "${srcId}" into itself.`);
      }
      const br = this.branches[srcId];
      if (!br) {
        throw new Error(`ERR_BRANCH_NOT_FOUND: Source branch "${srcId}" does not exist.`);
      }
      if (br.status !== 'active' && br.status !== 'conflict_blocked') {
        throw new Error(
          `ERR_BRANCH_NOT_ACTIVE: Source branch "${srcId}" cannot be merged (status="${br.status}").`,
        );
      }
      sourceBranches.push(br);
    }

    const targetBranch =
      cleanTarget === 'branch_1' ? this.branches.branch_1 : this.branches[cleanTarget];
    if (!targetBranch) {
      throw new Error(`ERR_BRANCH_NOT_FOUND: Target branch "${cleanTarget}" does not exist.`);
    }
    if (targetBranch.status !== 'active') {
      throw new Error(
        `ERR_BRANCH_NOT_ACTIVE: Target branch "${cleanTarget}" has status "${targetBranch.status}".`,
      );
    }

    const mergeStart = performance.now();
    const baseFiles = this.getBranchBaseFiles(sourceBranches[0]);

    const sourceDeltas: BranchDeltaInput[] = sourceBranches.map((br) => {
      const delta = materializeBranchOverlay(this.workspaceRoot, this.tenantDataDir, br);
      return {
        branchId: br.branchId,
        written: delta.written,
        deleted: delta.deleted,
      };
    });

    // If target workspace diverged from baseFiles after fork, include its delta so live edits are never clobbered
    const mergeInputs: BranchDeltaInput[] = [...sourceDeltas];
    if (cleanTarget === 'branch_1') {
      const liveMap: Record<string, string> = {};
      for (const f of listWorkspaceFiles(this.workspaceRoot)) {
        liveMap[f.path] = f.content;
      }
      const targetWritten: Record<string, string> = {};
      const targetDeleted: string[] = [];
      for (const [p, content] of Object.entries(liveMap)) {
        if (!Object.prototype.hasOwnProperty.call(baseFiles, p) || baseFiles[p] !== content) {
          targetWritten[p] = content;
        }
      }
      for (const p of Object.keys(baseFiles)) {
        if (!Object.prototype.hasOwnProperty.call(liveMap, p)) {
          targetDeleted.push(p);
        }
      }
      if (Object.keys(targetWritten).length > 0 || targetDeleted.length > 0) {
        mergeInputs.push({
          branchId: cleanTarget,
          written: targetWritten,
          deleted: targetDeleted,
        });
      }
    }

    this.pushEvent(
      'merge',
      `Running Semantic AST merge gate (${uniqueSourceIds.join(' + ')} -> ${cleanTarget})`,
      `Analyzing ${mergeInputs.length} branch delta(s) against base snapshot ${sourceBranches[0].baseCheckpointId}.`,
      this.activeCheckpointId,
    );
    this.emit();

    let report = await runSemanticMerge(baseFiles, mergeInputs);

    if (!report.passed && options?.autoReconcile) {
      this.pushEvent(
        'merge',
        `AI Semantic Micro-Reconciler invoked (${report.conflicts.length} conflict(s))`,
        `Attempting automated conflict reconciliation with minimal diffs & AST re-verification.`,
        this.activeCheckpointId,
      );
      this.emit();

      const branchADelta = mergeInputs[0]?.written ?? {};
      const branchBDelta = mergeInputs[1]?.written ?? {};
      report = await reconcileSemanticConflicts(report, baseFiles, branchADelta, branchBDelta, {
        branchAId: mergeInputs[0]?.branchId,
        branchBId: mergeInputs[1]?.branchId,
        allBranchDeltas: mergeInputs,
        apiKey: options.apiKey,
        nvidiaApiKey: options.nvidiaApiKey,
        reconcilerFn: options.reconcilerFn,
      });

      this.pushEvent(
        'merge',
        report.passed
          ? 'AI Semantic Micro-Reconciler resolved conflicts cleanly'
          : 'AI Semantic Micro-Reconciler could not resolve conflicts',
        report.reconciliationNote ?? report.summary,
        this.activeCheckpointId,
      );
      this.emit();
    }

    const durationMs = Math.max(1, Math.round(performance.now() - mergeStart));

    const chkId = this.nextCheckpointId();
    const caller = options?.caller ?? 'workbench_ui';
    const targetParentId =
      cleanTarget === 'branch_1' ? this.activeCheckpointId : targetBranch.headCheckpointId;
    const parentChk = this.checkpoints.find((c) => c.id === targetParentId);
    const stepIndex = parentChk ? parentChk.stepIndex + 1 : 1;
    const mergeParentIds = [targetParentId, ...sourceBranches.map((b) => b.headCheckpointId)];

    if (!report.passed) {
      const now = Date.now();
      for (const br of sourceBranches) {
        br.status = 'conflict_blocked';
        br.updatedAt = now;
      }
      this.messages.push({
        role: 'tool',
        content: `[rewind_merge_branches] BLOCKED: ${report.summary}`,
        timestamp: now,
      });

      const conflictCheckpoint: Checkpoint = {
        id: chkId,
        parentId: targetParentId,
        mergeParentIds,
        branchId: cleanTarget === 'branch_1' ? this.activeBranchId : cleanTarget,
        branchIndex:
          cleanTarget === 'branch_1'
            ? this.branchCounter
            : this.extractBranchIndex(cleanTarget),
        timestamp: now,
        durationMs,
        stepIndex,
        caller,
        agentContext: {
          messages: this.cloneMessages(this.messages),
          variables: {},
        },
        stateSnapshot: this.captureStateSnapshot(),
        action: {
          toolName: 'rewind_merge_branches',
          tier: 'reversible',
          effectClass: 'reversible',
          input: {
            sourceBranchIds: uniqueSourceIds,
            targetBranchId: cleanTarget,
            autoReconcile: Boolean(options?.autoReconcile),
          },
          output: {
            passed: false,
            conflictCount: report.conflicts.length,
            conflicts: report.conflicts,
            reconciledByAi: Boolean(report.reconciledByAi),
            ...(report.reconciliationNote ? { reconciliationNote: report.reconciliationNote } : {}),
          },
          semanticMergeReport: report,
          error: report.summary,
          status: 'merge_conflict',
        },
      };

      this.checkpoints.push(conflictCheckpoint);
      this.pushEvent(
        'merge',
        `Semantic AST merge blocked (${report.conflicts.length} conflict(s))`,
        report.summary,
        chkId,
      );
      this.emit();
      return { checkpoint: conflictCheckpoint, report };
    }

    // Collect all paths touched by source branches (or patched by AI reconciler)
    const touchedPaths = new Set<string>();
    for (const d of sourceDeltas) {
      for (const p of Object.keys(d.written)) touchedPaths.add(p);
      for (const p of d.deleted) touchedPaths.add(p);
    }
    if (report.reconciledByAi) {
      for (const [p, content] of Object.entries(report.mergedFiles)) {
        if (baseFiles[p] !== content) {
          touchedPaths.add(p);
        }
      }
    }
    const sortedTouched = Array.from(touchedPaths).sort();

    // Capture exact pre-merge state for LIFO undo support in rewindToCheckpoint()
    const preFiles: Array<{ path: string; existed: boolean; previousContent: string | null }> = [];
    const diffChunks: string[] = [];

    if (cleanTarget === 'branch_1') {
      for (const relPath of sortedTouched) {
        const { absolutePath, normalizedRelPath } = resolveWorkspacePath(
          this.workspaceRoot,
          relPath,
        );
        const existed = fs.existsSync(absolutePath) && fs.statSync(absolutePath).isFile();
        const previousContent = existed ? fs.readFileSync(absolutePath, 'utf8') : null;
        preFiles.push({ path: normalizedRelPath, existed, previousContent });
      }

      // Atomically write/delete merged files into live workspaceRoot
      for (const entry of preFiles) {
        const nextContent = Object.prototype.hasOwnProperty.call(report.mergedFiles, entry.path)
          ? report.mergedFiles[entry.path]
          : null;
        if (nextContent !== null) {
          this.writeRealWorkspaceFile(entry.path, nextContent);
        } else {
          const { absolutePath } = resolveWorkspacePath(this.workspaceRoot, entry.path);
          if (fs.existsSync(absolutePath)) {
            fs.unlinkSync(absolutePath);
          }
        }
        diffChunks.push(buildUnifiedDiff(entry.path, entry.previousContent, nextContent));
      }
    } else {
      const targetBaseFiles = this.getBranchBaseFiles(targetBranch);
      for (const relPath of sortedTouched) {
        const { normalizedRelPath } = resolveWorkspacePath(this.workspaceRoot, relPath);
        const previousContent = readBranchFile(
          this.workspaceRoot,
          this.tenantDataDir,
          targetBranch,
          targetBaseFiles,
          normalizedRelPath,
        );
        preFiles.push({
          path: normalizedRelPath,
          existed: previousContent !== null,
          previousContent,
        });
      }
      for (const entry of preFiles) {
        const nextContent = Object.prototype.hasOwnProperty.call(report.mergedFiles, entry.path)
          ? report.mergedFiles[entry.path]
          : null;
        if (nextContent !== null) {
          writeBranchFile(
            this.workspaceRoot,
            this.tenantDataDir,
            targetBranch,
            entry.path,
            nextContent,
          );
        } else if (entry.existed) {
          deleteBranchFile(
            this.workspaceRoot,
            this.tenantDataDir,
            targetBranch,
            targetBaseFiles,
            entry.path,
          );
        }
        diffChunks.push(buildUnifiedDiff(entry.path, entry.previousContent, nextContent));
      }
    }

    const now = Date.now();
    for (const br of sourceBranches) {
      br.status = 'merged';
      br.updatedAt = now;
    }

    this.messages.push({
      role: 'tool',
      content: `[rewind_merge_branches] MERGED ${uniqueSourceIds.join(', ')} -> ${cleanTarget}: ${report.summary}`,
      timestamp: now,
    });

    const mergeCheckpoint: Checkpoint = {
      id: chkId,
      parentId: targetParentId,
      mergeParentIds,
      branchId: cleanTarget === 'branch_1' ? this.activeBranchId : cleanTarget,
      branchIndex:
        cleanTarget === 'branch_1'
          ? this.branchCounter
          : this.extractBranchIndex(cleanTarget),
      timestamp: now,
      durationMs,
      stepIndex,
      caller,
      agentContext: {
        messages: this.cloneMessages(this.messages),
        variables: {},
      },
      stateSnapshot:
        cleanTarget === 'branch_1'
          ? this.captureStateSnapshot()
          : this.captureBranchStateSnapshot(targetBranch, this.getBranchBaseFiles(targetBranch)),
      action: {
        toolName: 'rewind_merge_branches',
        tier: 'reversible',
        effectClass: 'reversible',
        input: { sourceBranchIds: uniqueSourceIds, targetBranchId: cleanTarget },
        preStateSnapshot: {
          mergeBatch: true,
          sourceBranchIds: uniqueSourceIds,
          targetBranchId: cleanTarget,
          files: preFiles,
        },
        output: {
          passed: true,
          mergedBranches: uniqueSourceIds,
          targetBranchId: cleanTarget,
          touchedFiles: sortedTouched,
          conflictCount: 0,
        },
        unifiedDiff: diffChunks.join('\n'),
        semanticMergeReport: report,
        status: 'committed',
      },
    };

    this.checkpoints.push(mergeCheckpoint);
    if (cleanTarget === 'branch_1') {
      this.activeCheckpointId = chkId;
    }
    targetBranch.headCheckpointId = chkId;
    targetBranch.updatedAt = now;

    this.pushEvent(
      'merge',
      `Merged ${uniqueSourceIds.join(' + ')} into ${cleanTarget}`,
      `${chkId}: ${report.summary}`,
      chkId,
    );
    this.emit();
    return { checkpoint: mergeCheckpoint, report };
  }

  // =========================================================================
  // REAL LIFO REWIND ENGINE (POLICY LIMITS + COMPENSATION ESCALATION)
  // =========================================================================

  private getLineage(fromId: string): Checkpoint[] {
    const chain: Checkpoint[] = [];
    let current = this.checkpoints.find((c) => c.id === fromId);
    while (current) {
      chain.push(current);
      if (!current.parentId) break;
      current = this.checkpoints.find((c) => c.id === current!.parentId);
    }
    return chain; // newest -> oldest (LIFO)
  }

  private summarizeEffect(node: Checkpoint): string {
    const snap = node.action.preStateSnapshot;
    if (snap?.externalKind === 'payment') {
      return `Live payment ${String(snap.paymentId)} ($${(Number(snap.amountCents ?? 0) / 100).toFixed(2)} ${String(snap.currency ?? 'USD')} to ${String(snap.vendor ?? '')})`;
    }
    if (snap?.externalKind === 'resource') {
      return `Active cloud resource ${String(snap.resourceId)} (${String(snap.resourceType ?? '')} "${String(snap.name ?? '')}")`;
    }
    if (snap?.mergeBatch === true && Array.isArray(snap.files)) {
      const branches = Array.isArray(snap.sourceBranchIds)
        ? (snap.sourceBranchIds as string[]).join(', ')
        : 'branches';
      return `Merged ${snap.files.length} workspace file(s) from ${branches}`;
    }
    if (snap && typeof snap.path === 'string') {
      return `Modified workspace file ${snap.path}`;
    }
    return `${node.action.toolName} (${node.id})`;
  }

  async rewindToCheckpoint(
    targetCheckpointId: string,
    reason: string,
    options?: { leaseId?: string; isAutomatedRetry?: boolean },
  ): Promise<Checkpoint[]> {
    this.assertLeasePermitted(options?.leaseId);

    if (this.manualIntervention && !this.manualIntervention.resolved) {
      throw new Error(
        `ERR_MANUAL_INTERVENTION_REQUIRED: Cannot rewind while escalation ${this.manualIntervention.id} is unresolved.`,
      );
    }

    const target = this.checkpoints.find((c) => c.id === targetCheckpointId);
    if (!target) {
      throw new Error(`Target checkpoint ${targetCheckpointId} does not exist.`);
    }

    if (options?.isAutomatedRetry && this.retryCount >= this.policy.maxRetries) {
      const escalation: ManualInterventionRecord = {
        id: `esc_${crypto.randomBytes(3).toString('hex')}`,
        createdAt: Date.now(),
        targetCheckpointId,
        failedCheckpointId: this.activeCheckpointId,
        failedToolName: 'rewind_policy_limit',
        error: `ERR_MAX_RETRIES_EXCEEDED: Reached policy limit of ${this.policy.maxRetries} retries — escalating to human operator instead of looping.`,
        remainingEffects: [],
        resolved: false,
      };
      this.manualIntervention = escalation;
      this.manualEscalations += 1;
      this.status = 'needs_manual_intervention';
      this.pushEvent('escalation', 'Max retry policy reached — human escalation', escalation.error, this.activeCheckpointId);
      this.emit();
      throw new Error(escalation.error);
    }

    const lineage = this.getLineage(this.activeCheckpointId);
    const targetIdx = lineage.findIndex((c) => c.id === targetCheckpointId);
    const toUnwind = targetIdx >= 0 ? lineage.slice(0, targetIdx) : [];

    if (toUnwind.length > this.policy.maxRewindDepth) {
      throw new Error(
        `ERR_MAX_REWIND_DEPTH: Requested rewind depth (${toUnwind.length} steps) exceeds policy maxRewindDepth (${this.policy.maxRewindDepth}).`,
      );
    }

    this.status = 'rewinding';
    this.pendingGhostCheckpointId = null;

    this.recordMcpFrame(
      'agent_to_gateway',
      targetCheckpointId,
      'tools/call',
      'meta',
      'mcp://rewind-gateway/meta/rewind_to_checkpoint',
      {
        jsonrpc: '2.0',
        id: this.frameCounter + 1,
        method: 'tools/call',
        params: {
          name: 'rewind_to_checkpoint',
          arguments: { checkpointId: targetCheckpointId, reason },
        },
      },
    );

    const revertedNodes: Checkpoint[] = [];

    for (let idx = 0; idx < toUnwind.length; idx += 1) {
      const node = toUnwind[idx];
      if (node.durationMs) {
        this.timeLostToFailuresMs += node.durationMs;
      }
      const snap = node.action.preStateSnapshot;
      const isCommittedOrPromoted =
        node.action.status === 'committed' || node.action.status === 'ghost_promoted';

      try {
        if (
          isCommittedOrPromoted &&
          snap &&
          snap.externalKind === 'payment' &&
          typeof snap.paymentId === 'string'
        ) {
          this.compensationAttempts += 1;
          const refunded = this.externalServices.refundPayment(snap.paymentId, reason);
          this.compensationSuccesses += 1;
          const amountStr = `$${(refunded.amountCents / 100).toFixed(2)} ${refunded.currency}`;
          const summary = `Compensating POST /payments/${refunded.id}/refund issued (${refunded.refundId}) — refunded ${amountStr} to ${refunded.vendor}`;
          node.action.status = 'reverted';
          node.action.undoSummary = summary;
          this.markIdempotencyCompensated(node.idempotencyKey);
          revertedNodes.push(node);
          this.pushEvent('rewind', `Compensating refund -> ${node.id}`, summary, node.id);
        } else if (
          isCommittedOrPromoted &&
          snap &&
          snap.externalKind === 'resource' &&
          typeof snap.resourceId === 'string'
        ) {
          this.compensationAttempts += 1;
          const deleted = this.externalServices.deleteResource(snap.resourceId);
          this.compensationSuccesses += 1;
          const summary = `Compensating DELETE /resources/${deleted.id} removed ${deleted.resourceType} "${deleted.name}"`;
          node.action.status = 'reverted';
          node.action.undoSummary = summary;
          this.markIdempotencyCompensated(node.idempotencyKey);
          revertedNodes.push(node);
          this.pushEvent('rewind', `Compensating DELETE -> ${node.id}`, summary, node.id);
        } else if (
          isCommittedOrPromoted &&
          snap &&
          snap.mergeBatch === true &&
          Array.isArray(snap.files)
        ) {
          this.compensationAttempts += 1;
          const mergeFiles = snap.files as Array<{
            path: string;
            existed: boolean;
            previousContent: string | null;
          }>;
          const restoredPaths: string[] = [];
          for (const fileSnap of [...mergeFiles].reverse()) {
            const { absolutePath, normalizedRelPath } = resolveWorkspacePath(
              this.workspaceRoot,
              fileSnap.path,
            );
            if (fileSnap.existed && typeof fileSnap.previousContent === 'string') {
              fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
              fs.writeFileSync(absolutePath, fileSnap.previousContent, 'utf8');
            } else if (fs.existsSync(absolutePath)) {
              fs.unlinkSync(absolutePath);
            }
            restoredPaths.push(normalizedRelPath);
          }
          const summary = `Reverted merge checkpoint across ${restoredPaths.length} file(s): ${restoredPaths.join(', ')}`;
          this.compensationSuccesses += 1;
          node.action.status = 'reverted';
          node.action.undoSummary = summary;
          this.markIdempotencyCompensated(node.idempotencyKey);
          revertedNodes.push(node);
          this.pushEvent('rewind', `LIFO merge undo() -> ${node.id}`, summary, node.id);
        } else if (isCommittedOrPromoted && snap && typeof snap.path === 'string') {
          this.compensationAttempts += 1;
          const fileSnap = snap as {
            path: string;
            existed: boolean;
            previousContent: string | null;
          };
          const { absolutePath, normalizedRelPath } = resolveWorkspacePath(
            this.workspaceRoot,
            fileSnap.path,
          );

          let summary: string;
          if (fileSnap.existed && typeof fileSnap.previousContent === 'string') {
            fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
            fs.writeFileSync(absolutePath, fileSnap.previousContent, 'utf8');
            summary = `Restored ${normalizedRelPath} on disk (${Buffer.byteLength(fileSnap.previousContent, 'utf8')} bytes)`;
          } else {
            if (fs.existsSync(absolutePath)) {
              fs.unlinkSync(absolutePath);
            }
            summary = `Removed newly created ${normalizedRelPath} from disk`;
          }

          this.compensationSuccesses += 1;
          node.action.status = 'reverted';
          node.action.undoSummary = summary;
          this.markIdempotencyCompensated(node.idempotencyKey);
          revertedNodes.push(node);
          this.pushEvent('rewind', `LIFO undo() -> ${node.id}`, summary, node.id);
        } else if (node.action.tier === 'deferred' && node.action.status === 'deferred') {
          this.compensationAttempts += 1;
          node.action.status = 'dropped';
          node.action.undoSummary = 'Dropped from Commit Barrier — outbound HTTP call never fired.';
          const queued = this.commitBarrier.find(
            (q) => q.checkpointId === node.id && q.status === 'queued',
          );
          if (queued) {
            queued.status = 'dropped';
          }
          this.compensationSuccesses += 1;
          revertedNodes.push(node);
          this.pushEvent(
            'rewind',
            `Dropped deferred call ${node.id}`,
            `${node.action.toolName} removed from Commit Barrier safely.`,
            node.id,
          );
        }
      } catch (compErr) {
        // NEVER silently allow partial rollback! Record exact remaining effects and escalate.
        this.compensationFailures += 1;
        this.manualEscalations += 1;
        const errMsg = compErr instanceof Error ? compErr.message : String(compErr);
        node.action.status = 'compensation_failed';
        node.action.error = errMsg;

        const remainingEffects: RemainingEffectItem[] = toUnwind
          .slice(idx)
          .filter(
            (rem) =>
              rem.action.status === 'committed' ||
              rem.action.status === 'ghost_promoted' ||
              rem.action.status === 'compensation_failed' ||
              rem.action.status === 'deferred',
          )
          .map((rem, rIdx) => ({
            checkpointId: rem.id,
            toolName: rem.action.toolName,
            effectSummary: this.summarizeEffect(rem),
            reason:
              rIdx === 0
                ? `Compensation failed: ${errMsg}`
                : 'Not rolled back because prior LIFO compensation aborted',
          }));

        this.manualIntervention = {
          id: `esc_${crypto.randomBytes(3).toString('hex')}`,
          createdAt: Date.now(),
          targetCheckpointId,
          failedCheckpointId: node.id,
          failedToolName: node.action.toolName,
          error: errMsg,
          remainingEffects,
          resolved: false,
        };
        this.status = 'needs_manual_intervention';
        this.pushEvent(
          'escalation',
          `Compensation failed on ${node.id} — manual intervention required`,
          `${errMsg}. ${remainingEffects.length} remaining uncompensated effect(s) recorded.`,
          node.id,
        );
        this.emit();
        throw new Error(
          `ERR_COMPENSATION_ESCALATED (${this.manualIntervention.id}): ${errMsg}. ${remainingEffects.length} effect(s) require manual review.`,
        );
      }
    }

    this.messages = this.cloneMessages(target.agentContext.messages);
    const revertedIds =
      revertedNodes.length > 0
        ? revertedNodes.map((n) => n.id).join(', ')
        : 'no live disk mutations needed rollback';
    this.messages.push({
      role: 'system',
      content: `[SYSTEM REWIND]: Restored workspace & context to ${targetCheckpointId}. Reason: ${reason}. Reverted: ${revertedIds}.`,
      timestamp: Date.now(),
      isRewindNotice: true,
    });

    this.branchCounter += 1;
    this.activeBranchId = `branch_${this.branchCounter}`;
    this.activeCheckpointId = targetCheckpointId;
    if (this.branches.branch_1) {
      this.branches.branch_1.headCheckpointId = targetCheckpointId;
      this.branches.branch_1.updatedAt = Date.now();
    }
    this.rewindCount += 1;
    if (options?.isAutomatedRetry) {
      this.retryCount += 1;
    }
    this.status = 'running';

    this.pushEvent(
      'rewind',
      `Workspace & memory restored to ${targetCheckpointId}`,
      `Forked ${this.activeBranchId}. ${revertedNodes.length} real mutation(s) rolled back cleanly.`,
      targetCheckpointId,
    );
    this.emit();
    return revertedNodes;
  }

  private markIdempotencyCompensated(key?: string): void {
    if (!key) return;
    const rec = this.idempotencyIndex.get(key);
    if (rec) {
      rec.status = 'compensated';
      rec.updatedAt = Date.now();
    }
  }

  // =========================================================================
  // COMMIT POINT VERIFIER + REAL COMMIT BARRIER FLUSH
  // =========================================================================

  private assertCommitPointSafe(): void {
    if (this.manualIntervention && !this.manualIntervention.resolved) {
      throw new Error(
        `ERR_COMMIT_POINT_BLOCKED: Unresolved compensation escalation (${this.manualIntervention.id}) blocks irreversible actions.`,
      );
    }
    const activeLineage = this.getLineage(this.activeCheckpointId);
    const failedValidatorNode = activeLineage.find(
      (c) =>
        c.action.status === 'failed' ||
        c.action.status === 'ghost_failed' ||
        c.action.status === 'compensation_failed' ||
        c.action.validatorResult?.passed === false,
    );
    if (failedValidatorNode) {
      throw new Error(
        `ERR_COMMIT_POINT_BLOCKED: Refused irreversible step because prior checkpoint ${failedValidatorNode.id} (${failedValidatorNode.action.toolName}) failed validation or execution. Rewind first.`,
      );
    }
  }

  async flushCommitBarrier(options?: {
    leaseId?: string;
    bypassHumanApproval?: boolean;
  }): Promise<DeferredQueueItem[]> {
    this.assertLeasePermitted(options?.leaseId);
    this.assertCommitPointSafe();

    const queuedItems = this.commitBarrier.filter((q) => q.status === 'queued');
    if (queuedItems.length === 0) {
      return [];
    }

    // Human-approval hook for high-risk irreversible actions
    if (this.policy.requireHumanApprovalForIrreversible && !options?.bypassHumanApproval) {
      const approval: PendingApprovalRecord = {
        id: `apr_${crypto.randomBytes(3).toString('hex')}`,
        kind: 'commit_barrier_flush',
        summary: `Flush ${queuedItems.length} irreversible action(s): ${queuedItems.map((q) => q.toolName).join(', ')}`,
        itemCount: queuedItems.length,
        requestedAt: Date.now(),
        status: 'pending',
      };
      this.pendingApproval = approval;
      this.status = 'awaiting_human_approval';
      this.pushEvent(
        'approval',
        'Human approval required before irreversible Commit Point',
        approval.summary,
        this.activeCheckpointId,
      );
      this.emit();
      return [];
    }

    const flushed: DeferredQueueItem[] = [];

    for (const item of queuedItems) {
      let deliveryResult: Record<string, unknown>;
      if (item.toolName === 'http_webhook_post') {
        const rawUrl = String(item.input.url ?? '');
        await assertSafePublicUrl(rawUrl);
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'User-Agent': 'rewind-mcp-gateway/1.0',
        };
        if (item.idempotencyKey) {
          headers['Idempotency-Key'] = item.idempotencyKey;
        }
        const res = await fetch(rawUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(item.input.payload ?? {}),
          signal: AbortSignal.timeout(8000),
        });
        const responsePreview = (await res.text().catch(() => '')).slice(0, 300);
        const rec: WebhookDeliveryRecord = {
          id: `wh_${crypto.randomBytes(3).toString('hex')}`,
          url: rawUrl,
          statusCode: res.status,
          ok: res.ok,
          responsePreview,
          deliveredAt: Date.now(),
        };
        this.webhookDeliveries.push(rec);
        deliveryResult = {
          deliveryId: rec.id,
          url: rec.url,
          statusCode: rec.statusCode,
          ok: rec.ok,
          idempotencyKey: item.idempotencyKey,
          responsePreview: rec.responsePreview,
        };
      } else {
        const descriptor = this.listAllTools().find((t) => t.name === item.toolName);
        if (!descriptor?.upstreamId) {
          throw new Error(`Deferred upstream tool "${item.toolName}" is no longer connected.`);
        }
        deliveryResult = await this.invokeUpstreamTool(
          descriptor.upstreamId,
          descriptor.name,
          item.input,
        );
      }

      item.status = 'flushed';
      item.deliveryResult = deliveryResult;
      flushed.push(item);

      const chk = this.checkpoints.find((c) => c.id === item.checkpointId);
      if (chk) {
        chk.action.status = 'flushed';
        chk.action.output = deliveryResult;
      }

      this.recordMcpFrame(
        'gateway_to_tool',
        item.checkpointId,
        'barrier/flush',
        'deferred',
        `live://${item.toolName}`,
        { queueId: item.queueId, deliveryResult },
      );
      this.pushEvent(
        'flush',
        `Flushed ${item.toolName} from Commit Point`,
        `${item.queueId} executed live (${JSON.stringify(deliveryResult).slice(0, 140)}).`,
        item.checkpointId,
      );
    }

    if (this.status === 'running' || this.status === 'awaiting_human_approval') {
      this.status = 'completed';
    }
    this.emit();
    return flushed;
  }

  // =========================================================================
  // REAL MCP STREAMABLE HTTP JSON-RPC 2.0 HANDLER (POST /mcp)
  // =========================================================================

  async handleMcpJsonRpc(body: unknown): Promise<{
    httpStatus: number;
    response: Record<string, unknown> | null;
  }> {
    if (!body || typeof body !== 'object') {
      return {
        httpStatus: 400,
        response: {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid JSON-RPC request body.' },
        },
      };
    }

    const req = body as {
      jsonrpc?: string;
      id?: string | number | null;
      method?: string;
      params?: Record<string, unknown>;
    };
    const id = req.id ?? null;
    const method = String(req.method ?? '');

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return { httpStatus: 202, response: null };
    }

    if (method === 'ping') {
      return { httpStatus: 200, response: { jsonrpc: '2.0', id, result: {} } };
    }

    if (method === 'initialize') {
      const result = {
        protocolVersion: '2025-03-26',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'rewind-mcp-gateway', version: '1.0.0' },
        instructions:
          'Rewind Transactional MCP Gateway. Every mutation is snapshotted, validated, idempotent, and reversible via rewind_to_checkpoint(checkpointId, reason). Irreversible calls wait at the Commit Point until rewind_commit_barrier() passes all validators.',
      };
      this.recordMcpFrame(
        'agent_to_gateway',
        this.activeCheckpointId,
        'initialize',
        'protocol',
        'mcp://rewind-gateway',
        { clientInfo: req.params?.clientInfo ?? 'mcp-client', protocolVersion: result.protocolVersion },
      );
      this.pushEvent('mcp', 'External MCP client initialized', `Handshake completed (${result.protocolVersion}).`);
      this.emit();
      return { httpStatus: 200, response: { jsonrpc: '2.0', id, result } };
    }

    if (method === 'tools/list') {
      const tools = this.listAllTools().map((t) => ({
        name: t.name,
        description: `[Effect: ${t.effectClass} | Tier: ${t.tier}] ${t.description}`,
        inputSchema: t.inputSchema,
      }));
      this.recordMcpFrame(
        'gateway_to_agent',
        this.activeCheckpointId,
        'tools/list',
        'protocol',
        'mcp://rewind-gateway',
        { toolCount: tools.length, tools: tools.map((t) => t.name) },
      );
      this.emit();
      return { httpStatus: 200, response: { jsonrpc: '2.0', id, result: { tools } } };
    }

    if (method === 'tools/call') {
      const params = req.params ?? {};
      const toolName = String(params.name ?? '');
      const args =
        params.arguments && typeof params.arguments === 'object'
          ? (params.arguments as Record<string, unknown>)
          : {};
      const idempotencyKey =
        typeof params.idempotencyKey === 'string' ? params.idempotencyKey : undefined;
      const leaseId = typeof params.leaseId === 'string' ? params.leaseId : undefined;
      const branchId = typeof params.branchId === 'string' ? params.branchId : undefined;
      const agentId = typeof params.agentId === 'string' ? params.agentId : undefined;
      const ghostMode =
        params.ghost === true ||
        params.ghostMode === true ||
        args.ghost === true ||
        args.ghostMode === true;
      const replayMode = params.replayMode === true || args.replayMode === true;

      try {
        const res = await this.executeToolCall(toolName, args, {
          caller: 'external_mcp',
          idempotencyKey,
          leaseId,
          branchId,
          agentId,
          ghostMode,
          replayMode,
        });
        const isError = res.outcome === 'failed' || res.outcome === 'ghost_failed';
        return {
          httpStatus: 200,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              isError,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(
                    {
                      checkpointId: res.checkpoint.id,
                      branchId: res.checkpoint.branchId,
                      idempotencyKey: res.checkpoint.idempotencyKey,
                      idempotentReplay: res.checkpoint.idempotentReplay ?? false,
                      provider: res.checkpoint.action.provider,
                      cacheHit: res.checkpoint.action.cacheHit,
                      ghost: res.checkpoint.action.ghost,
                      artifactId: res.checkpoint.action.artifactId,
                      replayedFromCheckpointId: res.checkpoint.action.replayedFromCheckpointId,
                      promptInjection: res.checkpoint.action.promptInjection,
                      status: res.checkpoint.action.status,
                      validatorResult: res.checkpoint.action.validatorResult,
                      output: res.checkpoint.action.output,
                      error: res.errorReason,
                      ghostVerification: res.checkpoint.action.ghostVerification,
                      semanticMergeReport: res.checkpoint.action.semanticMergeReport,
                    },
                    null,
                    2,
                  ),
                },
              ],
            },
          },
        };
      } catch (err) {
        return {
          httpStatus: 200,
          response: {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32000,
              message: err instanceof Error ? err.message : String(err),
            },
          },
        };
      }
    }

    return {
      httpStatus: 200,
      response: {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method "${method}" not implemented by Rewind MCP Gateway.` },
      },
    };
  }

  computeAuditSummary(): AuditSummary {
    const committedActions = this.checkpoints.filter(
      (c) =>
        c.action.status === 'committed' ||
        c.action.status === 'flushed' ||
        c.action.status === 'ghost_promoted',
    );
    const revertedMistakes = this.checkpoints.filter(
      (c) =>
        c.action.status === 'reverted' ||
        c.action.status === 'failed' ||
        c.action.status === 'compensation_failed',
    );
    const droppedDeferred = this.checkpoints.filter((c) => c.action.status === 'dropped');
    const ghostBlocked = this.checkpoints.filter((c) => c.action.status === 'ghost_failed');
    const ghostPromoted = this.checkpoints.filter((c) => c.action.status === 'ghost_promoted');
    const flushedDeferred = this.checkpoints.filter((c) => c.action.status === 'flushed');

    return {
      committedActions,
      revertedMistakes,
      droppedDeferred,
      ghostBlocked,
      ghostPromoted,
      flushedDeferred,
      totalCheckpoints: Math.max(0, this.checkpoints.length - 1),
      rewindCount: this.rewindCount,
    };
  }

  computeMetrics(): RuntimeMetrics {
    const successRate =
      this.compensationAttempts > 0
        ? Math.round((this.compensationSuccesses / this.compensationAttempts) * 1000) / 10
        : 100;
    const totalTokens = this.lastRunMetrics?.totalTokens ?? this.totalTokensAccumulated;
    const estCost = this.lastRunMetrics
      ? estimateGeminiCostUsd(this.lastRunMetrics.promptTokens, this.lastRunMetrics.outputTokens)
      : estimateGeminiCostUsd(Math.round(totalTokens * 0.75), Math.round(totalTokens * 0.25));

    return {
      rewindCount: this.rewindCount,
      retryCount: this.retryCount,
      timeLostToFailuresMs: this.timeLostToFailuresMs,
      compensationAttempts: this.compensationAttempts,
      compensationSuccesses: this.compensationSuccesses,
      compensationFailures: this.compensationFailures,
      compensationSuccessRate: successRate,
      idempotentReplays: this.idempotentReplays,
      validatorFailures: this.validatorFailures,
      manualEscalations: this.manualEscalations,
      totalTokens,
      estimatedCostUsd: estCost,
      olostepLiveCalls: this.olostepLiveCalls,
      olostepCacheHits: this.olostepCacheHits,
      promptInjectionsBlocked: this.promptInjectionsBlocked,
    };
  }

  getSnapshot(): KernelSnapshot {
    this.pruneExpiredLeases();
    const clonedBranches: Record<string, BranchState> = {};
    for (const [bId, br] of Object.entries(this.branches)) {
      clonedBranches[bId] = { ...br, tombstones: [...br.tombstones] };
    }
    return {
      tenantId: this.tenantId,
      taskPrompt: this.taskPrompt,
      status: this.status,
      canResume: this.canResume,
      resumedFromCheckpointId: this.resumedFromCheckpointId,
      activeCheckpointId: this.activeCheckpointId,
      activeBranchId: this.activeBranchId,
      branches: clonedBranches,
      activeLease: this.getPrimaryLease(),
      activeLeases: Array.from(this.leases.values()).map((l) => ({ ...l })),
      pendingGhostCheckpointId: this.pendingGhostCheckpointId,
      pendingApproval: this.pendingApproval ? { ...this.pendingApproval } : null,
      manualIntervention: this.manualIntervention
        ? {
            ...this.manualIntervention,
            remainingEffects: this.manualIntervention.remainingEffects.map((r) => ({ ...r })),
          }
        : null,
      policy: { ...this.policy },
      metrics: this.computeMetrics(),
      runtimeConfig: {
        configSource: this.runtimeConfigMeta.configSource,
        authMode: this.runtimeConfigMeta.authMode,
        tenantId: this.tenantId,
        availableTenants: this.runtimeConfigMeta.listTenants(),
        eventLogPath: path.relative(process.cwd(), this.eventLogFilePath),
        stateStorePath: path.relative(process.cwd(), this.stateFilePath),
      },
      workspaceRoot: this.workspaceRoot,
      workspaceFiles: listWorkspaceFiles(this.workspaceRoot),
      externalPayments: this.externalServices.listPayments(),
      externalResources: this.externalServices.listResources(),
      webhookDeliveries: [...this.webhookDeliveries],
      upstreams: this.upstreams.map((u) => ({ ...u, tools: u.tools.map((t) => ({ ...t })) })),
      tools: this.listAllTools(),
      checkpoints: this.checkpoints.map((c) => ({
        ...c,
        agentContext: {
          messages: this.cloneMessages(c.agentContext.messages),
          variables: { ...c.agentContext.variables },
        },
        stateSnapshot: c.stateSnapshot
          ? {
              files: { ...c.stateSnapshot.files },
              payments: c.stateSnapshot.payments.map((p) => ({ ...p })),
              resources: c.stateSnapshot.resources.map((r) => ({ ...r })),
            }
          : undefined,
        action: { ...c.action },
      })),
      commitBarrier: this.commitBarrier.map((q) => ({ ...q })),
      mcpFrames: this.mcpFrames.map((f) => ({ ...f })),
      eventLog: this.eventLog.map((e) => ({ ...e })),
      audit: this.computeAuditSummary(),
      lastRunMetrics: this.lastRunMetrics ? { ...this.lastRunMetrics } : null,
      benchmark: this.benchmark ? { ...this.benchmark } : null,
      geminiConfigured: getEnvLlmStatus().geminiConfigured,
      nvidiaConfigured: getEnvLlmStatus().nvidiaConfigured,
      mcpAuthRequired: this.runtimeConfigMeta.authMode !== 'open_preview',
      olostepConfigured: Boolean(this.olostepConfig.apiKey),
      olostepMcpUrl: this.olostepConfig.mcpUrl,
      olostepArtifacts: this.olostepSnapshots.listArtifacts(),
    };
  }
}
