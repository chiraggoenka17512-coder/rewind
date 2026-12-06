import { getGeminiModel } from './config.ts';
import {
  generateToolTurn,
  getActiveLlmModel,
  resolveLlmTarget,
  type LlmMessage,
  type ResolvedLlmTarget,
} from './llmProvider.ts';
import type { RewindServerKernel } from './rewindServerKernel.ts';
import type { ReconcileOptions } from './semanticMerger.ts';
import type {
  ParallelAgentRunResult,
  ParallelBranchRunResult,
  ParallelPresetDescriptor,
  ParallelTaskSpec,
  RunTelemetry,
  ToolDescriptor,
} from './types.ts';

export const GEMINI_AGENT_MODEL = getGeminiModel();

export function resolveGeminiApiKey(overrideApiKey?: string): string | undefined {
  const candidate = (overrideApiKey ?? '').trim();
  if (candidate && candidate !== 'MY_GEMINI_API_KEY') {
    return candidate;
  }
  const envKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (envKey && envKey !== 'MY_GEMINI_API_KEY') {
    return envKey;
  }
  return undefined;
}

const EXCLUDED_META_TOOLS = new Set([
  'rewind_status',
  'rewind_to_checkpoint',
  'rewind_commit_barrier',
  'rewind_fork_branch',
  'rewind_merge_branches',
  'rewind_discard_branch',
]);

const SPECULATIVE_BRANCH_TOOLS = new Set([
  'fs_list_files',
  'fs_read_file',
  'fs_write_file',
  'fs_patch_file',
  'fs_delete_file',
]);

function toToolList(tools: ToolDescriptor[]): Array<ToolDescriptor & { descriptionPrefix: string }> {
  return tools
    .filter((t) => !EXCLUDED_META_TOOLS.has(t.name))
    .map((t) => ({
      ...t,
      descriptionPrefix: `[Effect: ${t.effectClass} | Tier: ${t.tier}]`,
    }));
}

function toSpeculativeBranchToolList(
  tools: ToolDescriptor[],
): Array<ToolDescriptor & { descriptionPrefix: string }> {
  return tools
    .filter((t) => SPECULATIVE_BRANCH_TOOLS.has(t.name))
    .map((t) => ({
      ...t,
      descriptionPrefix: `[Speculative CoW Branch Tool | Effect: ${t.effectClass}]`,
    }));
}

export interface AgentRunOptions {
  mode?: 'rewind_checkpoint' | 'restart_from_scratch';
  injectFailureAtStep?: number | null;
  maxTurns?: number;
  resumeFromCommitted?: boolean;
  /** Optional per-request BYOK Gemini API key (never persisted to disk/logs). */
  apiKey?: string;
  /** Optional per-request BYOK NVIDIA NIM API key (never persisted to disk/logs). */
  nvidiaApiKey?: string;
}

export interface AgentRunResult {
  finalText: string;
  stepsExecuted: number;
  pausedForGhostApproval: boolean;
  telemetry: RunTelemetry;
  compensatedActions: number;
}

