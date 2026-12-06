import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ApiResourceRecord, PaymentRecord } from './types.ts';

interface PersistedExternalServices {
  payments: PaymentRecord[];
  resources: ApiResourceRecord[];
}

export class ExternalServicesStore {
  private readonly filePath: string;
  private payments: PaymentRecord[] = [];
  private resources: ApiResourceRecord[] = [];
  private armedCompensationFailures = new Map<string, string>();

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) {
      this.save();
      return;
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.filePath, 'utf8'),
      ) as Partial<PersistedExternalServices>;
      this.payments = Array.isArray(parsed.payments) ? parsed.payments : [];
      this.resources = Array.isArray(parsed.resources) ? parsed.resources : [];
    } catch {
      this.payments = [];
      this.resources = [];
      this.save();
    }
  }

  private save(): void {
    const payload: PersistedExternalServices = {
      payments: this.payments,
      resources: this.resources,
    };
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  /** Arms a one-shot compensation failure on a specific payment or resource ID (for testing & chaos validation). */
  armCompensationFailure(targetId: string, reason: string): void {
    this.armedCompensationFailures.set(targetId.trim(), reason);
  }

  clearCompensationFailures(): void {
    this.armedCompensationFailures.clear();
  }

  listPayments(): PaymentRecord[] {
    return this.payments.map((p) => ({ ...p }));
  }

  listResources(): ApiResourceRecord[] {
    return this.resources.map((r) => ({ ...r }));
  }

  chargePayment(input: {
    vendor: string;
    amountCents: number;
    currency?: string;
    memo?: string;
    idempotencyKey?: string;
  }): { record: PaymentRecord; idempotentReplay: boolean } {
    const cleanKey = input.idempotencyKey?.trim() || undefined;
    if (cleanKey) {
      const existing = this.payments.find(
        (p) => p.idempotencyKey === cleanKey && p.status === 'charged',
      );
      if (existing) {
        return { record: { ...existing }, idempotentReplay: true };
      }
    }

    const vendor = String(input.vendor ?? '').trim().slice(0, 120);
    if (!vendor) {
      throw new Error('ERR_INVALID_PAYMENT: vendor name is required.');
    }
    const rawAmount = Number(input.amountCents);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > 100_000_000) {
      throw new Error(
        'ERR_INVALID_PAYMENT: amountCents must be a positive integer up to 100,000,000.',
      );
    }
    const amountCents = Math.round(rawAmount);
    const currency =
      String(input.currency ?? 'USD')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z]/g, '')
        .slice(0, 3) || 'USD';
    const memo = String(input.memo ?? 'Agent operational charge').trim().slice(0, 200);

    const record: PaymentRecord = {
      id: `pay_${crypto.randomBytes(4).toString('hex')}`,
      vendor,
      amountCents,
      currency,
      memo,
      idempotencyKey: cleanKey,
      status: 'charged',
      createdAt: Date.now(),
    };
    this.payments.push(record);
    this.save();
    return { record: { ...record }, idempotentReplay: false };
  }

  refundPayment(
    paymentId: string,
    reason = 'Compensating undo on Rewind rollback',
  ): PaymentRecord {
    const cleanId = String(paymentId ?? '').trim();
    const armedErr = this.armedCompensationFailures.get(cleanId);
    if (armedErr) {
      this.armedCompensationFailures.delete(cleanId);
      throw new Error(`ERR_COMPENSATION_FAILED: ${armedErr}`);
    }
    const target = this.payments.find((p) => p.id === cleanId);
    if (!target) {
      throw new Error(`ERR_PAYMENT_NOT_FOUND: Payment "${cleanId}" does not exist.`);
    }
    if (target.status === 'refunded') {
      return { ...target };
    }
    target.status = 'refunded';
    target.refundId = `ref_${crypto.randomBytes(4).toString('hex')}`;
    target.refundReason = String(reason).slice(0, 240);
    target.refundedAt = Date.now();
    this.save();
    return { ...target };
  }

  createResource(input: {
    resourceType: string;
    name: string;
    region?: string;
    idempotencyKey?: string;
  }): { record: ApiResourceRecord; idempotentReplay: boolean } {
    const cleanKey = input.idempotencyKey?.trim() || undefined;
    if (cleanKey) {
      const existing = this.resources.find(
        (r) => r.idempotencyKey === cleanKey && r.status === 'active',
      );
      if (existing) {
        return { record: { ...existing }, idempotentReplay: true };
      }
    }

    const resourceType = String(input.resourceType ?? '').trim().slice(0, 64);
    const name = String(input.name ?? '').trim().slice(0, 120);
    if (!resourceType || !name) {
      throw new Error('ERR_INVALID_RESOURCE: resourceType and name are required.');
    }
    const region = String(input.region ?? 'us-east-1').trim().slice(0, 48) || 'us-east-1';

    const record: ApiResourceRecord = {
      id: `res_${crypto.randomBytes(4).toString('hex')}`,
      resourceType,
      name,
      region,
      idempotencyKey: cleanKey,
      status: 'active',
      createdAt: Date.now(),
    };
    this.resources.push(record);
    this.save();
    return { record: { ...record }, idempotentReplay: false };
  }

  deleteResource(resourceId: string): ApiResourceRecord {
    const cleanId = String(resourceId ?? '').trim();
    const armedErr = this.armedCompensationFailures.get(cleanId);
    if (armedErr) {
      this.armedCompensationFailures.delete(cleanId);
      throw new Error(`ERR_COMPENSATION_FAILED: ${armedErr}`);
    }
    const target = this.resources.find((r) => r.id === cleanId);
    if (!target) {
      throw new Error(`ERR_RESOURCE_NOT_FOUND: API resource "${cleanId}" does not exist.`);
    }
    if (target.status === 'deleted') {
      return { ...target };
    }
    target.status = 'deleted';
    target.deletedAt = Date.now();
    this.save();
    return { ...target };
  }

  reset(): void {
    this.payments = [];
    this.resources = [];
    this.armedCompensationFailures.clear();
    this.save();
  }
}
