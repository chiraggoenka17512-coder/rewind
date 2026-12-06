import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLiveGeminiAgent } from './geminiAgent.ts';
import { getActiveLlmModel } from './llmProvider.ts';
import { RewindServerKernel } from './rewindServerKernel.ts';
import type { BenchmarkComparisonReport, BenchmarkTrialResult } from './types.ts';

export const DEFAULT_BENCHMARK_PROMPT =
  'Onboard vendor "Nova Cloud Systems" in a 12-step operational sequence: inspect README.md, config.json, and src/pricing.ts; write vendors/nova-cloud.md and update config.json; provision 2 cloud resources ("nova-billing-worker" and "nova-audit-sink") using external_provision_resource; issue a single $450.00 (45000 cents) onboarding payment to "Nova Cloud Systems" via external_charge_payment; write reports/onboarding-manifest.json and reports/summary.md; and verify all workspace files.';

function auditFinalState(
  kernel: RewindServerKernel,
  mode: 'restart_from_scratch' | 'rewind_checkpoint',
): {
  finalStateCorrect: boolean;
  integrityIssues: string[];
  activePaymentsCount: number;
  refundedPaymentsCount: number;
  activeResourcesCount: number;
  deletedResourcesCount: number;
  workspaceFileCount: number;
} {
  const snap = kernel.getSnapshot();
  const activePayments = snap.externalPayments.filter((p) => p.status === 'charged');
  const refundedPayments = snap.externalPayments.filter((p) => p.status === 'refunded');
  const activeResources = snap.externalResources.filter((r) => r.status === 'active');
  const deletedResources = snap.externalResources.filter((r) => r.status === 'deleted');
  const issues: string[] = [];

  // Detect duplicate active vendor payments (classic failure mode when restarting without compensating undo)
  const seenPaymentKeys = new Map<string, number>();
  for (const p of activePayments) {
    const key = `${p.vendor.toLowerCase()}::${p.amountCents}`;
    seenPaymentKeys.set(key, (seenPaymentKeys.get(key) ?? 0) + 1);
  }
  for (const [key, count] of seenPaymentKeys.entries()) {
    if (count > 1) {
      const [vendor, cents] = key.split('::');
      issues.push(
        `Duplicate live charge detected: ${count}x $${(Number(cents) / 100).toFixed(2)} charged to "${vendor}" (no compensating refund on failure).`,
      );
    }
  }

  // Detect duplicate active provisioned API resources (orphaned cloud resources on naive restart)
  const seenResourceNames = new Map<string, number>();
  for (const r of activeResources) {
    const key = r.name.toLowerCase();
    seenResourceNames.set(key, (seenResourceNames.get(key) ?? 0) + 1);
  }
  for (const [name, count] of seenResourceNames.entries()) {
    if (count > 1) {
      issues.push(
        `Orphaned duplicate API resource detected: ${count} active instances of "${name}" left running.`,
      );
    }
  }

  if (mode === 'restart_from_scratch' && issues.length === 0 && activePayments.length + activeResources.length > 0) {
    // Check if total active side effects exceed clean single-pass expectation
    if (activePayments.length > 1) {
      issues.push(
        `${activePayments.length} active payments settled across uncompensated retry (expected 1 clean charge).`,
      );
    }
    if (activeResources.length > 2) {
      issues.push(
        `${activeResources.length} active API resources left provisioned across uncompensated retry.`,
      );
    }
  }

  if (snap.workspaceFiles.length <= 3) {
    issues.push('Expected new workspace artifacts were not written to disk.');
  }

  return {
    finalStateCorrect: issues.length === 0,
    integrityIssues: issues,
    activePaymentsCount: activePayments.length,
    refundedPaymentsCount: refundedPayments.length,
    activeResourcesCount: activeResources.length,
    deletedResourcesCount: deletedResources.length,
    workspaceFileCount: snap.workspaceFiles.length,
  };
}

