import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runBuiltinConformanceSuite } from '../sdk/conformance/runConformance.ts';
import { RewindServerKernel } from './rewindServerKernel.ts';
import { assertSafePublicUrl, resolveWorkspacePath } from './security.ts';

function makeTempKernel() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-test-'));
  const workspaceRoot = path.join(dir, 'workspace');
  const stateFilePath = path.join(dir, 'state.json');
  const eventLogFilePath = path.join(dir, 'events.jsonl');
  const kernel = new RewindServerKernel({ workspaceRoot, stateFilePath, eventLogFilePath });
  return {
    dir,
    workspaceRoot,
    stateFilePath,
    eventLogFilePath,
    kernel,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

test('Real disk Tier 1 write + patch + LIFO undo restores exact bytes on disk', async () => {
  const { workspaceRoot, kernel, cleanup } = makeTempKernel();
  try {
    const originalConfig = fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8');

    const s1 = await kernel.executeToolCall('fs_write_file', {
      path: 'notes/release.txt',
      content: 'v1.0.0 release candidate\n',
    });
    assert.equal(s1.outcome, 'ok');
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'notes/release.txt')), true);

    const s2 = await kernel.executeToolCall('fs_patch_file', {
      path: 'config.json',
      find: '"retryLimit": 3',
      replace: '"retryLimit": 5',
    });
    assert.equal(s2.outcome, 'ok');
    assert.match(fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8'), /"retryLimit": 5/);

    const s3 = await kernel.executeToolCall('fs_patch_file', {
      path: 'config.json',
      find: 'NON_EXISTENT_SNIPPET',
      replace: 'nope',
    });
    assert.equal(s3.outcome, 'failed');

    await kernel.rewindToCheckpoint('chk_000', s3.errorReason ?? 'patch failed');

    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8'), originalConfig);
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'notes/release.txt')), false);
  } finally {
    cleanup();
  }
});

test('Real Ghost Mode temp-dir clone blocks broken TS syntax & secrets without touching disk, then promotes valid edit', async () => {
  const { workspaceRoot, kernel, cleanup } = makeTempKernel();
  try {
    const originalPricing = fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8');

    const badSyntax = await kernel.executeToolCall('ghost_apply_file', {
      path: 'src/pricing.ts',
      content: 'export function broken( { return 123;',
    });
    assert.equal(badSyntax.outcome, 'ghost_failed');
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), originalPricing);

    const secretLeak = await kernel.executeToolCall('ghost_apply_file', {
      path: 'src/pricing.ts',
      content: `export const KEY = "${['sk', 'live', '1234567890abcdef1234567890'].join('_')}";\n`,
    });
    assert.equal(secretLeak.outcome, 'ghost_failed');
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), originalPricing);

    // Rewind failed ghost attempts so Commit Point lineage is clean before promotion
    await kernel.rewindToCheckpoint('chk_000', 'Clear failed ghost checks');

    const validTs = 'export const TAX_RATE = 0.0825;\n';
    const goodGhost = await kernel.executeToolCall('ghost_apply_file', {
      path: 'src/pricing.ts',
      content: validTs,
    });
    assert.equal(goodGhost.outcome, 'awaiting_approval');
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), originalPricing);

    await kernel.promoteGhostCheckpoint(goodGhost.checkpoint.id);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), validTs);
  } finally {
    cleanup();
  }
});

test('Real MCP JSON-RPC 2.0 handler answers initialize, tools/list, tools/call, and rewind_to_checkpoint', async () => {
  const { kernel, cleanup } = makeTempKernel();
  try {
    const init = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26', clientInfo: { name: 'claude-code', version: '1.0' } },
    });
    assert.equal(init.httpStatus, 200);
    assert.equal((init.response?.result as Record<string, unknown>)?.protocolVersion, '2025-03-26');

    const list = await kernel.handleMcpJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const tools = ((list.response?.result as { tools: Array<{ name: string }> })?.tools ?? []).map(
      (t) => t.name,
    );
    assert.ok(tools.includes('fs_write_file'));
    assert.ok(tools.includes('ghost_apply_file'));
    assert.ok(tools.includes('rewind_to_checkpoint'));

    const callWrite = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'fs_write_file',
        arguments: { path: 'hello.md', content: 'from external coding agent\n' },
      },
    });
    assert.equal((callWrite.response?.result as { isError: boolean }).isError, false);
    assert.ok(kernel.getSnapshot().workspaceFiles.some((f) => f.path === 'hello.md'));

    const callRewind = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'rewind_to_checkpoint',
        arguments: { checkpointId: 'chk_000', reason: 'Agent rollback test' },
      },
    });
    assert.equal((callRewind.response?.result as { isError: boolean }).isError, false);
    assert.equal(kernel.getSnapshot().workspaceFiles.some((f) => f.path === 'hello.md'), false);
  } finally {
    cleanup();
  }
});

test('Security guards block path traversal and loopback/private SSRF URLs', async () => {
  assert.throws(() => resolveWorkspacePath('/tmp/ws', '../etc/passwd'), /ERR_PATH_OUTSIDE_WORKSPACE/);
  await assert.rejects(() => assertSafePublicUrl('http://127.0.0.1:3000/mcp'), /ERR_BLOCKED_IP/);
  await assert.rejects(() => assertSafePublicUrl('http://169.254.169.254/latest/meta-data/'), /ERR_BLOCKED_IP/);
  await assert.rejects(() => assertSafePublicUrl('http://localhost:8080'), /ERR_BLOCKED_HOST/);
  await assert.rejects(() => assertSafePublicUrl('file:///etc/passwd'), /ERR_UNSUPPORTED_SCHEME/);
});

