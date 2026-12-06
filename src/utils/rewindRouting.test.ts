import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyManualRewindToSession,
  applyOverrideForceDeleteToSession,
  getDefaultSelectedStepId,
  parseAppRoute,
} from './rewindRouting';
import { createWebsiteAuthSession } from '../data/rewindData';

test('parseAppRoute resolves landing, console, auth, and device link query params', () => {
  assert.deepEqual(parseAppRoute('/', ''), { page: 'landing' });
  assert.deepEqual(parseAppRoute('/app', ''), { page: 'console' });
  assert.deepEqual(parseAppRoute('/app/', ''), { page: 'console' });
  assert.deepEqual(parseAppRoute('/login', ''), { page: 'login' });
  assert.deepEqual(parseAppRoute('/signup', ''), { page: 'signup' });
  assert.deepEqual(parseAppRoute('/link', '?client=claude-code&device_code=RW-8492'), {
    page: 'link',
    clientKey: 'claude-code',
    deviceCode: 'RW-8492',
  });
  assert.deepEqual(parseAppRoute('/link', ''), {
    page: 'link',
    clientKey: 'claude-code',
    deviceCode: 'RW-8492',
  });
});

test('getDefaultSelectedStepId focuses the auto-reverted step (Step 07)', () => {
  const session = createWebsiteAuthSession();
  const defaultId = getDefaultSelectedStepId(session);
  const step = session.steps.find((s) => s.id === defaultId);
  assert.ok(step);
  assert.equal(step.stepNumber, '07');
  assert.equal(step.outcome, 'auto_reverted');
});

test('applyManualRewindToSession marks subsequent steps as manual_rewound', () => {
  const session = createWebsiteAuthSession();
  const backup2 = session.steps.find((s) => s.backupNumber === 2);
  assert.ok(backup2);

  const { updated, rewoundCount } = applyManualRewindToSession(session, backup2.id);
  assert.equal(updated.isModified, true);
  assert.ok(rewoundCount > 0);

  const backupIdx = updated.steps.findIndex((s) => s.id === backup2.id);
  for (let i = backupIdx + 1; i < updated.steps.length; i += 1) {
    assert.equal(updated.steps[i].outcome, 'manual_rewound');
  }
  assert.equal(updated.steps[backupIdx].outcome, 'backup');
});

test('applyOverrideForceDeleteToSession updates auto_reverted step to overridden', () => {
  const session = createWebsiteAuthSession();
  const caught = session.steps.find((s) => s.outcome === 'auto_reverted');
  assert.ok(caught);

  const updated = applyOverrideForceDeleteToSession(session, caught.id);
  const overridden = updated.steps.find((s) => s.id === caught.id);
  assert.ok(overridden);
  assert.equal(overridden.outcome, 'overridden');
  assert.equal(updated.isModified, true);
});
