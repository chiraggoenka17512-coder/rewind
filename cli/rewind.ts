#!/usr/bin/env tsx
/**
 * Rewind CLI — inspect, diff, replay, rewind, resume, and run conformance checks.
 *
 * Usage:
 *   npm run rewind -- status
 *   npm run rewind -- inspect [chk_003]
 *   npm run rewind -- diff chk_000 chk_004
 *   npm run rewind -- replay chk_002
 *   npm run rewind -- rewind chk_001 "Rollback broken step"
 *   npm run rewind -- resume
 *   npm run rewind -- events
 *   npm run rewind -- conformance
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBuiltinConformanceSuite } from '../sdk/conformance/runConformance.ts';
import { RewindClient } from '../sdk/typescript/rewindClient.ts';

export type McpClientTarget = 'antigravity' | 'cursor' | 'claude';

export function resolveClientMcpConfigPath(client: McpClientTarget): string {
  const home = os.homedir();
  if (client === 'antigravity') {
    return path.join(home, '.gemini', 'config', 'mcp_config.json');
  }
  if (client === 'cursor') {
    return path.join(home, '.cursor', 'mcp.json');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  return path.join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

export function installMcpClientConfig(options: {
  client: McpClientTarget;
  serverUrl?: string;
  token?: string;
  configPathOverride?: string;
}): { configPath: string; backupPath: string | null } {
  const configPath = options.configPathOverride ?? resolveClientMcpConfigPath(options.client);
  const serverUrl = (options.serverUrl ?? 'http://localhost:3000/mcp').trim();

  let backupPath: string | null = null;
  let existing: Record<string, unknown> = {};

  if (fs.existsSync(configPath)) {
    backupPath = `${configPath}.bak`;
    fs.copyFileSync(configPath, backupPath);
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existing = parsed as Record<string, unknown>;
      }
    } catch {
      existing = {};
    }
  }

  const prevServers =
    existing.mcpServers &&
    typeof existing.mcpServers === 'object' &&
    !Array.isArray(existing.mcpServers)
      ? (existing.mcpServers as Record<string, unknown>)
      : {};

  const entry: Record<string, unknown> =
    options.client === 'antigravity'
      ? { serverUrl }
      : options.client === 'cursor'
        ? { url: serverUrl }
        : { type: 'http', url: serverUrl };

  if (options.token?.trim()) {
    entry.headers = { Authorization: `Bearer ${options.token.trim()}` };
  }

  const nextConfig = {
    ...existing,
    mcpServers: {
      ...prevServers,
      rewind: entry,
    },
  };

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(nextConfig, null, 2) + '\n', 'utf8');
  return { configPath, backupPath };
}

function readFlagValue(args: string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const cur = args[i];
    if (cur === flag && args[i + 1]) return args[i + 1];
    if (cur.startsWith(`${flag}=`)) return cur.slice(flag.length + 1);
  }
  return undefined;
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] ?? 'help';
  const baseUrl = process.env.REWIND_URL ?? 'http://localhost:3000';
  const token = process.env.REWIND_MCP_TOKEN || undefined;
  const tenantId = process.env.REWIND_TENANT ?? 'default';

  if (cmd === 'init') {
    const flags = args.slice(1);
    const client: McpClientTarget | null = flags.includes('--antigravity')
      ? 'antigravity'
      : flags.includes('--cursor')
        ? 'cursor'
        : flags.includes('--claude')
          ? 'claude'
          : null;
    if (!client) {
      console.error('Usage: rewind init <--antigravity|--cursor|--claude> [--token <mcpToken>]');
      process.exit(1);
    }
    const mcpUrl = readFlagValue(flags, '--url') ?? `${baseUrl.replace(/\/+$/, '')}/mcp`;
    const cliToken = readFlagValue(flags, '--token') ?? token;
    const { configPath, backupPath } = installMcpClientConfig({
      client,
      serverUrl: mcpUrl,
      token: cliToken,
    });
    console.log(
      `Configured ${client} MCP in ${configPath} (backup: ${backupPath ?? 'none (new file)'})`,
    );
    return;
  }

  if (cmd === 'conformance') {
    const report = await runBuiltinConformanceSuite();
    console.log(`\nRewind Tool Contract Conformance (${report.passedCount}/${report.totalCount} passed)\n`);
    for (const adapter of report.adapters) {
      console.log(`  [${adapter.passed ? 'PASS' : 'FAIL'}] ${adapter.adapterName} (${adapter.effectClass}) · ${adapter.durationMs}ms`);
      for (const chk of adapter.checks) {
        console.log(`     ${chk.passed ? '✓' : '✗'} ${chk.name}: ${chk.detail}`);
      }
    }
    process.exit(report.allPassed ? 0 : 1);
  }

  const client = new RewindClient({ baseUrl, token, tenantId });

  if (cmd === 'status') {
    const snap = await client.getState();
    console.log(
      JSON.stringify(
        {
          tenantId: snap.tenantId,
          status: snap.status,
          canResume: snap.canResume,
          activeCheckpointId: snap.activeCheckpointId,
          activeBranchId: snap.activeBranchId,
          activeLease: snap.activeLease,
          checkpoints: snap.checkpoints.length,
          metrics: snap.metrics,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'inspect') {
    const snap = await client.getState();
    const targetId = args[1] ?? snap.activeCheckpointId;
    const chk = snap.checkpoints.find((c) => c.id === targetId);
    if (!chk) {
      console.error(`Checkpoint "${targetId}" not found.`);
      process.exit(1);
    }
    console.log(
      JSON.stringify(
        {
          id: chk.id,
          parentId: chk.parentId,
          branchId: chk.branchId,
          stepIndex: chk.stepIndex,
          idempotencyKey: chk.idempotencyKey,
          status: chk.action.status,
          toolName: chk.action.toolName,
          effectClass: chk.action.effectClass,
          validatorResult: chk.action.validatorResult,
          input: chk.action.input,
          output: chk.action.output,
          undoSummary: chk.action.undoSummary,
          error: chk.action.error,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (cmd === 'diff') {
    const snap = await client.getState();
    const fromId = args[1] ?? 'chk_000';
    const toId = args[2] ?? snap.activeCheckpointId;
    const fromChk = snap.checkpoints.find((c) => c.id === fromId);
    const toChk = snap.checkpoints.find((c) => c.id === toId);
    if (!fromChk?.stateSnapshot || !toChk?.stateSnapshot) {
      console.error(`Snapshots not available for ${fromId} -> ${toId}.`);
      process.exit(1);
    }
    const allFiles = Array.from(
      new Set([...Object.keys(fromChk.stateSnapshot.files), ...Object.keys(toChk.stateSnapshot.files)]),
    ).sort();
    const changedFiles = allFiles.filter(
      (f) => fromChk.stateSnapshot!.files[f] !== toChk.stateSnapshot!.files[f],
    );
    console.log(`Diff ${fromId} -> ${toId}`);
    console.log(`Changed files (${changedFiles.length}):`, changedFiles);
    console.log(
      `Payments: ${fromChk.stateSnapshot.payments.length} -> ${toChk.stateSnapshot.payments.length}`,
    );
    console.log(
      `Resources: ${fromChk.stateSnapshot.resources.length} -> ${toChk.stateSnapshot.resources.length}`,
    );
    return;
  }

  if (cmd === 'replay') {
    const targetId = args[1];
    if (!targetId) {
      console.error('Usage: rewind replay <checkpointId>');
      process.exit(1);
    }
    const res = await client.replayCheckpoint(targetId);
    console.log(`Replayed ${targetId}. Active head: ${res.snapshot.activeCheckpointId}`);
    return;
  }

  if (cmd === 'rewind') {
    const targetId = args[1] ?? 'chk_000';
    const reason = args.slice(2).join(' ') || `CLI rewind to ${targetId}`;
    const res = await client.rewindToCheckpoint(targetId, reason);
    console.log(`Rewound to ${targetId}. Reverted ${res.revertedCount} step(s).`);
    return;
  }

  if (cmd === 'resume') {
    const res = await client.resumeTask();
    console.log(`Resumed task cleanly. Active head: ${res.snapshot.activeCheckpointId}`);
    console.log(res.finalText);
    return;
  }

  if (cmd === 'events') {
    const snap = await client.getState();
    for (const evt of snap.eventLog) {
      console.log(
        `${new Date(evt.timestamp).toISOString()} [${evt.kind}] ${evt.title} — ${evt.detail}`,
      );
    }
    return;
  }

  console.log(`Rewind CLI
Commands:
  init <--antigravity|--cursor|--claude> [--token <tok>]  Configure client MCP config (.bak backup created)
  status                         Show runtime state, lease, and reliability metrics
  inspect [checkpointId]         Inspect checkpoint payload, validator, and undo record
  diff <fromId> <toId>           Compare files, payments, and resources between checkpoints
  replay <checkpointId>          Replay a recorded checkpoint step against the live runtime
  rewind <checkpointId> [reason] Execute LIFO compensating rollback to checkpoint
  resume                         Resume an interrupted task from its last committed checkpoint
  events                         Print append-only runtime event log
  conformance                    Run the Rewind Tool Contract Conformance Test Suite`);
}

const isCliEntry =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