test('Real compensating Payment refund & API Resource DELETE undo on LIFO rewind + step fault injection', async () => {
  const { kernel, cleanup } = makeTempKernel();
  try {
    const r1 = await kernel.executeToolCall('external_provision_resource', {
      resourceType: 'billing_worker',
      name: 'nova-worker-1',
      region: 'us-east-1',
    });
    assert.equal(r1.outcome, 'ok');

    const r2 = await kernel.executeToolCall('external_charge_payment', {
      vendor: 'Nova Cloud Systems',
      amountCents: 45000,
      currency: 'USD',
      memo: 'Onboarding deposit',
    });
    assert.equal(r2.outcome, 'ok');

    kernel.armStepFault(1, 'ERR_UPSTREAM_SETTLEMENT_LOCK (Step 3)');
    const r3 = await kernel.executeToolCall('fs_write_file', {
      path: 'reports/final.md',
      content: 'Should fail on armed fault\n',
    });
    assert.equal(r3.outcome, 'failed');

    const reverted = await kernel.rewindToCheckpoint(r1.checkpoint.id, 'Compensate failed tail');
    assert.equal(reverted.length, 1);
    assert.equal(reverted[0].id, r2.checkpoint.id);

    const afterPartial = kernel.getSnapshot();
    assert.equal(afterPartial.externalResources[0].status, 'active');
    assert.equal(afterPartial.externalPayments[0].status, 'refunded');
    assert.ok(afterPartial.externalPayments[0].refundId);

    await kernel.rewindToCheckpoint('chk_000', 'Full rollback');
    assert.equal(kernel.getSnapshot().externalResources[0].status, 'deleted');
  } finally {
    cleanup();
  }
});

test('Idempotency keys prevent duplicate charges & step leases block concurrent writers', async () => {
  const { kernel, cleanup } = makeTempKernel();
  try {
    const lease = kernel.acquireLease('worker-alpha', 20_000);

    // Concurrent call without lease MUST be blocked
    await assert.rejects(
      () =>
        kernel.executeToolCall('external_charge_payment', {
          vendor: 'Acme',
          amountCents: 1000,
        }),
      /ERR_LEASE_HELD/,
    );

    // Same idempotency key called twice produces only ONE real charge
    const first = await kernel.executeToolCall(
      'external_charge_payment',
      { vendor: 'Acme', amountCents: 25000 },
      { idempotencyKey: 'pay-order-99', leaseId: lease.leaseId },
    );
    const second = await kernel.executeToolCall(
      'external_charge_payment',
      { vendor: 'Acme', amountCents: 25000 },
      { idempotencyKey: 'pay-order-99', leaseId: lease.leaseId },
    );
    assert.equal(first.outcome, 'ok');
    assert.equal(second.checkpoint.idempotentReplay, true);
    assert.equal(kernel.getSnapshot().externalPayments.length, 1);
    assert.equal(kernel.getSnapshot().metrics.idempotentReplays, 1);

    kernel.releaseLease(lease.leaseId);
  } finally {
    cleanup();
  }
});

test('Step validators, Commit Point gate, Human Approval hook, and Compensation Failure escalation work end-to-end', async () => {
  const { kernel, cleanup } = makeTempKernel();
  try {
    // 1. Validator catches over-ceiling payment without executing charge
    kernel.updatePolicy({ maxPaymentCents: 50_000, requireHumanApprovalForIrreversible: true });
    const badPay = await kernel.executeToolCall('external_charge_payment', {
      vendor: 'Huge Corp',
      amountCents: 99_999,
    });
    assert.equal(badPay.outcome, 'failed');
    assert.equal(badPay.checkpoint.action.validatorResult?.passed, false);
    assert.equal(kernel.getSnapshot().externalPayments.length, 0);

    // 2. Commit Point refuses irreversible barrier flush while failed step is on active lineage
    await kernel.executeToolCall('http_webhook_post', {
      url: 'https://example.com/hook',
      payload: { ok: true },
    });
    await assert.rejects(() => kernel.flushCommitBarrier(), /ERR_COMMIT_POINT_BLOCKED/);

    // 3. Rewind failed step, queue clean webhook -> pauses for Human Approval Hook
    await kernel.rewindToCheckpoint('chk_000', 'Clear failed validator step');
    await kernel.executeToolCall('http_webhook_post', {
      url: 'https://example.com/hook',
      payload: { ok: true },
    });
    await kernel.flushCommitBarrier();
    const awaiting = kernel.getSnapshot();
    assert.equal(awaiting.status, 'awaiting_human_approval');
    assert.ok(awaiting.pendingApproval);
    kernel.rejectPendingAction(awaiting.pendingApproval!.id, 'Declined in test');

    // 4. Compensation failure escalates to human intervention with exact remaining effects
    await kernel.rewindToCheckpoint('chk_000', 'Clean slate');
    const p = await kernel.executeToolCall('external_charge_payment', {
      vendor: 'Stripe Cloud',
      amountCents: 15000,
    });
    const payId = String(p.checkpoint.action.output?.paymentId);
    kernel.externalServices.armCompensationFailure(payId, 'Bank settlement window closed');

    await assert.rejects(
      () => kernel.rewindToCheckpoint('chk_000', 'Trigger compensation failure'),
      /ERR_COMPENSATION_ESCALATED/,
    );
    const escalated = kernel.getSnapshot();
    assert.equal(escalated.status, 'needs_manual_intervention');
    assert.ok(escalated.manualIntervention);
    assert.equal(escalated.manualIntervention!.remainingEffects.length, 1);

    // Resolve escalation cleanly
    kernel.resolveManualIntervention('Refunded manually via Stripe dashboard');
    assert.equal(kernel.getSnapshot().manualIntervention?.resolved, true);
  } finally {
    cleanup();
  }
});

test('Crash recovery reloads last committed checkpoint from disk, persists JSONL event log, and Conformance Suite passes 100%', async () => {
  const { workspaceRoot, stateFilePath, eventLogFilePath, kernel, cleanup } = makeTempKernel();
  try {
    kernel.startTask('Deploy Q4 billing config');
    await kernel.executeToolCall('fs_write_file', {
      path: 'docs/crash-test.md',
      content: '# Persisted before crash\n',
    });

    // Simulate process restart while kernel status is still "running" on disk
    const restarted = new RewindServerKernel({ workspaceRoot, stateFilePath, eventLogFilePath });
    const snap = restarted.getSnapshot();
    assert.equal(snap.status, 'interrupted');
    assert.equal(snap.canResume, true);
    assert.equal(snap.resumedFromCheckpointId, 'chk_001');

    const resumed = restarted.prepareResume();
    assert.equal(resumed.resumeCheckpointId, 'chk_001');
    assert.equal(resumed.committedSummary.length, 1);

    // Durable append-only JSONL event log exists and parses cleanly
    const jsonlLines = restarted
      .readEventLogJsonl()
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    assert.ok(jsonlLines.length >= 3);
    assert.doesNotThrow(() => JSON.parse(jsonlLines[0]));

    // Built-in Tool Contract Conformance Suite passes all reference adapters
    const conformance = await runBuiltinConformanceSuite();
    assert.equal(conformance.allPassed, true);
    assert.equal(conformance.passedCount, 3);
  } finally {
    cleanup();
  }
});

