export type SafetyTier = 'reversible' | 'deferred' | 'ghost';

export type EffectClass = 'reversible' | 'compensable' | 'irreversible';

export type CheckpointStatus =
  | 'root'
  | 'committed'
  | 'deferred'
  | 'flushed'
  | 'dropped'
  | 'ghost_passed'
  | 'ghost_promoted'
  | 'ghost_failed'
  | 'failed'
  | 'reverted'
  | 'compensation_failed'
  | 'merge_conflict';

export interface BranchState {
  branchId: string;
  parentBranchId: string;
  baseCheckpointId: string;
  headCheckpointId: string;
  agentId?: string;
  status: 'active' | 'merged' | 'conflict_blocked' | 'discarded';
  createdAt: number;
  updatedAt: number;
  tombstones: string[];
}

export interface SemanticConflict {
  kind: 'overlapping_edit' | 'signature_mismatch' | 'broken_import' | 'syntax_error';
  file: string;
  symbol?: string;
  branchA: string;
  branchB: string;
  details: string;
}

export interface SemanticMergeReport {
  passed: boolean;
  mergedFiles: Record<string, string>;
  conflicts: SemanticConflict[];
  summary: string;
  reconciledByAi?: boolean;
  reconciliationNote?: string;
}

export interface ParallelTaskSpec {
  agentId: string;
  prompt: string;
}

export interface ParallelBranchRunResult {
  agentId: string;
  branchId: string;
  headCheckpointId: string;
  stepsExecuted: number;
  finalText: string;
  status: 'completed' | 'failed';
  error?: string;
}

export interface ParallelAgentRunResult {
  presetId?: string;
  baseCheckpointId: string;
  branches: ParallelBranchRunResult[];
  mergeCheckpoint: Checkpoint;
  report: SemanticMergeReport;
  telemetry: RunTelemetry;
}

export interface ParallelPresetDescriptor {
  id: string;
  name: string;
  description: string;
  defaultAutoReconcile: boolean;
  tasks: ParallelTaskSpec[];
}

export interface AgentMessage {
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  timestamp: number;
  isRewindNotice?: boolean;
}

export interface GhostAssertionResult {
  rule: string;
  passed: boolean;
  detail: string;
}

export interface GhostVerificationResult {
  passed: boolean;
  reason?: string;
  assertions: GhostAssertionResult[];
}

export interface StepValidatorCheck {
  rule: string;
  passed: boolean;
  detail: string;
}

export interface StepValidatorResult {
  passed: boolean;
  checkedAt: number;
  reason?: string;
  checks: StepValidatorCheck[];
}

export interface RuntimePolicy {
  autoPromoteGhost: boolean;
  maxFileSizeKb: number;
  protectedPatterns: string[];
  maxRetries: number;
  maxRewindDepth: number;
  onCompensationFailure: 'escalate_human' | 'halt';
  requireHumanApprovalForIrreversible: boolean;
  requireApprovalForWebhooks?: boolean;
  maxPaymentCents: number;
  leaseTtlMs: number;
  blockPromptInjection?: boolean;
  strictSecretScan?: boolean;
}