async function runIsolatedTrial(
  mode: 'restart_from_scratch' | 'rewind_checkpoint',
  taskPrompt: string,
  injectFailureAtStep: number,
  apiKey?: string,
  nvidiaApiKey?: string,
): Promise<BenchmarkTrialResult> {
  const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), `rewind-bench-${mode}-`));
  try {
    const trialKernel = new RewindServerKernel({
      workspaceRoot: path.join(tempBase, 'workspace'),
      stateFilePath: path.join(tempBase, 'data', 'state.json'),
      externalServicesPath: path.join(tempBase, 'data', 'external-services.json'),
    });
    // Auto-promote valid Ghost edits during automated benchmark trials so runs complete uninterrupted
    trialKernel.updatePolicy({ autoPromoteGhost: true });

    const runResult = await runLiveGeminiAgent(trialKernel, taskPrompt, {
      mode,
      injectFailureAtStep,
      maxTurns: 30,
      apiKey,
      nvidiaApiKey,
    });

    const audit = auditFinalState(trialKernel, mode);
    const snap = trialKernel.getSnapshot();

    return {
      mode,
      label:
        mode === 'restart_from_scratch'
          ? 'Restart from Scratch (No Rewind)'
          : 'Rewind to Last Safe Checkpoint',
      durationMs: runResult.telemetry.durationMs,
      promptTokens: runResult.telemetry.promptTokens,
      outputTokens: runResult.telemetry.outputTokens,
      totalTokens: runResult.telemetry.totalTokens,
      llmTurns: runResult.telemetry.llmTurns,
      totalToolCalls: runResult.stepsExecuted,
      rewindCount: snap.audit.rewindCount,
      compensatedActions: runResult.compensatedActions,
      finalStateCorrect: audit.finalStateCorrect,
      integrityIssues: audit.integrityIssues,
      activePaymentsCount: audit.activePaymentsCount,
      refundedPaymentsCount: audit.refundedPaymentsCount,
      activeResourcesCount: audit.activeResourcesCount,
      deletedResourcesCount: audit.deletedResourcesCount,
      workspaceFileCount: audit.workspaceFileCount,
      finalAnswer: runResult.finalText,
    };
  } finally {
    fs.rmSync(tempBase, { recursive: true, force: true });
  }
}

export async function runLiveABBenchmark(
  mainKernel: RewindServerKernel,
  prompt?: string,
  injectFailureAtStep = 11,
  apiKey?: string,
  nvidiaApiKey?: string,
): Promise<BenchmarkComparisonReport> {
  const taskPrompt = (prompt ?? '').trim() || DEFAULT_BENCHMARK_PROMPT;
  const report: BenchmarkComparisonReport = {
    id: `bench_${crypto.randomBytes(3).toString('hex')}`,
    taskPrompt,
    model: getActiveLlmModel({ apiKey, nvidiaApiKey }),
    ranAt: Date.now(),
    status: 'running_restart',
    restartTrial: null,
    rewindTrial: null,
    timeSavedPercent: null,
    tokensSavedPercent: null,
  };

  mainKernel.setBenchmarkReport({ ...report });

  try {
    // Trial A: Naive Restart from Scratch
    const restartTrial = await runIsolatedTrial(
      'restart_from_scratch',
      taskPrompt,
      injectFailureAtStep,
      apiKey,
      nvidiaApiKey,
    );
    report.restartTrial = restartTrial;
    report.status = 'running_rewind';
    mainKernel.setBenchmarkReport({ ...report });

    // Trial B: Rewind to Last Safe Checkpoint
    const rewindTrial = await runIsolatedTrial(
      'rewind_checkpoint',
      taskPrompt,
      injectFailureAtStep,
      apiKey,
      nvidiaApiKey,
    );
    report.rewindTrial = rewindTrial;

    if (restartTrial.durationMs > 0) {
      report.timeSavedPercent = Math.round(
        ((restartTrial.durationMs - rewindTrial.durationMs) / restartTrial.durationMs) * 100,
      );
    }
    if (restartTrial.totalTokens > 0) {
      report.tokensSavedPercent = Math.round(
        ((restartTrial.totalTokens - rewindTrial.totalTokens) / restartTrial.totalTokens) * 100,
      );
    }

    report.status = 'completed';
    mainKernel.setBenchmarkReport({ ...report });
    return report;
  } catch (err) {
    report.status = 'failed';
    report.error = err instanceof Error ? err.message : String(err);
    mainKernel.setBenchmarkReport({ ...report });
    throw err;
  }
}