test('Gate 1: Branch-scoped leases run concurrently on distinct branches while global & same-branch leases block', async () => {
  const { kernel, cleanup } = makeTempKernel();
  try {
    const branchA = kernel.forkBranch('branch_1', 'chk_000', 'agent-alpha');
    const branchB = kernel.forkBranch('branch_1', 'chk_000', 'agent-beta');

    // Acquire leases on two distinct speculative branches concurrently
    const leaseA = kernel.acquireLease('agent-alpha', 20_000, branchA.branchId);
    const leaseB = kernel.acquireLease('agent-beta', 20_000, branchB.branchId);
    assert.equal(leaseA.branchId, branchA.branchId);
    assert.equal(leaseB.branchId, branchB.branchId);
    assert.equal(kernel.getSnapshot().activeLeases.length, 2);

    // Same-branch duplicate lease or global lease MUST be blocked
    assert.throws(() => kernel.acquireLease('agent-gamma', 20_000, branchA.branchId), /ERR_LEASE_HELD/);
    assert.throws(() => kernel.acquireLease('global-runner', 20_000), /ERR_LEASE_HELD/);

    // Writing to branchA with leaseB fails, while matching lease succeeds
    await assert.rejects(
      () =>
        kernel.executeToolCall(
          'fs_write_file',
          { path: 'notes/a.txt', content: 'from alpha\n' },
          { branchId: branchA.branchId, leaseId: leaseB.leaseId },
        ),
      /ERR_LEASE_HELD/,
    );

    const writeA = await kernel.executeToolCall(
      'fs_write_file',
      { path: 'notes/a.txt', content: 'from alpha\n' },
      { branchId: branchA.branchId, agentId: 'agent-alpha', leaseId: leaseA.leaseId },
    );
    const writeB = await kernel.executeToolCall(
      'fs_write_file',
      { path: 'notes/b.txt', content: 'from beta\n' },
      { branchId: branchB.branchId, agentId: 'agent-beta', leaseId: leaseB.leaseId },
    );
    assert.equal(writeA.outcome, 'ok');
    assert.equal(writeB.outcome, 'ok');

    // Releasing leaseA keeps leaseB intact
    kernel.releaseLease(leaseA.leaseId);
    assert.equal(kernel.getSnapshot().activeLeases.length, 1);
    assert.equal(kernel.getSnapshot().activeLeases[0].leaseId, leaseB.leaseId);
    kernel.releaseLease(leaseB.leaseId);
    assert.equal(kernel.getSnapshot().activeLeases.length, 0);
  } finally {
    cleanup();
  }
});

test('Gate 1: Copy-on-Write branch overlays isolate reads, writes, patches, deletes, and discard without touching live workspace', async () => {
  const { dir, workspaceRoot, stateFilePath, eventLogFilePath, kernel, cleanup } = makeTempKernel();
  try {
    const liveConfigBefore = fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8');
    const liveReadmeBefore = fs.readFileSync(path.join(workspaceRoot, 'README.md'), 'utf8');

    const branchA = kernel.forkBranch('branch_1', 'chk_000', 'agent-a');
    const branchB = kernel.forkBranch('branch_1', 'chk_000', 'agent-b');

    // Branch A writes a new file, patches config.json, and deletes README.md
    const wA = await kernel.executeToolCall(
      'fs_write_file',
      { path: 'src/featureA.ts', content: 'export const featureA = true;\n' },
      { branchId: branchA.branchId, agentId: 'agent-a' },
    );
    assert.equal(wA.outcome, 'ok');
    assert.equal(wA.checkpoint.branchId, branchA.branchId);
    assert.equal(wA.checkpoint.agentId, 'agent-a');

    const pA = await kernel.executeToolCall(
      'fs_patch_file',
      { path: 'config.json', find: '"retryLimit": 3', replace: '"retryLimit": 9' },
      { branchId: branchA.branchId },
    );
    assert.equal(pA.outcome, 'ok');

    const dA = await kernel.executeToolCall(
      'fs_delete_file',
      { path: 'README.md' },
      { branchId: branchA.branchId },
    );
    assert.equal(dA.outcome, 'ok');

    // Live workspace MUST be completely untouched
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8'), liveConfigBefore);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'README.md'), 'utf8'), liveReadmeBefore);
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'src/featureA.ts')), false);

    // Branch A sees its patched config, its new file, and tombstone for README.md
    const readConfigA = await kernel.executeToolCall(
      'fs_read_file',
      { path: 'config.json' },
      { branchId: branchA.branchId },
    );
    assert.match(String(readConfigA.checkpoint.action.output?.content), /"retryLimit": 9/);

    const readDeletedA = await kernel.executeToolCall(
      'fs_read_file',
      { path: 'README.md' },
      { branchId: branchA.branchId },
    );
    assert.equal(readDeletedA.outcome, 'failed');
    assert.match(readDeletedA.errorReason ?? '', /ERR_ENOENT/);

    const listA = await kernel.executeToolCall('fs_list_files', {}, { branchId: branchA.branchId });
    const pathsA = (listA.checkpoint.action.output?.files as Array<{ path: string }>).map((f) => f.path);
    assert.ok(pathsA.includes('src/featureA.ts'));
    assert.equal(pathsA.includes('README.md'), false);

    // Branch B is completely isolated from Branch A's overlay and tombstones
    const readConfigB = await kernel.executeToolCall(
      'fs_read_file',
      { path: 'config.json' },
      { branchId: branchB.branchId },
    );
    assert.equal(readConfigB.checkpoint.action.output?.content, liveConfigBefore);

    const listB = await kernel.executeToolCall('fs_list_files', {}, { branchId: branchB.branchId });
    const pathsB = (listB.checkpoint.action.output?.files as Array<{ path: string }>).map((f) => f.path);
    assert.equal(pathsB.includes('src/featureA.ts'), false);
    assert.ok(pathsB.includes('README.md'));

    // Path traversal inside speculative branch is rejected
    const traversal = await kernel.executeToolCall(
      'fs_write_file',
      { path: '../escape.txt', content: 'nope' },
      { branchId: branchA.branchId },
    );
    assert.equal(traversal.outcome, 'failed');
    assert.match(traversal.errorReason ?? '', /ERR_PATH_OUTSIDE_WORKSPACE/);

    // Branches persist in state.json across kernel reload
    const reloaded = new RewindServerKernel({ workspaceRoot, stateFilePath, eventLogFilePath });
    assert.ok(reloaded.getSnapshot().branches[branchA.branchId]);
    assert.ok(reloaded.getSnapshot().branches[branchA.branchId].tombstones.includes('README.md'));

    // Discarding branchA removes its overlay directory without affecting live disk
    const overlayDir = path.join(dir, 'branches', branchA.branchId, 'overlay');
    assert.equal(fs.existsSync(overlayDir), true);
    const discarded = kernel.discardBranch(branchA.branchId);
    assert.equal(discarded.status, 'discarded');
    assert.equal(fs.existsSync(overlayDir), false);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'README.md'), 'utf8'), liveReadmeBefore);
  } finally {
    cleanup();
  }
});