export async function runLiveGeminiAgent(
  kernel: RewindServerKernel,
  prompt: string,
  options?: AgentRunOptions,
): Promise<AgentRunResult> {
  const target = resolveLlmTarget({
    apiKey: options?.apiKey,
    nvidiaApiKey: options?.nvidiaApiKey,
  });

  const mode = options?.mode ?? 'rewind_checkpoint';
  const injectFailureAtStep =
    options?.injectFailureAtStep === undefined ? 11 : options.injectFailureAtStep;
  const maxTurns = options?.maxTurns ?? 28;

  // Acquire exclusive step-level task lease so concurrent runs cannot collide
  const lease = kernel.acquireLease(`gemini-agent:${mode}`);

  try {
    let effectivePrompt = prompt;
    let initialResumeContext = '';

    if (options?.resumeFromCommitted) {
      const resumed = kernel.prepareResume();
      effectivePrompt = resumed.taskPrompt;
      initialResumeContext =
        `\n\n[CRASH RECOVERY RESUME FROM ${resumed.resumeCheckpointId}]: ` +
        `The following durable steps are already committed on disk and MUST NOT be repeated:\n` +
        resumed.committedSummary.map((s) => `- ${s}`).join('\n') +
        `\nContinue directly from ${resumed.resumeCheckpointId} and complete only the remaining steps.`;
      kernel.clearStepFault();
    } else {
      if (injectFailureAtStep !== null && injectFailureAtStep >= 1) {
        kernel.armStepFault(
          injectFailureAtStep,
          `ERR_UPSTREAM_SETTLEMENT_LOCK (Step ${injectFailureAtStep}): External ledger concurrency check rejected step ${injectFailureAtStep}. Compensating rollback required before finalizing.`,
        );
      } else {
        kernel.clearStepFault();
      }
      kernel.startTask(effectivePrompt);
    }

    const tools = toToolList(kernel.listAllTools());
    let contents: LlmMessage[] = [
      { role: 'user', text: `${effectivePrompt}${initialResumeContext}` },
    ];
    const contentsLengthAtCheckpoint = new Map<string, number>();
    contentsLengthAtCheckpoint.set(kernel.getSnapshot().activeCheckpointId, contents.length);

    const systemInstruction = `You are an autonomous enterprise operations & engineering agent executing inside the Rewind Transactional MCP Runtime.
You have REAL persistent tools:
- Workspace disk tools: fs_list_files, fs_read_file, fs_write_file, fs_patch_file, fs_delete_file
- External Payment API tool: external_charge_payment (real persistent charge; idempotent & automatically refunded by Rewind on rollback)
- External Cloud Resource API tool: external_provision_resource (real persistent resource; idempotent & automatically deleted by Rewind on rollback)
- Shadow sandbox tool: ghost_apply_file (rehearses TS/JSON edits in an OS temp clone)

CRITICAL EXECUTION DISCIPLINE:
1. Execute ONE tool call per turn so every step is cleanly checkpointed, validated, and inspectable.
2. Break the user's request into a thorough 12-step operational sequence:
   - Steps 1–3: Inspect the workspace (fs_list_files, fs_read_file on README.md, fs_read_file on config.json or src/pricing.ts).
   - Steps 4–6: Prepare real workspace artifacts (write/update operational docs, config, or pricing module).
   - Steps 7–8: Provision real external cloud API resources using external_provision_resource (e.g. billing_worker, audit_sink).
   - Steps 9–10: Process a real vendor/service payment via external_charge_payment and write a transaction manifest file.
   - Steps 11–12: Finalize verification artifacts (write/update final release/settlement summary file and verify workspace files).
3. If Rewind rolls back or resumes after a crash, DO NOT repeat already-committed steps before the checkpoint—only redo reverted steps and finish the remaining steps cleanly.
4. Keep tool arguments concise and realistic. Once all steps are complete, respond with a concise 2-sentence final summary.`;

    const startMs = performance.now();
    let promptTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    let llmTurns = 0;
    let stepsExecuted = 0;
    let compensatedActions = 0;
    let faultTriggered = false;
    let finalText = '';

    const activeModel = target.model;
    const buildTelemetry = (): RunTelemetry => ({
      model: activeModel,
      durationMs: Math.round(performance.now() - startMs),
      promptTokens,
      outputTokens,
      totalTokens,
      llmTurns,
      faultInjectedAtStep: faultTriggered ? injectFailureAtStep : null,
    });

    for (let turn = 0; turn < maxTurns; turn += 1) {
      llmTurns += 1;
      kernel.renewLease(lease.leaseId);

      const turnResult = await generateToolTurn(target, {
        systemInstruction,
        messages: contents,
        tools,
      });

      promptTokens += turnResult.usage.promptTokens;
      outputTokens += turnResult.usage.outputTokens;
      totalTokens += turnResult.usage.totalTokens;

      if (turnResult.toolCalls.length === 0) {
        if (turnResult.text || turnResult.rawGeminiContent) {
          contents.push({
            role: 'assistant',
            text: turnResult.text,
            rawGeminiContent: turnResult.rawGeminiContent,
          });
        }
        finalText = turnResult.text || 'Task completed cleanly.';
        const telemetry = buildTelemetry();
        kernel.setLastRunMetrics(telemetry);
        kernel.markCompleted(finalText);
        return {
          finalText,
          stepsExecuted,
          pausedForGhostApproval: false,
          telemetry,
          compensatedActions,
        };
      }

      contents.push({
        role: 'assistant',
        text: turnResult.text || undefined,
        toolCalls: turnResult.toolCalls,
        rawGeminiContent: turnResult.rawGeminiContent,
      });

      const responseParts: NonNullable<LlmMessage['toolResponses']> = [];
      let didRestartOrRewind = false;

      for (const call of turnResult.toolCalls) {
        const toolName = call.name ?? '';
        const args = (call.args ?? {}) as Record<string, unknown>;
        stepsExecuted += 1;

        const execResult = await kernel.executeToolCall(toolName, args, {
          caller: 'gemini_agent',
          leaseId: lease.leaseId,
          agentThought: turnResult.text || `Step ${stepsExecuted}: ${toolName}`,
        });

        if (execResult.outcome === 'awaiting_approval') {
          const telemetry = buildTelemetry();
          kernel.setLastRunMetrics(telemetry);
          return {
            finalText: `Paused at Ghost Mode promotion gate (${execResult.checkpoint.id}) for approval.`,
            stepsExecuted,
            pausedForGhostApproval: true,
            telemetry,
            compensatedActions,
          };
        }

        if (execResult.outcome === 'failed' || execResult.outcome === 'ghost_failed') {
          const reason = execResult.errorReason ?? 'Tool execution failed';
          if (reason.includes('ERR_UPSTREAM_SETTLEMENT_LOCK')) {
            faultTriggered = true;
          }

          if (mode === 'restart_from_scratch') {
            contents = [
              {
                role: 'user',
                text: `${effectivePrompt}\n\n[RETRY NOTICE]: Your previous run crashed at step ${stepsExecuted} (${reason}). Because no transactional checkpoint existed, restart the entire 12-step task from step 1 and complete all steps cleanly.`,
              },
            ];
            didRestartOrRewind = true;
            break;
          }

          const snap = kernel.getSnapshot();
          const committedLineage = snap.checkpoints.filter(
            (c) => c.action.status === 'committed' || c.action.status === 'ghost_promoted',
          );
          let targetId = 'chk_000';
          if (committedLineage.length >= 2) {
            const lastExternalIdx = [...committedLineage]
              .reverse()
              .findIndex(
                (c) =>
                  c.action.toolName === 'external_charge_payment' ||
                  c.action.toolName === 'external_provision_resource',
              );
            if (lastExternalIdx >= 0 && lastExternalIdx <= 3) {
              const idxInCommitted = committedLineage.length - 1 - lastExternalIdx;
              const safeParent = committedLineage[idxInCommitted - 1];
              targetId = safeParent ? safeParent.id : 'chk_000';
            } else {
              targetId = committedLineage[committedLineage.length - 2].id;
            }
          } else if (committedLineage.length === 1) {
            targetId = 'chk_000';
          }

          const reverted = await kernel.rewindToCheckpoint(targetId, reason, {
            leaseId: lease.leaseId,
            isAutomatedRetry: true,
          });
          compensatedActions += reverted.length;

          const savedLen = contentsLengthAtCheckpoint.get(targetId);
          if (typeof savedLen === 'number' && savedLen > 0 && savedLen <= contents.length) {
            contents = contents.slice(0, savedLen);
          }

          const compensatedText =
            reverted.length > 0
              ? reverted
                  .map((r) => `${r.id} (${r.action.toolName}): ${r.action.undoSummary ?? 'reverted'}`)
                  .join('; ')
              : 'No mutating steps required rollback.';

          contents.push({
            role: 'user',
            text: `[SYSTEM REWIND TO ${targetId}]: Step ${stepsExecuted} (${toolName}) failed with: ${reason}. Rewind preserved all verified checkpoints up to ${targetId} and automatically executed compensating undo on the failed tail: ${compensatedText}. Resume directly from ${targetId} — redo only the compensated action(s) and finish the remaining steps cleanly without repeating earlier steps.`,
          });
          didRestartOrRewind = true;
          break;
        }

        responseParts.push({
          id: call.id,
          name: toolName,
          response: {
            checkpointId: execResult.checkpoint.id,
            status: execResult.checkpoint.action.status,
            output: execResult.checkpoint.action.output ?? {},
          },
        });
      }

      if (!didRestartOrRewind) {
        contents.push({ role: 'user', toolResponses: responseParts });
        const headId = kernel.getSnapshot().activeCheckpointId;
        contentsLengthAtCheckpoint.set(headId, contents.length);
      }
    }

    finalText = 'Completed maximum agent turns. Review the checkpoint graph for full details.';
    const telemetry = buildTelemetry();
    kernel.setLastRunMetrics(telemetry);
    kernel.markCompleted(finalText);
    return {
      finalText,
      stepsExecuted,
      pausedForGhostApproval: false,
      telemetry,
      compensatedActions,
    };
  } finally {
    try {
      kernel.releaseLease(lease.leaseId);
    } catch {
      // Already released
    }
  }
}

