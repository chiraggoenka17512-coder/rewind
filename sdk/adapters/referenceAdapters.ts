import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_RUNTIME_POLICY } from '../../server/config.ts';
import type { ExternalServicesStore } from '../../server/externalServices.ts';
import { resolveWorkspacePath } from '../../server/security.ts';
import type { RuntimePolicy } from '../../server/types.ts';
import { runStepValidator } from '../../server/validators.ts';
import { defineTool, type RewindToolAdapter, type RewindToolContext } from '../typescript/rewindClient.ts';

/** Reference Adapter 1: Reversible Local Filesystem Write Adapter */
export function createFilesystemWriteAdapter(
  workspaceRoot: string,
  policy: RuntimePolicy = DEFAULT_RUNTIME_POLICY,
): RewindToolAdapter<
  { path: string; content: string },
  { path: string; sizeBytes: number; written: boolean },
  { path: string; existed: boolean; previousContent: string | null }
> {
  const seenKeys = new Map<string, { path: string; sizeBytes: number; written: boolean }>();

  const executeWrite = async (
    input: { path: string; content: string },
    ctx: RewindToolContext,
  ) => {
    const cached = seenKeys.get(ctx.idempotencyKey);
    if (cached) {
      return { output: cached, idempotentReplay: true };
    }
    const { absolutePath, normalizedRelPath } = resolveWorkspacePath(workspaceRoot, input.path);
    const existed = fs.existsSync(absolutePath);
    const snap = {
      path: normalizedRelPath,
      existed,
      previousContent: existed ? fs.readFileSync(absolutePath, 'utf8') : null,
    };
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, input.content, 'utf8');
    const output = {
      path: normalizedRelPath,
      sizeBytes: Buffer.byteLength(input.content, 'utf8'),
      written: true,
    };
    seenKeys.set(ctx.idempotencyKey, output);
    return { output, snapshot: snap };
  };

  return defineTool({
    name: 'fs_write_file',
    displayName: 'Filesystem Write Adapter',
    description:
      'Reversible file write with exact pre-byte snapshot, syntax/secret validation, and exact disk restore on undo.',
    effectClass: 'reversible',
    tier: 'reversible',
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['path', 'content'],
    },
    async validate(input) {
      return runStepValidator('fs_write_file', input, policy);
    },
    snapshot(input) {
      const { absolutePath, normalizedRelPath } = resolveWorkspacePath(workspaceRoot, input.path);
      const existed = fs.existsSync(absolutePath);
      const previousContent = existed ? fs.readFileSync(absolutePath, 'utf8') : null;
      return { path: normalizedRelPath, existed, previousContent };
    },
    execute: executeWrite,
    async undo(snapshot) {
      const { absolutePath, normalizedRelPath } = resolveWorkspacePath(workspaceRoot, snapshot.path);
      if (snapshot.existed && typeof snapshot.previousContent === 'string') {
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, snapshot.previousContent, 'utf8');
        return { summary: `Restored ${normalizedRelPath} to prior bytes` };
      }
      if (fs.existsSync(absolutePath)) {
        fs.unlinkSync(absolutePath);
      }
      return { summary: `Removed created file ${normalizedRelPath}` };
    },
    async replay(input, ctx) {
      const { output } = await executeWrite(input, ctx);
      return { output };
    },
  });
}

/** Reference Adapter 2: Compensable Payment API Adapter (Charge -> Refund) */
export function createPaymentChargeAdapter(
  store: ExternalServicesStore,
  policy: RuntimePolicy = DEFAULT_RUNTIME_POLICY,
): RewindToolAdapter<
  { vendor: string; amountCents: number; currency?: string; memo?: string },
  { paymentId: string; status: string; amountCents: number },
  { paymentId: string; vendor: string; amountCents: number }
> {
  const executeCharge = async (
    input: { vendor: string; amountCents: number; currency?: string; memo?: string },
    ctx: RewindToolContext,
  ) => {
    const { record, idempotentReplay } = store.chargePayment({
      ...input,
      idempotencyKey: ctx.idempotencyKey,
    });
    return {
      output: { paymentId: record.id, status: record.status, amountCents: record.amountCents },
      snapshot: { paymentId: record.id, vendor: record.vendor, amountCents: record.amountCents },
      idempotentReplay,
    };
  };

  return defineTool({
    name: 'external_charge_payment',
    displayName: 'Payment API Charge Adapter',
    description:
      'Compensable payment adapter with idempotency keys, policy ceiling checks, and compensating POST /refund undo.',
    effectClass: 'compensable',
    tier: 'reversible',
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        vendor: { type: 'string' },
        amountCents: { type: 'integer' },
        currency: { type: 'string' },
        memo: { type: 'string' },
      },
      required: ['vendor', 'amountCents'],
    },
    async validate(input) {
      return runStepValidator('external_charge_payment', input, policy);
    },
    snapshot(input) {
      return { paymentId: '', vendor: input.vendor, amountCents: input.amountCents };
    },
    execute: executeCharge,
    async undo(snapshot, reason) {
      const refunded = store.refundPayment(snapshot.paymentId, reason);
      return { summary: `Refunded payment ${refunded.id} (${refunded.refundId})` };
    },
    async replay(input, ctx) {
      const { output } = await executeCharge(input, ctx);
      return { output };
    },
  });
}

/** Reference Adapter 3: Compensable Cloud Resource API Adapter (Create -> DELETE) */
export function createCloudResourceAdapter(
  store: ExternalServicesStore,
  policy: RuntimePolicy = DEFAULT_RUNTIME_POLICY,
): RewindToolAdapter<
  { resourceType: string; name: string; region?: string },
  { resourceId: string; status: string; name: string },
  { resourceId: string; name: string }
> {
  const executeProvision = async (
    input: { resourceType: string; name: string; region?: string },
    ctx: RewindToolContext,
  ) => {
    const { record, idempotentReplay } = store.createResource({
      ...input,
      idempotencyKey: ctx.idempotencyKey,
    });
    return {
      output: { resourceId: record.id, status: record.status, name: record.name },
      snapshot: { resourceId: record.id, name: record.name },
      idempotentReplay,
    };
  };

  return defineTool({
    name: 'external_provision_resource',
    displayName: 'Cloud Resource Provision Adapter',
    description:
      'Compensable cloud provisioning adapter with idempotency keys and compensating DELETE undo.',
    effectClass: 'compensable',
    tier: 'reversible',
    capabilities: { snapshot: true, undo: true, replay: true, validator: true, idempotent: true },
    inputSchema: {
      type: 'object',
      properties: {
        resourceType: { type: 'string' },
        name: { type: 'string' },
        region: { type: 'string' },
      },
      required: ['resourceType', 'name'],
    },
    async validate(input) {
      return runStepValidator('external_provision_resource', input, policy);
    },
    snapshot(input) {
      return { resourceId: '', name: input.name };
    },
    execute: executeProvision,
    async undo(snapshot) {
      const deleted = store.deleteResource(snapshot.resourceId);
      return { summary: `Deleted cloud resource ${deleted.id} (${deleted.name})` };
    },
    async replay(input, ctx) {
      const { output } = await executeProvision(input, ctx);
      return { output };
    },
  });
}