test('Gate 2: Clean 3-way merge combines disjoint branch edits into live disk and LIFO rewind restores exact pre-merge state', async () => {
  const { workspaceRoot, kernel, cleanup } = makeTempKernel();
  try {
    const originalPricing = fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8');
    const branchA = kernel.forkBranch('branch_1', 'chk_000', 'agent-pricing');
    const branchB = kernel.forkBranch('branch_1', 'chk_000', 'agent-checkout');

    // Branch A adds a helper at the bottom of src/pricing.ts (without breaking existing exports)
    const pricingWithHelper = `${originalPricing}\nexport function formatUsd(cents: number): string {\n  return \`$\${(cents / 100).toFixed(2)}\`;\n}\n`;
    await kernel.executeToolCall(
      'fs_write_file',
      { path: 'src/pricing.ts', content: pricingWithHelper },
      { branchId: branchA.branchId },
    );

    // Branch B adds a new consumer file src/checkout.ts calling existing applyDiscountCents(number, number)
    const checkoutTs = [
      "import { applyDiscountCents } from './pricing.ts';",
      '',
      'export function computeOrderTotal(subtotalCents: number): number {',
      '  return applyDiscountCents(subtotalCents, 10);',
      '}',
      '',
    ].join('\n');
    await kernel.executeToolCall(
      'fs_write_file',
      { path: 'src/checkout.ts', content: checkoutTs },
      { branchId: branchB.branchId },
    );

    // Also test disjoint line edits in the same file (config.json)
    const patchA = await kernel.executeToolCall(
      'fs_patch_file',
      { path: 'config.json', find: '"retryLimit": 3', replace: '"retryLimit": 6' },
      { branchId: branchA.branchId },
    );
    const patchB = await kernel.executeToolCall(
      'fs_patch_file',
      { path: 'config.json', find: '"environment": "staging"', replace: '"environment": "production"' },
      { branchId: branchB.branchId },
    );
    assert.equal(patchA.outcome, 'ok');
    assert.equal(patchB.outcome, 'ok');

    const originalConfig = fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8');

    const { checkpoint: mergeChk, report } = await kernel.mergeSpeculativeBranches(
      [branchA.branchId, branchB.branchId],
      'branch_1',
    );
    assert.equal(report.passed, true);
    assert.equal(report.conflicts.length, 0);
    assert.equal(mergeChk.action.status, 'committed');
    assert.equal(mergeChk.mergeParentIds?.length, 3);

    // Verify merged files exist on live disk with both branches' edits combined
    const mergedConfig = fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8');
    assert.match(mergedConfig, /"retryLimit": 6/);
    assert.match(mergedConfig, /"environment": "production"/);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), pricingWithHelper);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/checkout.ts'), 'utf8'), checkoutTs);
    assert.equal(kernel.getSnapshot().branches[branchA.branchId].status, 'merged');
    assert.equal(kernel.getSnapshot().branches[branchB.branchId].status, 'merged');

    // Rewind the merge checkpoint and confirm exact pre-merge state is restored on disk
    const reverted = await kernel.rewindToCheckpoint('chk_000', 'Undo speculative merge');
    assert.equal(reverted.length, 1);
    assert.equal(reverted[0].id, mergeChk.id);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8'), originalConfig);
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), originalPricing);
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'src/checkout.ts')), false);
  } finally {
    cleanup();
  }
});