// =========================================================================
// GATE 3: PARALLEL SPECULATIVE MULTI-AGENT ORCHESTRATOR & DEMO PRESETS
// =========================================================================

export const PARALLEL_AGENT_PRESETS: ParallelPresetDescriptor[] = [
  {
    id: 'parallel-pricing-checkout-conflict',
    name: 'Parallel Refactor: Pricing Signature + Checkout Caller',
    description:
      'Agent A refactors calculateTotal() in src/pricing.ts to require regionTaxRate: number while Agent B concurrently creates src/checkout.ts calling the legacy 1-argument calculateTotal(subtotal) signature. Demonstrates AST cross-file signature conflict detection and AI semantic micro-reconciliation.',
    defaultAutoReconcile: true,
    tasks: [
      {
        agentId: 'agent-pricing-refactor',
        prompt:
          'Inspect src/pricing.ts with fs_read_file, then update calculateTotal in src/pricing.ts to require a second parameter `regionTaxRate: number` (signature: `export function calculateTotal(subtotal: number, regionTaxRate: number): number`) returning `Math.round(subtotal * (1 + regionTaxRate))`. Keep all existing exports intact and finish with a 1-sentence summary.',
      },
      {
        agentId: 'agent-checkout-caller',
        prompt:
          'Inspect src/pricing.ts with fs_read_file, then create a new file `src/checkout.ts` that imports `calculateTotal` from `./pricing.ts` and exports `export function buildCheckoutTotal(subtotal: number): number { return calculateTotal(subtotal); }` using the existing 1-argument signature you observe in src/pricing.ts. Finish with a 1-sentence summary.',
      },
    ],
  },
];

