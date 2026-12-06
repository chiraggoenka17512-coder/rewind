import type { RewindSession } from '../data/rewindData';

export type AppRoute =
  | { page: 'landing' }
  | { page: 'console' }
  | { page: 'login' }
  | { page: 'signup' }
  | { page: 'link'; clientKey: string; deviceCode: string };

export function parseAppRoute(pathname: string, search: string): AppRoute {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  if (cleanPath === '/app' || cleanPath.startsWith('/app/')) {
    return { page: 'console' };
  }
  if (cleanPath === '/login') {
    return { page: 'login' };
  }
  if (cleanPath === '/signup') {
    return { page: 'signup' };
  }
  if (cleanPath === '/link') {
    const params = new URLSearchParams(search);
    const clientKey = (params.get('client') || 'claude-code').trim() || 'claude-code';
    const deviceCode = (params.get('device_code') || 'RW-8492').trim() || 'RW-8492';
    return { page: 'link', clientKey, deviceCode };
  }
  return { page: 'landing' };
}

export function getDefaultSelectedStepId(session: RewindSession): string {
  const caught = session.steps.find((s) => s.outcome === 'auto_reverted');
  if (caught) return caught.id;
  return session.steps[session.steps.length - 1]?.id ?? '';
}

export function applyManualRewindToSession(
  session: RewindSession,
  targetStepId: string,
): { updated: RewindSession; rewoundCount: number; targetStepNumber: string } {
  const targetIdx = session.steps.findIndex((s) => s.id === targetStepId);
  if (targetIdx < 0) {
    return { updated: session, rewoundCount: 0, targetStepNumber: '' };
  }

  let rewoundCount = 0;
  const targetStep = session.steps[targetIdx];
  const nextSteps = session.steps.map((step, idx) => {
    if (idx <= targetIdx) return step;
    if (step.outcome === 'manual_rewound') return step;
    rewoundCount += 1;
    return {
      ...step,
      outcome: 'manual_rewound' as const,
      statusLabel: `Rewound past Step ${targetStep.stepNumber}`,
      subtitle: `Undone when you manually rewound to Step ${targetStep.stepNumber}`,
      whatHappenedNext: `Rewound back to Step ${targetStep.stepNumber}. Workspace state matches ${targetStep.backupNumber ? `Backup #${targetStep.backupNumber}` : `Step ${targetStep.stepNumber}`}.`,
    };
  });

  return {
    updated: {
      ...session,
      isModified: true,
      steps: nextSteps,
    },
    rewoundCount,
    targetStepNumber: targetStep.stepNumber,
  };
}

export function applyOverrideForceDeleteToSession(
  session: RewindSession,
  stepId: string,
): RewindSession {
  return {
    ...session,
    isModified: true,
    steps: session.steps.map((step) => {
      if (step.id !== stepId) return step;
      return {
        ...step,
        outcome: 'overridden' as const,
        statusLabel: 'Manual Override Applied',
        subtitle: `You overrode Rewind and allowed deletion of ${step.fileName}`,
        whatRewindDid: `Rewind originally caught and reverted this deletion in Ghost Sandbox, then applied your manual override to force-delete ${step.filePath}.`,
        whatHappenedNext: `Override recorded in audit log. You can still rewind to Backup #${step.revertedToBackup ?? 2} at any time.`,
      };
    }),
  };
}

export function generateRandomDeviceCode(): string {
  const num = Math.floor(1000 + Math.random() * 9000);
  return `RW-${num}`;
}