test('Gate 2: Semantic AST merge blocks overlapping edits, cross-file signature breaks, broken imports, and post-merge syntax errors without touching live disk', async () => {
  const { workspaceRoot, kernel, cleanup } = makeTempKernel();
  try {
    const originalPricing = fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8');
    const originalConfig = fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8');

    // 1. Direct overlapping line edit conflict
    const ovA = kernel.forkBranch('branch_1', 'chk_000', 'agent-1');
    const ovB = kernel.forkBranch('branch_1', 'chk_000', 'agent-2');
    const ovPatchA = await kernel.executeToolCall(
      'fs_patch_file',
      { path: 'config.json', find: '"retryLimit": 3', replace: '"retryLimit": 4' },
      { branchId: ovA.branchId },
    );
    const ovPatchB = await kernel.executeToolCall(
      'fs_patch_file',
      { path: 'config.json', find: '"retryLimit": 3', replace: '"retryLimit": 8' },
      { branchId: ovB.branchId },
    );
    assert.equal(ovPatchA.outcome, 'ok');
    assert.equal(ovPatchB.outcome, 'ok');

    const ovRes = await kernel.mergeSpeculativeBranches([ovA.branchId, ovB.branchId], 'branch_1');
    assert.equal(ovRes.report.passed, false);
    assert.equal(ovRes.checkpoint.action.status, 'merge_conflict');
    assert.ok(ovRes.report.conflicts.some((c) => c.kind === 'overlapping_edit' && c.file === 'config.json'));
    assert.equal(kernel.getSnapshot().branches[ovA.branchId].status, 'conflict_blocked');
    assert.equal(kernel.getSnapshot().branches[ovB.branchId].status, 'conflict_blocked');
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'config.json'), 'utf8'), originalConfig);

    // 2. Cross-file AST signature mismatch (Branch A adds required 3rd param; Branch B calls old 2-arg signature)
    const sigA = kernel.forkBranch('branch_1', 'chk_000', 'agent-refactor');
    const sigB = kernel.forkBranch('branch_1', 'chk_000', 'agent-caller');
    const sigPatchA = await kernel.executeToolCall(
      'fs_patch_file',
      {
        path: 'src/pricing.ts',
        find: 'export function applyDiscountCents(subtotalCents: number, percentOff: number): number {',
        replace:
          'export function applyDiscountCents(subtotalCents: number, percentOff: number, currency: string): number {',
      },
      { branchId: sigA.branchId },
    );
    assert.equal(sigPatchA.outcome, 'ok');
    const sigWriteB = await kernel.executeToolCall(
      'fs_write_file',
      {
        path: 'src/billing.ts',
        content: [
          "import { applyDiscountCents } from './pricing.ts';",
          'export function bill(amount: number): number {',
          '  return applyDiscountCents(amount, 15);',
          '}',
          '',
        ].join('\n'),
      },
      { branchId: sigB.branchId },
    );
    assert.equal(sigWriteB.outcome, 'ok');

    const sigRes = await kernel.mergeSpeculativeBranches([sigA.branchId, sigB.branchId], 'branch_1');
    assert.equal(sigRes.report.passed, false);
    assert.equal(sigRes.checkpoint.action.status, 'merge_conflict');
    assert.ok(
      sigRes.report.conflicts.some(
        (c) =>
          c.kind === 'signature_mismatch' &&
          c.file === 'src/billing.ts' &&
          c.symbol === 'applyDiscountCents',
      ),
    );
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), originalPricing);
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'src/billing.ts')), false);

    // 3. Cross-file broken import (Branch A removes export; Branch B imports removed export)
    const impA = kernel.forkBranch('branch_1', 'chk_000', 'agent-cleanup');
    const impB = kernel.forkBranch('branch_1', 'chk_000', 'agent-invoice');
    const impWriteA = await kernel.executeToolCall(
      'fs_write_file',
      {
        path: 'src/pricing.ts',
        content: 'export const DEFAULT_CURRENCY = "USD";\n',
      },
      { branchId: impA.branchId },
    );
    const impWriteB = await kernel.executeToolCall(
      'fs_write_file',
      {
        path: 'src/invoice.ts',
        content: [
          "import { applyDiscountCents } from './pricing.ts';",
          'export const discounted = applyDiscountCents(5000, 10);',
          '',
        ].join('\n'),
      },
      { branchId: impB.branchId },
    );
    assert.equal(impWriteA.outcome, 'ok');
    assert.equal(impWriteB.outcome, 'ok');

    const impRes = await kernel.mergeSpeculativeBranches([impA.branchId, impB.branchId], 'branch_1');
    assert.equal(impRes.report.passed, false);
    assert.equal(impRes.checkpoint.action.status, 'merge_conflict');
    assert.ok(
      impRes.report.conflicts.some(
        (c) =>
          c.kind === 'broken_import' &&
          c.file === 'src/invoice.ts' &&
          c.symbol === 'applyDiscountCents',
      ),
    );
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), originalPricing);
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'src/invoice.ts')), false);

    // 4. Post-merge syntax error caught by AST + esbuild.transform
    const synA = kernel.forkBranch('branch_1', 'chk_000', 'agent-syn-a');
    const synB = kernel.forkBranch('branch_1', 'chk_000', 'agent-syn-b');
    await kernel.executeToolCall(
      'fs_patch_file',
      {
        path: 'src/pricing.ts',
        find: 'export interface LineItem {',
        replace: 'export interface LineItem { /* broken',
      },
      { branchId: synA.branchId },
    );
    await kernel.executeToolCall(
      'fs_write_file',
      {
        path: 'src/notes.ts',
        content: 'export const ok = true;\n',
      },
      { branchId: synB.branchId },
    );
    const synRes = await kernel.mergeSpeculativeBranches([synA.branchId, synB.branchId], 'branch_1');
    assert.equal(synRes.report.passed, false);
    assert.equal(synRes.checkpoint.action.status, 'merge_conflict');
    assert.ok(synRes.report.conflicts.some((c) => c.kind === 'syntax_error' && c.file === 'src/pricing.ts'));
    assert.equal(fs.readFileSync(path.join(workspaceRoot, 'src/pricing.ts'), 'utf8'), originalPricing);
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'src/notes.ts')), false);
  } finally {
    cleanup();
  }
});

test('Gate 3: MCP meta-tools expose and execute rewind_fork_branch, rewind_merge_branches, and rewind_discard_branch', async () => {
  const { workspaceRoot, kernel, cleanup } = makeTempKernel();
  try {
    const listRes = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 101,
      method: 'tools/list',
    });
    const toolNames = (
      (listRes.response?.result as { tools: Array<{ name: string }> })?.tools ?? []
    ).map((t) => t.name);
    assert.ok(toolNames.includes('rewind_fork_branch'));
    assert.ok(toolNames.includes('rewind_merge_branches'));
    assert.ok(toolNames.includes('rewind_discard_branch'));

    // Fork two speculative branches via MCP
    const forkA = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 102,
      method: 'tools/call',
      params: {
        name: 'rewind_fork_branch',
        arguments: { parentBranchId: 'branch_1', baseCheckpointId: 'chk_000', agentId: 'mcp-agent-a' },
      },
    });
    const forkAData = JSON.parse(
      (forkA.response?.result as { content: Array<{ text: string }> }).content[0].text,
    );
    assert.equal(forkAData.output.branch.branchId, 'branch_2');

    const forkB = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 103,
      method: 'tools/call',
      params: {
        name: 'rewind_fork_branch',
        arguments: { agentId: 'mcp-agent-b' },
      },
    });
    const forkBData = JSON.parse(
      (forkB.response?.result as { content: Array<{ text: string }> }).content[0].text,
    );
    assert.equal(forkBData.output.branch.branchId, 'branch_3');

    // Write isolated files on branch_2 and branch_3 via MCP tools/call
    const writeA = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 104,
      method: 'tools/call',
      params: {
        name: 'fs_write_file',
        branchId: 'branch_2',
        agentId: 'mcp-agent-a',
        arguments: { path: 'src/mcpA.ts', content: 'export const mcpA = 1;\n' },
      },
    });
    assert.equal((writeA.response?.result as { isError: boolean }).isError, false);
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'src/mcpA.ts')), false);

    // Discard branch_3 via MCP
    const discardB = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 105,
      method: 'tools/call',
      params: {
        name: 'rewind_discard_branch',
        arguments: { branchId: 'branch_3' },
      },
    });
    const discardBData = JSON.parse(
      (discardB.response?.result as { content: Array<{ text: string }> }).content[0].text,
    );
    assert.equal(discardBData.output.branch.status, 'discarded');

    // Merge branch_2 into branch_1 via MCP
    const mergeA = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 106,
      method: 'tools/call',
      params: {
        name: 'rewind_merge_branches',
        arguments: { sourceBranchIds: ['branch_2'], targetBranchId: 'branch_1' },
      },
    });
    assert.equal((mergeA.response?.result as { isError: boolean }).isError, false);
    const mergeAData = JSON.parse(
      (mergeA.response?.result as { content: Array<{ text: string }> }).content[0].text,
    );
    assert.equal(mergeAData.semanticMergeReport.passed, true);
    assert.equal(mergeAData.status, 'committed');
    assert.equal(fs.existsSync(path.join(workspaceRoot, 'src/mcpA.ts')), true);
  } finally {
    cleanup();
  }
});

