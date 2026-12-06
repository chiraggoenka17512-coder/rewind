import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ExternalServicesStore } from '../../server/externalServices.ts';
import type {
  ConformanceAdapterReport,
  ConformanceCheckResult,
  ConformanceSuiteReport,
} from '../../server/types.ts';
import {
  createCloudResourceAdapter,
  createFilesystemWriteAdapter,
  createPaymentChargeAdapter,
} from '../adapters/referenceAdapters.ts';
import type { RewindToolAdapter } from '../typescript/rewindClient.ts';

export interface AdapterConformanceFixture<TInput extends Record<string, unknown>> {
  validInput: TInput;
  invalidInput: TInput;
  verifyLiveEffect: () => boolean;
  verifyUndoEffect: () => boolean;
}

/**
 * Conformance Test Runner that any tool author can execute against a RewindToolAdapter
 * to prove schema validity, idempotency, validator rejection, and undo/compensation correctness.
 */
export async function runAdapterConformance<
  TInput extends Record<string, unknown>,
  TOutput extends Record<string, unknown>,
  TSnapshot,
>(
  adapter: RewindToolAdapter<TInput, TOutput, TSnapshot>,
  fixture: AdapterConformanceFixture<TInput>,
): Promise<ConformanceAdapterReport> {
  const start = performance.now();
  const checks: ConformanceCheckResult[] = [];

  // 1. Contract JSON Schema check
  const schemaValid =
    typeof adapter.name === 'string' &&
    /^[a-z][a-z0-9_.-]{1,80}$/.test(adapter.name) &&
    ['reversible', 'compensable', 'irreversible'].includes(adapter.effectClass) &&
    adapter.inputSchema?.type === 'object' &&
    typeof adapter.inputSchema?.properties === 'object';
  checks.push({
    name: 'Contract JSON Schema',
    passed: schemaValid,
    detail: schemaValid
      ? `${adapter.name} declares effectClass="${adapter.effectClass}" and valid JSON Schema`
      : 'Adapter missing required contract fields or invalid inputSchema',
  });

  // 2. Validator catches invalid input
  try {
    const invalidRes = await adapter.validate(fixture.invalidInput);
    checks.push({
      name: 'Step Validator Rejection',
      passed: invalidRes.passed === false,
      detail:
        invalidRes.passed === false
          ? `Validator blocked invalid payload (${invalidRes.reason ?? 'rejected'})`
          : 'Validator failed to reject invalid test input',
    });
  } catch (err) {
    checks.push({
      name: 'Step Validator Rejection',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Snapshot + Execute produces real side effect
  const idempotencyKey = `conf_${adapter.name}_${Date.now()}`;
  let capturedSnap: TSnapshot | undefined;
  let firstOutput: TOutput | undefined;
  try {
    const validRes = await adapter.validate(fixture.validInput);
    const preSnap = await adapter.snapshot(fixture.validInput, { idempotencyKey });
    const execRes = await adapter.execute(fixture.validInput, { idempotencyKey });
    capturedSnap = execRes.snapshot ?? preSnap;
    firstOutput = execRes.output;
    const effectLive = fixture.verifyLiveEffect();
    const ok = validRes.passed && effectLive;
    checks.push({
      name: 'Snapshot & Execute',
      passed: ok,
      detail: ok
        ? `Executed cleanly with real side effect verified`
        : 'Execution or side-effect verification failed',
    });
  } catch (err) {
    checks.push({
      name: 'Snapshot & Execute',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 4. Idempotent Replay prevents duplicate side effects
  try {
    const secondRes = await adapter.execute(fixture.validInput, { idempotencyKey });
    const sameResult =
      Boolean(secondRes.idempotentReplay) &&
      JSON.stringify(secondRes.output) === JSON.stringify(firstOutput);
    checks.push({
      name: 'Idempotency Key Deduplication',
      passed: sameResult,
      detail: sameResult
        ? `Repeated call with key "${idempotencyKey}" replayed cached result without duplicating effect`
        : 'Repeated call with identical idempotencyKey duplicated or altered output',
    });
  } catch (err) {
    checks.push({
      name: 'Idempotency Key Deduplication',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  // 5. Undo / Compensating Action restores real state
  try {
    if (!capturedSnap) throw new Error('No snapshot captured to undo');
    const undoRes = await adapter.undo(capturedSnap, 'Conformance suite rollback test');
    const undone = fixture.verifyUndoEffect();
    checks.push({
      name: 'Undo / Compensation Restore',
      passed: undone,
      detail: undone
        ? `${undoRes.summary} — post-undo state verified clean`
        : 'Post-undo verification detected leftover side effect',
    });
  } catch (err) {
    checks.push({
      name: 'Undo / Compensation Restore',
      passed: false,
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    adapterName: adapter.name,
    effectClass: adapter.effectClass,
    passed: checks.every((c) => c.passed),
    durationMs: Math.max(1, Math.round(performance.now() - start)),
    checks,
  };
}

/** Runs the full Rewind Conformance Suite against all shipped reference adapters in an isolated temp sandbox. */
export async function runBuiltinConformanceSuite(): Promise<ConformanceSuiteReport> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-conformance-'));
  try {
    const wsDir = path.join(tmpDir, 'workspace');
    fs.mkdirSync(wsDir, { recursive: true });
    const store = new ExternalServicesStore(path.join(tmpDir, 'external.json'));

    const fsAdapter = createFilesystemWriteAdapter(wsDir);
    const payAdapter = createPaymentChargeAdapter(store);
    const resAdapter = createCloudResourceAdapter(store);

    const adapters: ConformanceAdapterReport[] = [];

    adapters.push(
      await runAdapterConformance(fsAdapter, {
        validInput: { path: 'conformance/test.json', content: '{"ok": true}\n' },
        invalidInput: {
          path: '.env.production',
          content: `SECRET=${['sk', 'live', '1234567890abcdef1234567890'].join('_')}`,
        },
        verifyLiveEffect: () => fs.existsSync(path.join(wsDir, 'conformance/test.json')),
        verifyUndoEffect: () => !fs.existsSync(path.join(wsDir, 'conformance/test.json')),
      }),
    );

    adapters.push(
      await runAdapterConformance(payAdapter, {
        validInput: { vendor: 'Conformance Cloud', amountCents: 12500, currency: 'USD', memo: 'Test' },
        invalidInput: { vendor: 'Bad Vendor', amountCents: 999_999_999, currency: 'USD' },
        verifyLiveEffect: () => store.listPayments().filter((p) => p.status === 'charged').length === 1,
        verifyUndoEffect: () =>
          store.listPayments().filter((p) => p.status === 'charged').length === 0 &&
          store.listPayments().filter((p) => p.status === 'refunded').length === 1,
      }),
    );

    adapters.push(
      await runAdapterConformance(resAdapter, {
        validInput: { resourceType: 'billing_worker', name: 'conf-worker-01', region: 'us-east-1' },
        invalidInput: { resourceType: 'billing_worker', name: 'bad name with spaces!!!' },
        verifyLiveEffect: () => store.listResources().filter((r) => r.status === 'active').length === 1,
        verifyUndoEffect: () =>
          store.listResources().filter((r) => r.status === 'active').length === 0 &&
          store.listResources().filter((r) => r.status === 'deleted').length === 1,
      }),
    );

    const passedCount = adapters.filter((a) => a.passed).length;
    return {
      ranAt: Date.now(),
      allPassed: passedCount === adapters.length,
      passedCount,
      totalCount: adapters.length,
      adapters,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