export interface TaskLease {
  leaseId: string;
  owner: string;
  branchId?: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface IdempotencyRecord {
  key: string;
  toolName: string;
  checkpointId: string;
  status: 'committed' | 'compensated';
  output: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface RemainingEffectItem {
  checkpointId: string;
  toolName: string;
  effectSummary: string;
  reason: string;
}

export interface ManualInterventionRecord {
  id: string;
  createdAt: number;
  targetCheckpointId: string;
  failedCheckpointId: string;
  failedToolName: string;
  error: string;
  remainingEffects: RemainingEffectItem[];
  resolved: boolean;
  resolvedAt?: number;
  resolutionNote?: string;
}

export interface PendingApprovalRecord {
  id: string;
  kind: 'commit_barrier_flush' | 'ghost_promotion';
  checkpointId?: string;
  summary: string;
  itemCount: number;
  requestedAt: number;
  status: 'pending' | 'approved' | 'rejected';
  decidedAt?: number;
  decisionNote?: string;
}

export interface RuntimeMetrics {
  rewindCount: number;
  retryCount: number;
  timeLostToFailuresMs: number;
  compensationAttempts: number;
  compensationSuccesses: number;
  compensationFailures: number;
  compensationSuccessRate: number;
  idempotentReplays: number;
  validatorFailures: number;
  manualEscalations: number;
  totalTokens: number;
  estimatedCostUsd: number;
  olostepLiveCalls?: number;
  olostepCacheHits?: number;
  promptInjectionsBlocked?: number;
}

export interface WorkspaceFileEntry {
  path: string;
  sizeBytes: number;
  updatedAt: number;
  content: string;
}

export interface PaymentRecord {
  id: string;
  vendor: string;
  amountCents: number;
  currency: string;
  memo: string;
  idempotencyKey?: string;
  status: 'charged' | 'refunded';
  refundId?: string;
  refundReason?: string;
  createdAt: number;
  refundedAt?: number;
}

export interface ApiResourceRecord {
  id: string;
  resourceType: string;
  name: string;
  region: string;
  idempotencyKey?: string;
  status: 'active' | 'deleted';
  createdAt: number;
  deletedAt?: number;
}

export interface CheckpointStateSnapshot {
  files: Record<string, string>;
  payments: PaymentRecord[];
  resources: ApiResourceRecord[];
}

export interface WebhookDeliveryRecord {
  id: string;
  url: string;
  statusCode: number;
  ok: boolean;
  responsePreview: string;
  deliveredAt: number;
}

export interface UpstreamToolDescriptor {
  name: string;
  namespacedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  tier: SafetyTier;
}

export interface UpstreamMcpServer {
  id: string;
  name: string;
  url: string;
  provider?: 'olostep' | string;
  builtin?: boolean;
  hasAuthHeader: boolean;
  connectedAt: number;
  tools: UpstreamToolDescriptor[];
}

export type OlostepOperation = 'scrape' | 'crawl' | 'answer' | 'search';

export type InjectionSeverity = 'low' | 'medium' | 'high';

export type InjectionCategory =
  | 'hidden_smuggling'
  | 'instruction_override'
  | 'role_delimiter_spoof'
  | 'tool_hijack'
  | 'secret_exfiltration'
  | 'markdown_exfil_trap';

export interface PromptInjectionFinding {
  category: InjectionCategory;
  severity: InjectionSeverity;
  pattern: string;
  excerpt: string;
  actionTaken: 'stripped' | 'redacted' | 'neutralized';
}

export interface PromptInjectionReport {
  scannedAt: number;
  sourceUrl?: string;
  trustLevel: 'untrusted_external_web';
  riskLevel: 'clean' | 'low' | 'medium' | 'high';
  sanitized: boolean;
  quarantined: boolean;
  findingsCount: number;
  findings: PromptInjectionFinding[];
  strippedHiddenChars: number;
}

export interface OlostepSnapshotArtifact {
  artifactId: string;
  checkpointId: string;
  toolName: string;
  operation: OlostepOperation;
  inputHash: string;
  normalizedInput: Record<string, unknown>;
  provider: 'olostep';
  transport: 'mcp' | 'rest';
  cacheHit: boolean;
  ghost: boolean;
  capturedAt: number;
  url?: string;
  query?: string;
  formats?: string[];
  markdownContent?: string;
  jsonContent?: unknown;
  promptInjection?: PromptInjectionReport;
  rawPayload: Record<string, unknown>;
  byteSize: number;
}

export interface ToolContractCapabilities {
  snapshot: boolean;
  undo: boolean;
  replay: boolean;
  validator: boolean;
  idempotent: boolean;
}

export interface ToolDescriptor {
  name: string;
  displayName: string;
  description: string;
  tier: SafetyTier | 'meta';
  effectClass: EffectClass | 'meta';
  source: 'builtin' | 'upstream' | 'meta';
  upstreamId?: string;
  mcpServer: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  hooks: string[];
  capabilities: ToolContractCapabilities;
}

export interface Checkpoint {
  id: string;
  parentId: string | null;
  mergeParentIds?: string[];
  branchId: string;
  branchIndex: number;
  agentId?: string;
  timestamp: number;
  durationMs?: number;
  stepIndex: number;
  caller: 'gemini_agent' | 'external_mcp' | 'workbench_ui' | 'cli';
  idempotencyKey?: string;
  idempotentReplay?: boolean;
  agentContext: {
    messages: AgentMessage[];
    variables: Record<string, unknown>;
  };
  stateSnapshot?: CheckpointStateSnapshot;
  action: {
    toolName: string;
    tier: SafetyTier | 'system' | 'meta';
    effectClass?: EffectClass | 'system' | 'meta';
    input: Record<string, unknown>;
    preStateSnapshot?: Record<string, unknown>;
    output?: Record<string, unknown>;
    error?: string;
    undoSummary?: string;
    unifiedDiff?: string;
    ghostDiff?: Record<string, unknown>;
    ghostVerification?: GhostVerificationResult;
    validatorResult?: StepValidatorResult;
    semanticMergeReport?: SemanticMergeReport;
    provider?: 'olostep' | string;
    cacheHit?: boolean;
    ghost?: boolean;
    replayedFromCheckpointId?: string;
    artifactId?: string;
    promptInjection?: PromptInjectionReport;
    status: CheckpointStatus;
  };
}

export interface DeferredQueueItem {
  queueId: string;
  checkpointId: string;
  toolName: string;
  idempotencyKey?: string;
  input: Record<string, unknown>;
  queuedAt: number;
  status: 'queued' | 'flushed' | 'dropped';
  deliveryResult?: Record<string, unknown>;
}

export interface McpInterceptFrame {
  id: string;
  timestamp: number;
  direction: 'agent_to_gateway' | 'gateway_to_tool' | 'gateway_to_agent';
  checkpointId: string;
  method: string;
  tier: SafetyTier | 'meta' | 'protocol';
  route: string;
  payload: Record<string, unknown>;
}

export interface AuditSummary {
  committedActions: Checkpoint[];
  revertedMistakes: Checkpoint[];
  droppedDeferred: Checkpoint[];
  ghostBlocked: Checkpoint[];
  ghostPromoted: Checkpoint[];
  flushedDeferred: Checkpoint[];
  totalCheckpoints: number;
  rewindCount: number;
}

export interface KernelEvent {
  id: string;
  timestamp: number;
  kind:
    | 'info'
    | 'commit'
    | 'defer'
    | 'ghost'
    | 'error'
    | 'rewind'
    | 'flush'
    | 'mcp'
    | 'validator'
    | 'lease'
    | 'approval'
    | 'escalation'
    | 'branch'
    | 'merge';
  title: string;
  detail: string;
  checkpointId?: string;
}

export interface RunTelemetry {
  model: string;
  durationMs: number;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  llmTurns: number;
  faultInjectedAtStep: number | null;
  estimatedCostUsd?: number;
}

export interface BenchmarkTrialResult {
  mode: 'restart_from_scratch' | 'rewind_checkpoint';
  label: string;
  durationMs: number;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  llmTurns: number;
  totalToolCalls: number;
  rewindCount: number;
  compensatedActions: number;
  finalStateCorrect: boolean;
  integrityIssues: string[];
  activePaymentsCount: number;
  refundedPaymentsCount: number;
  activeResourcesCount: number;
  deletedResourcesCount: number;
  workspaceFileCount: number;
  finalAnswer: string;
}

export interface BenchmarkComparisonReport {
  id: string;
  taskPrompt: string;
  model: string;
  ranAt: number;
  status: 'running_restart' | 'running_rewind' | 'completed' | 'failed';
  error?: string;
  restartTrial: BenchmarkTrialResult | null;
  rewindTrial: BenchmarkTrialResult | null;
  timeSavedPercent: number | null;
  tokensSavedPercent: number | null;
}

export interface ConformanceCheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

export interface ConformanceAdapterReport {
  adapterName: string;
  effectClass: EffectClass;
  passed: boolean;
  durationMs: number;
  checks: ConformanceCheckResult[];
}

export interface ConformanceSuiteReport {
  ranAt: number;
  allPassed: boolean;
  passedCount: number;
  totalCount: number;
  adapters: ConformanceAdapterReport[];
}

export interface RuntimeConfigSummary {
  configSource: 'env+file' | 'file' | 'env' | 'defaults';
  authMode: 'open_preview' | 'bearer_token' | 'multi_tenant_keys';
  tenantId: string;
  availableTenants: string[];
  eventLogPath: string;
  stateStorePath: string;
}

export interface KernelSnapshot {
  tenantId: string;
  taskPrompt: string;
  status:
    | 'idle'
    | 'running'
    | 'rewinding'
    | 'awaiting_ghost_approval'
    | 'awaiting_human_approval'
    | 'needs_manual_intervention'
    | 'interrupted'
    | 'completed'
    | 'failed';
  canResume: boolean;
  resumedFromCheckpointId: string | null;
  activeCheckpointId: string;
  activeBranchId: string;
  branches: Record<string, BranchState>;
  activeLease: TaskLease | null;
  activeLeases: TaskLease[];
  pendingGhostCheckpointId: string | null;
  pendingApproval: PendingApprovalRecord | null;
  manualIntervention: ManualInterventionRecord | null;
  policy: RuntimePolicy;
  metrics: RuntimeMetrics;
  runtimeConfig: RuntimeConfigSummary;
  workspaceRoot: string;
  workspaceFiles: WorkspaceFileEntry[];
  externalPayments: PaymentRecord[];
  externalResources: ApiResourceRecord[];
  webhookDeliveries: WebhookDeliveryRecord[];
  upstreams: UpstreamMcpServer[];
  tools: ToolDescriptor[];
  checkpoints: Checkpoint[];
  commitBarrier: DeferredQueueItem[];
  mcpFrames: McpInterceptFrame[];
  eventLog: KernelEvent[];
  audit: AuditSummary;
  lastRunMetrics: RunTelemetry | null;
  benchmark: BenchmarkComparisonReport | null;
  geminiConfigured: boolean;
  nvidiaConfigured?: boolean;
  mcpAuthRequired: boolean;
  olostepConfigured?: boolean;
  olostepMcpUrl?: string;
  olostepArtifacts?: OlostepSnapshotArtifact[];
}