test('Gate 3: Parallel preset detects cross-file calculateTotal() signature_mismatch and AI micro-reconciler resolves + verifies via AST/esbuild', async () => {
  const { getParallelPresetById, runParallelSpeculativeAgents } = await import('./geminiAgent.ts');
  const preset = getParallelPresetById('Parallel Refactor: Pricing Signature + Checkout Caller');
  assert.ok(preset);
  assert.equal(preset.id, 'parallel-pricing-checkout-conflict');
  assert.equal(preset.tasks.length, 2);

  // Shared deterministic parallel executor mimicking Agent A (branch_2) + Agent B (branch_3)
  const executePresetBranches = async ({
    kernel,
    task,
    branchId,
    leaseId,
  }: {
    kernel: RewindServerKernel;
    task: { agentId: string; prompt: string };
    branchId: string;
    leaseId: string;
  }) => {
    if (task.agentId === 'agent-pricing-refactor') {
      const res = await kernel.executeToolCall(
        'fs_patch_file',
        {
          path: 'src/pricing.ts',
          find: 'export function calculateTotal(subtotal: number): number {\n  return Math.round(subtotal);\n}',
          replace:
            'export function calculateTotal(subtotal: number, regionTaxRate: number): number {\n  return Math.round(subtotal * (1 + regionTaxRate));\n}',
        },
        { caller: 'gemini_agent', leaseId, branchId, agentId: task.agentId },
      );
      assert.equal(res.outcome, 'ok');
      return { finalText: 'Updated calculateTotal() to require regionTaxRate.', stepsExecuted: 1 };
    }

    const res = await kernel.executeToolCall(
      'fs_write_file',
      {
        path: 'src/checkout.ts',
        content: [
          "import { calculateTotal } from './pricing.ts';",
          '',
          'export function buildCheckoutTotal(subtotal: number): number {',
          '  return calculateTotal(subtotal);',
          '}',
          '',
        ].join('\n'),
      },
      { caller: 'gemini_agent', leaseId, branchId, agentId: task.agentId },
    );
    assert.equal(res.outcome, 'ok');
    return { finalText: 'Created src/checkout.ts calling calculateTotal(subtotal).', stepsExecuted: 1 };
  };

  // Part A: With autoReconcile: false, AST gate blocks cross-file signature_mismatch without touching disk
  const envA = makeTempKernel();
  try {
    const originalPricing = fs.readFileSync(path.join(envA.workspaceRoot, 'src/pricing.ts'), 'utf8');
    const sseSnapshots: number[] = [];
    const unsubscribe = envA.kernel.subscribe((snap) => sseSnapshots.push(snap.checkpoints.length));

    const blockedRun = await runParallelSpeculativeAgents(envA.kernel, preset.tasks, {
      presetId: preset.id,
      autoReconcile: false,
      taskExecutor: executePresetBranches,
    });
    unsubscribe();

    assert.equal(blockedRun.branches[0].branchId, 'branch_2');
    assert.equal(blockedRun.branches[1].branchId, 'branch_3');
    assert.equal(blockedRun.report.passed, false);
    assert.equal(blockedRun.mergeCheckpoint.action.status, 'merge_conflict');
    assert.ok(
      blockedRun.report.conflicts.some(
        (c) =>
          c.kind === 'signature_mismatch' &&
          c.file === 'src/checkout.ts' &&
          c.symbol === 'calculateTotal',
      ),
    );
    // Live workspace MUST remain completely untouched
    assert.equal(
      fs.readFileSync(path.join(envA.workspaceRoot, 'src/pricing.ts'), 'utf8'),
      originalPricing,
    );
    assert.equal(fs.existsSync(path.join(envA.workspaceRoot, 'src/checkout.ts')), false);
    assert.ok(sseSnapshots.length >= 4);

    // Retry merge on conflict_blocked branches with autoReconcile: true (Gate 4 Inspector action)
    const retryResult = await envA.kernel.mergeSpeculativeBranches(
      ['branch_2', 'branch_3'],
      'branch_1',
      {
        autoReconcile: true,
        reconcilerFn: async () => ({
          resolvable: true,
          rationale: 'Updated checkout caller to pass regionTaxRate.',
          patchedFiles: {
            'src/checkout.ts': [
              "import { calculateTotal } from './pricing.ts';",
              '',
              'export function buildCheckoutTotal(subtotal: number, regionTaxRate = 0.0825): number {',
              '  return calculateTotal(subtotal, regionTaxRate);',
              '}',
              '',
            ].join('\n'),
          },
        }),
      },
    );
    assert.equal(retryResult.report.passed, true);
    assert.equal(retryResult.report.reconciledByAi, true);
    assert.equal(retryResult.checkpoint.action.status, 'committed');
  } finally {
    envA.cleanup();
  }

  // Part B: With autoReconcile: true, AI micro-reconciler receives ONLY conflicting signatures/diffs,
  // patches src/checkout.ts, passes AST + esbuild verification, commits to disk, and supports LIFO rewind
  const envB = makeTempKernel();
  try {
    const originalPricing = fs.readFileSync(path.join(envB.workspaceRoot, 'src/pricing.ts'), 'utf8');
    let observedPayloadFiles: string[] = [];
    let observedSymbols: Record<string, string[]> = {};

    const reconciledRun = await runParallelSpeculativeAgents(envB.kernel, preset.tasks, {
      presetId: preset.id,
      autoReconcile: true,
      taskExecutor: executePresetBranches,
      reconcilerFn: async (payload) => {
        observedPayloadFiles = payload.minimalDiffs.map((d) => d.file).sort();
        observedSymbols = payload.symbolSignatures;
        return {
          resolvable: true,
          rationale:
            'Updated buildCheckoutTotal in src/checkout.ts to accept an optional regionTaxRate (default 0.0825) and forward it to calculateTotal().',
          patchedFiles: {
            'src/checkout.ts': [
              "import { calculateTotal } from './pricing.ts';",
              '',
              'export function buildCheckoutTotal(subtotal: number, regionTaxRate = 0.0825): number {',
              '  return calculateTotal(subtotal, regionTaxRate);',
              '}',
              '',
            ].join('\n'),
          },
        };
      },
    });

    // Verify minimal payload scoping (only conflicting files, not unrelated README.md or config.json)
    assert.deepEqual(observedPayloadFiles, ['src/checkout.ts', 'src/pricing.ts']);
    assert.ok(observedSymbols['src/pricing.ts']?.some((s) => s.includes('regionTaxRate: number')));

    assert.equal(reconciledRun.report.passed, true);
    assert.equal(reconciledRun.report.reconciledByAi, true);
    assert.equal(reconciledRun.report.conflicts.length, 0);
    assert.equal(reconciledRun.mergeCheckpoint.action.status, 'committed');

    // Live workspace now contains BOTH Agent A's new pricing signature AND reconciled checkout caller
    const livePricing = fs.readFileSync(path.join(envB.workspaceRoot, 'src/pricing.ts'), 'utf8');
    const liveCheckout = fs.readFileSync(path.join(envB.workspaceRoot, 'src/checkout.ts'), 'utf8');
    assert.match(livePricing, /regionTaxRate: number/);
    assert.match(liveCheckout, /calculateTotal\(subtotal, regionTaxRate\)/);

    // LIFO rewind cleanly restores pre-merge state
    await envB.kernel.rewindToCheckpoint('chk_000', 'Undo reconciled parallel merge');
    assert.equal(
      fs.readFileSync(path.join(envB.workspaceRoot, 'src/pricing.ts'), 'utf8'),
      originalPricing,
    );
    assert.equal(fs.existsSync(path.join(envB.workspaceRoot, 'src/checkout.ts')), false);
  } finally {
    envB.cleanup();
  }

  // Part C: Unsafe or still-broken AI reconciler patches are strictly rejected by AST/path verification
  const envC = makeTempKernel();
  try {
    const originalPricing = fs.readFileSync(path.join(envC.workspaceRoot, 'src/pricing.ts'), 'utf8');
    const badPatchRun = await runParallelSpeculativeAgents(envC.kernel, preset.tasks, {
      presetId: preset.id,
      autoReconcile: true,
      taskExecutor: executePresetBranches,
      reconcilerFn: async () => ({
        resolvable: true,
        rationale: 'Attempt path traversal outside workspace',
        patchedFiles: {
          '../escape.ts': 'export const pwn = true;\n',
        },
      }),
    });

    assert.equal(badPatchRun.report.passed, false);
    assert.equal(badPatchRun.report.reconciledByAi, false);
    assert.match(badPatchRun.report.reconciliationNote ?? '', /disallowed or out-of-scope/);
    assert.equal(
      fs.readFileSync(path.join(envC.workspaceRoot, 'src/pricing.ts'), 'utf8'),
      originalPricing,
    );
    assert.equal(fs.existsSync(path.join(envC.workspaceRoot, 'src/checkout.ts')), false);
  } finally {
    envC.cleanup();
  }
});