export function getParallelPresetById(idOrName: string): ParallelPresetDescriptor | undefined {
  const needle = idOrName.trim().toLowerCase();
  if (!needle) return undefined;
  return PARALLEL_AGENT_PRESETS.find(
    (p) => p.id.toLowerCase() === needle || p.name.toLowerCase() === needle,
  );
}

export interface ParallelBranchTaskContext {
  kernel: RewindServerKernel;
  task: ParallelTaskSpec;
  branchId: string;
  leaseId: string;
}

export interface ParallelAgentRunOptions {
  autoReconcile?: boolean;
  maxTurnsPerAgent?: number;
  baseCheckpointId?: string;
  presetId?: string;
  /** Optional per-request BYOK Gemini API key (never persisted to disk/logs). */
  apiKey?: string;
  /** Optional per-request BYOK NVIDIA NIM API key (never persisted to disk/logs). */
  nvidiaApiKey?: string;
  reconcilerFn?: ReconcileOptions['reconcilerFn'];
  /** Optional custom branch executor override (used for deterministic testing without live LLM calls). */
  taskExecutor?: (
    ctx: ParallelBranchTaskContext,
  ) => Promise<{ finalText: string; stepsExecuted: number }>;
}

/**
 * Runs multiple speculative agents concurrently on isolated Copy-on-Write (CoW) branches:
 * 1. Forks one speculative CoW branch per task from `baseCheckpointId` (`kernel.activeCheckpointId` by default).
 * 2. Acquires separate branch-scoped leases and runs all agent loops concurrently with `Promise.all()`,
 *    routing every tool call to its assigned `branchId` and `agentId`.
 * 3. Automatically merges all speculative branches into `branch_1` through the AST semantic merge gate
 *    (with optional AI semantic micro-reconciliation via `autoReconcile`).
 */