test('Gate 3: Express REST routes /api/branches/* and /api/agent/run-parallel work end-to-end', async () => {
  const { createRewindApp } = await import('../server.ts');
  const { TenantManager } = await import('./tenantManager.ts');
  const { loadRuntimeConfig } = await import('./config.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-http-test-'));
  const prevDataDir = process.env.REWIND_DATA_DIR;
  const prevAuth = process.env.REWIND_MCP_TOKEN;
  const prevTenants = process.env.REWIND_TENANTS;
  process.env.REWIND_DATA_DIR = tmpDir;
  delete process.env.REWIND_MCP_TOKEN;
  delete process.env.REWIND_TENANTS;

  const runtimeConfig = loadRuntimeConfig();
  const tenants = new TenantManager(runtimeConfig);
  const app = createRewindApp(tenants, runtimeConfig);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. List parallel presets
    const presetsRes = await fetch(`${baseUrl}/api/agent/parallel-presets`);
    assert.equal(presetsRes.status, 200);
    const presetsJson = (await presetsRes.json()) as { presets: Array<{ id: string; name: string }> };
    assert.ok(
      presetsJson.presets.some(
        (p) => p.name === 'Parallel Refactor: Pricing Signature + Checkout Caller',
      ),
    );

    // 2. Fork two speculative branches
    const fork1 = await fetch(`${baseUrl}/api/branches/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'http-agent-1' }),
    });
    assert.equal(fork1.status, 201);
    const fork1Json = (await fork1.json()) as { branch: { branchId: string } };
    assert.equal(fork1Json.branch.branchId, 'branch_2');

    const fork2 = await fetch(`${baseUrl}/api/branches/fork`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId: 'http-agent-2' }),
    });
    assert.equal(fork2.status, 201);
    const fork2Json = (await fork2.json()) as { branch: { branchId: string } };
    assert.equal(fork2Json.branch.branchId, 'branch_3');

    // 3. Write disjoint files onto branch_2 via /api/tools/call with branchId
    const writeRes = await fetch(`${baseUrl}/api/tools/call`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        toolName: 'fs_write_file',
        branchId: 'branch_2',
        agentId: 'http-agent-1',
        args: { path: 'src/httpBranch.ts', content: 'export const viaHttp = 42;\n' },
      }),
    });
    assert.equal(writeRes.status, 200);

    // 4. Discard branch_3 via /api/branches/discard
    const discardRes = await fetch(`${baseUrl}/api/branches/discard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branchId: 'branch_3' }),
    });
    assert.equal(discardRes.status, 200);
    const discardJson = (await discardRes.json()) as { branch: { status: string } };
    assert.equal(discardJson.branch.status, 'discarded');

    // 5. Merge branch_2 via /api/branches/merge
    const mergeRes = await fetch(`${baseUrl}/api/branches/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceBranchIds: ['branch_2'], targetBranchId: 'branch_1' }),
    });
    assert.equal(mergeRes.status, 200);
    const mergeJson = (await mergeRes.json()) as {
      report: { passed: boolean };
      snapshot: { workspaceFiles: Array<{ path: string }> };
    };
    assert.equal(mergeJson.report.passed, true);
    assert.ok(mergeJson.snapshot.workspaceFiles.some((f) => f.path === 'src/httpBranch.ts'));

    // 6. Validate /api/agent/run-parallel rejects unknown preset cleanly with HTTP 400
    const badParallelRes = await fetch(`${baseUrl}/api/agent/run-parallel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ presetId: 'nonexistent-preset' }),
    });
    assert.equal(badParallelRes.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDataDir === undefined) delete process.env.REWIND_DATA_DIR;
    else process.env.REWIND_DATA_DIR = prevDataDir;
    if (prevAuth !== undefined) process.env.REWIND_MCP_TOKEN = prevAuth;
    if (prevTenants !== undefined) process.env.REWIND_TENANTS = prevTenants;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('BYOK Interactive Artifact Playground: safe preview serving, TS transpilation, path traversal block, simulate-failure LIFO self-heal, and zero key persistence', async () => {
  const { createRewindApp } = await import('../server.ts');
  const { TenantManager } = await import('./tenantManager.ts');
  const { loadRuntimeConfig } = await import('./config.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-artifact-test-'));
  const prevDataDir = process.env.REWIND_DATA_DIR;
  const prevAuth = process.env.REWIND_MCP_TOKEN;
  const prevTenants = process.env.REWIND_TENANTS;
  process.env.REWIND_DATA_DIR = tmpDir;
  delete process.env.REWIND_MCP_TOKEN;
  delete process.env.REWIND_TENANTS;

  const runtimeConfig = loadRuntimeConfig();
  const tenants = new TenantManager(runtimeConfig);
  const app = createRewindApp(tenants, runtimeConfig);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const fakeByokKey = 'TEST_EPHEMERAL_BYOK_KEY_DO_NOT_PERSIST_999';

    // 1. Seed a realistic baseline app artifact via fs_write_file (simulating generated output)
    const baselineState = JSON.stringify({ title: 'Invoice Tracker', invoices: [{ id: 1, cents: 4900 }] }, null, 2) + '\n';
    const baselineLogic = 'export function totalCents(items: Array<{ cents: number }>): number {\n  return items.reduce((sum, i) => sum + i.cents, 0);\n}\n';
    const baselineHtml = '<!DOCTYPE html><html><body><h1>Invoice Tracker</h1></body></html>\n';

    for (const [filePath, content] of [
      ['app-state.json', baselineState],
      ['app-logic.ts', baselineLogic],
      ['index.html', baselineHtml],
    ]) {
      const writeRes = await fetch(`${baseUrl}/api/tools/call`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Gemini-Api-Key': fakeByokKey,
        },
        body: JSON.stringify({ toolName: 'fs_write_file', args: { path: filePath, content } }),
      });
      assert.equal(writeRes.status, 200);
    }

    // 2. Verify GET /api/workspace/preview/* serves index.html, app-state.json, and transpiles app-logic.ts
    const htmlRes = await fetch(`${baseUrl}/api/workspace/preview/index.html`);
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(await htmlRes.text(), baselineHtml);

    const stateRes = await fetch(`${baseUrl}/api/workspace/preview/app-state.json`);
    assert.equal(stateRes.status, 200);
    assert.match(stateRes.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(await stateRes.text(), baselineState);

    const logicRes = await fetch(`${baseUrl}/api/workspace/preview/app-logic.ts`);
    assert.equal(logicRes.status, 200);
    assert.match(logicRes.headers.get('content-type') ?? '', /application\/javascript/);
    const compiledJs = await logicRes.text();
    assert.match(compiledJs, /function totalCents\(items\)/);
    assert.match(compiledJs, /export\s*\{[\s\S]*totalCents/);
    assert.ok(!compiledJs.includes(': number'), 'TypeScript annotations must be stripped by esbuild');

    // 3. Path traversal attempts must be strictly blocked by resolveWorkspacePath()
    const traversalRes = await fetch(`${baseUrl}/api/workspace/preview/%2e%2e%2fpackage.json`);
    assert.equal(traversalRes.status, 400);

    // 4. Simulate Step Failure & LIFO Rewind breaks mid-flight and self-heals exact baseline bytes
    const simRes = await fetch(`${baseUrl}/api/artifacts/simulate-failure`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Gemini-Api-Key': fakeByokKey,
      },
      body: JSON.stringify({ delayMs: 0 }),
    });
    assert.equal(simRes.status, 200);
    const simJson = (await simRes.json()) as { revertedCount: number; baselineCheckpointId: string };
    assert.ok(simJson.revertedCount >= 2);

    // Exact baseline files must be restored after LIFO self-heal
    const healedHtml = await (await fetch(`${baseUrl}/api/workspace/preview/index.html`)).text();
    const healedState = await (await fetch(`${baseUrl}/api/workspace/preview/app-state.json`)).text();
    assert.equal(healedHtml, baselineHtml);
    assert.equal(healedState, baselineState);

    // 5. Verify user-supplied X-Gemini-Api-Key was NEVER persisted to state.json or events.jsonl
    const stateFile = path.join(tmpDir, 'tenants', 'default', 'state.json');
    const eventsFile = path.join(tmpDir, 'tenants', 'default', 'events.jsonl');
    if (fs.existsSync(stateFile)) {
      assert.ok(
        !fs.readFileSync(stateFile, 'utf8').includes(fakeByokKey),
        'BYOK API key must never be persisted to state.json',
      );
    }
    if (fs.existsSync(eventsFile)) {
      assert.ok(
        !fs.readFileSync(eventsFile, 'utf8').includes(fakeByokKey),
        'BYOK API key must never be persisted to events.jsonl',
      );
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDataDir === undefined) delete process.env.REWIND_DATA_DIR;
    else process.env.REWIND_DATA_DIR = prevDataDir;
    if (prevAuth !== undefined) process.env.REWIND_MCP_TOKEN = prevAuth;
    if (prevTenants !== undefined) process.env.REWIND_TENANTS = prevTenants;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