export async function runParallelSpeculativeAgents(
  kernel: RewindServerKernel,
  tasks: ParallelTaskSpec[],
  options?: ParallelAgentRunOptions,
): Promise<ParallelAgentRunResult> {
  if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > 6) {
    throw new Error(
      'ERR_INVALID_PARALLEL_TASKS: Provide between 1 and 6 parallel agent task specifications.',
    );
  }
  const normalizedTasks: ParallelTaskSpec[] = tasks.map((t, idx) => {
    const agentId = String(t.agentId || `agent_${idx + 1}`).trim().slice(0, 64);
    const prompt = String(t.prompt || '').trim();
    if (!prompt) {
      throw new Error(`ERR_INVALID_PARALLEL_TASKS: Task for "${agentId}" must include a non-empty prompt.`);
    }
    return { agentId, prompt };
  });

  let target: ResolvedLlmTarget | null = null;
  if (!options?.taskExecutor) {
    target = resolveLlmTarget({
      apiKey: options?.apiKey,
      nvidiaApiKey: options?.nvidiaApiKey,
    });
  }

  const autoReconcile = options?.autoReconcile ?? true;
  const maxTurnsPerAgent = Math.max(2, Math.min(16, options?.maxTurnsPerAgent ?? 10));
  const baseCheckpointId = options?.baseCheckpointId ?? kernel.getSnapshot().activeCheckpointId;

  const taskSummaryLabel = options?.presetId
    ? `Parallel Speculative Run (${options.presetId}): ${normalizedTasks.map((t) => t.agentId).join(' + ')}`
    : `Parallel Speculative Run: ${normalizedTasks.map((t) => `${t.agentId} (${t.prompt.slice(0, 60)})`).join(' | ')}`;
  kernel.startTask(taskSummaryLabel);

  // 1. Fork one speculative CoW branch per task from the common base checkpoint
  const assignments = normalizedTasks.map((task) => {
    const branch = kernel.forkBranch('branch_1', baseCheckpointId, task.agentId);
    return { task, branchId: branch.branchId };
  });

  const tools = toSpeculativeBranchToolList(kernel.listAllTools());
  const startMs = performance.now();
  let promptTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let llmTurns = 0;

  // 2. Acquire separate branch-scoped leases and execute all agent loops concurrently
  const branchResults = await Promise.all(
    assignments.map(async ({ task, branchId }): Promise<ParallelBranchRunResult> => {
      const lease = kernel.acquireLease(`parallel-agent:${task.agentId}`, undefined, branchId);
      let stepsExecuted = 0;
      let finalText = '';

      try {
        if (options?.taskExecutor) {
          const custom = await options.taskExecutor({
            kernel,
            task,
            branchId,
            leaseId: lease.leaseId,
          });
          stepsExecuted = custom.stepsExecuted;
          finalText = custom.finalText;
        } else {
          const systemInstruction = `You are speculative parallel agent "${task.agentId}" executing inside an isolated Copy-on-Write (CoW) workspace branch ("${branchId}") of the Rewind Transactional Runtime.
You have isolated filesystem tools: fs_list_files, fs_read_file, fs_write_file, fs_patch_file, fs_delete_file.
Every edit you make is strictly isolated to your branch overlay and does not touch other parallel agents or the live workspace until the Semantic AST Merge Gate runs.
RULES:
1. Execute ONE tool call per turn so each step is cleanly checkpointed on your branch.
2. Focus strictly on completing your assigned task cleanly and concisely in 2–5 tool calls.
3. Once your file edits are complete, stop calling tools and respond with a concise 1–2 sentence summary of what you changed.`;

          const contents: LlmMessage[] = [{ role: 'user', text: task.prompt }];

          for (let turn = 0; turn < maxTurnsPerAgent; turn += 1) {
            llmTurns += 1;
            kernel.renewLease(lease.leaseId);

            const turnResult = await generateToolTurn(target!, {
              systemInstruction,
              messages: contents,
              tools,
            });

            promptTokens += turnResult.usage.promptTokens;
            outputTokens += turnResult.usage.outputTokens;
            totalTokens += turnResult.usage.totalTokens;

            if (turnResult.toolCalls.length === 0) {
              finalText = turnResult.text || `Agent ${task.agentId} finished on ${branchId}.`;
              break;
            }

            contents.push({
              role: 'assistant',
              text: turnResult.text || undefined,
              toolCalls: turnResult.toolCalls,
              rawGeminiContent: turnResult.rawGeminiContent,
            });

            const responseParts: NonNullable<LlmMessage['toolResponses']> = [];
            for (const call of turnResult.toolCalls) {
              const toolName = call.name ?? '';
              const args = (call.args ?? {}) as Record<string, unknown>;
              stepsExecuted += 1;

              const execResult = await kernel.executeToolCall(toolName, args, {
                caller: 'gemini_agent',
                leaseId: lease.leaseId,
                branchId,
                agentId: task.agentId,
                agentThought: turnResult.text || `[${task.agentId}/${branchId}] ${toolName}`,
              });

              responseParts.push({
                id: call.id,
                name: toolName,
                response: {
                  checkpointId: execResult.checkpoint.id,
                  branchId,
                  status: execResult.checkpoint.action.status,
                  output: execResult.checkpoint.action.output ?? {},
                  ...(execResult.errorReason ? { error: execResult.errorReason } : {}),
                },
              });
            }

            contents.push({ role: 'user', toolResponses: responseParts });
          }

          if (!finalText) {
            finalText = `Agent ${task.agentId} reached max turns (${maxTurnsPerAgent}) on ${branchId}.`;
          }
        }

        const branchState = kernel.getSnapshot().branches[branchId];
        return {
          agentId: task.agentId,
          branchId,
          headCheckpointId: branchState?.headCheckpointId ?? baseCheckpointId,
          stepsExecuted,
          finalText,
          status: 'completed',
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const branchState = kernel.getSnapshot().branches[branchId];
        return {
          agentId: task.agentId,
          branchId,
          headCheckpointId: branchState?.headCheckpointId ?? baseCheckpointId,
          stepsExecuted,
          finalText: `Agent ${task.agentId} failed: ${errMsg}`,
          status: 'failed',
          error: errMsg,
        };
      } finally {
        try {
          kernel.releaseLease(lease.leaseId);
        } catch {
          // Already released
        }
      }
    }),
  );

  // 3. Invoke the Semantic AST 3-Way Merge Gate (and optional AI micro-reconciler)
  const branchIdsToMerge = assignments.map((a) => a.branchId);
  const { checkpoint: mergeCheckpoint, report } = await kernel.mergeSpeculativeBranches(
    branchIdsToMerge,
    'branch_1',
    {
      caller: 'gemini_agent',
      autoReconcile,
      apiKey: options?.apiKey,
      nvidiaApiKey: options?.nvidiaApiKey,
      reconcilerFn: options?.reconcilerFn,
    },
  );

  const telemetry: RunTelemetry = {
    model:
      target?.model ??
      getActiveLlmModel({ apiKey: options?.apiKey, nvidiaApiKey: options?.nvidiaApiKey }),
    durationMs: Math.round(performance.now() - startMs),
    promptTokens,
    outputTokens,
    totalTokens,
    llmTurns,
    faultInjectedAtStep: null,
  };
  kernel.setLastRunMetrics(telemetry);

  if (report.passed) {
    kernel.markCompleted(report.summary);
  } else {
    kernel.markFailed(report.summary);
  }

  return {
    ...(options?.presetId ? { presetId: options.presetId } : {}),
    baseCheckpointId,
    branches: branchResults,
    mergeCheckpoint,
    report,
    telemetry,
  };
}

