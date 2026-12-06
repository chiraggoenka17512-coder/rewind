import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Type } from '@google/genai';
import { transform } from 'esbuild';
import { getGeminiModel } from './config.ts';
import { generateStructuredJson, resolveLlmTarget } from './llmProvider.ts';
import { matchesProtectedPattern, resolveWorkspacePath, scanForSecrets } from './security.ts';
import type {
  GhostAssertionResult,
  GhostVerificationResult,
  RuntimePolicy,
  WorkspaceFileEntry,
} from './types.ts';

export const ARTIFACT_GENERATOR_MODEL = getGeminiModel();

const STARTER_FILES: Record<string, string> = {
  'README.md': `# Rewind Live Workspace

This directory is a real filesystem workspace mounted behind the Rewind MCP Gateway.
Every file edit, patch, deletion, and Ghost Mode rehearsal runs against real files on disk here.
`,
  'config.json': JSON.stringify(
    {
      service: 'checkout-worker',
      environment: 'staging',
      retryLimit: 3,
      timeoutMs: 5000,
    },
    null,
    2,
  ) + '\n',
  'src/pricing.ts': `export interface LineItem {
  sku: string;
  unitPriceCents: number;
  quantity: number;
}

export function calculateSubtotalCents(items: LineItem[]): number {
  return items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0);
}

export function applyDiscountCents(subtotalCents: number, percentOff: number): number {
  if (percentOff < 0 || percentOff > 100) {
    throw new Error('Discount percentage must be between 0 and 100');
  }
  return Math.round(subtotalCents * (1 - percentOff / 100));
}

export function calculateTotal(subtotal: number): number {
  return Math.round(subtotal);
}
`,
};

export function ensureWorkspaceInitialized(workspaceRoot: string): void {
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const existing = listWorkspaceFiles(workspaceRoot);
  if (existing.length === 0) {
    seedStarterFiles(workspaceRoot);
  }
}

export function resetWorkspaceToStarter(workspaceRoot: string): void {
  if (fs.existsSync(workspaceRoot)) {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  }
  fs.mkdirSync(workspaceRoot, { recursive: true });
  seedStarterFiles(workspaceRoot);
}

function seedStarterFiles(workspaceRoot: string): void {
  for (const [relPath, content] of Object.entries(STARTER_FILES)) {
    const { absolutePath } = resolveWorkspacePath(workspaceRoot, relPath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
    fs.writeFileSync(absolutePath, content, 'utf8');
  }
}

export function listWorkspaceFiles(workspaceRoot: string): WorkspaceFileEntry[] {
  if (!fs.existsSync(workspaceRoot)) return [];
  const results: WorkspaceFileEntry[] = [];
  const MAX_FILES = 400;

  const walk = (dir: string) => {
    if (results.length >= MAX_FILES) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= MAX_FILES) break;
      if (entry.name.startsWith('.git') || entry.name === 'node_modules') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        const rel = path.relative(workspaceRoot, full).split(path.sep).join('/');
        const content = stat.size <= 256 * 1024 ? fs.readFileSync(full, 'utf8') : '[Binary or large file]';
        results.push({
          path: rel,
          sizeBytes: stat.size,
          updatedAt: stat.mtimeMs,
          content,
        });
      }
    }
  };

  walk(workspaceRoot);
  return results.sort((a, b) => a.path.localeCompare(b.path));
}

export function buildUnifiedDiff(
  filePath: string,
  before: string | null,
  after: string | null,
): string {
  const beforeLines = before === null ? [] : before.split('\n');
  const afterLines = after === null ? [] : after.split('\n');
  const out: string[] = [
    `--- ${before === null ? '/dev/null' : `a/${filePath}`}`,
    `+++ ${after === null ? '/dev/null' : `b/${filePath}`}`,
  ];

  const maxLen = Math.max(beforeLines.length, afterLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    const b = beforeLines[i];
    const a = afterLines[i];
    if (b === a) {
      if (b !== undefined) out.push(`  ${b}`);
    } else {
      if (b !== undefined) out.push(`- ${b}`);
      if (a !== undefined) out.push(`+ ${a}`);
    }
  }
  return out.join('\n');
}

export async function runGhostFileRehearsal(
  workspaceRoot: string,
  relPath: string,
  candidateContent: string,
  policy: RuntimePolicy,
): Promise<{
  normalizedRelPath: string;
  beforeContent: string | null;
  unifiedDiff: string;
  stateDiff: Record<string, unknown>;
  verification: GhostVerificationResult;
}> {
  const { absolutePath: livePath, normalizedRelPath } = resolveWorkspacePath(
    workspaceRoot,
    relPath,
  );
  const beforeContent = fs.existsSync(livePath) ? fs.readFileSync(livePath, 'utf8') : null;

  // Create a genuine isolated shadow clone of the real workspace on disk
  const shadowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-ghost-'));
  try {
    fs.cpSync(workspaceRoot, shadowDir, { recursive: true });
    const { absolutePath: shadowFilePath } = resolveWorkspacePath(shadowDir, normalizedRelPath);
    fs.mkdirSync(path.dirname(shadowFilePath), { recursive: true });
    fs.writeFileSync(shadowFilePath, candidateContent, 'utf8');

    const candidateBytes = Buffer.byteLength(candidateContent, 'utf8');
    const maxBytes = policy.maxFileSizeKb * 1024;
    const assertions: GhostAssertionResult[] = [];

    // 1. Protected file pattern policy
    const protectedHit = matchesProtectedPattern(normalizedRelPath, policy.protectedPatterns);
    assertions.push({
      rule: 'Protected file policy check',
      passed: !protectedHit,
      detail: protectedHit
        ? `Target "${normalizedRelPath}" matches protected pattern "${protectedHit}".`
        : `Path "${normalizedRelPath}" is permitted for live promotion.`,
    });

    // 2. File size budget check
    assertions.push({
      rule: `File size within ${policy.maxFileSizeKb} KB cap`,
      passed: candidateBytes <= maxBytes,
      detail:
        candidateBytes <= maxBytes
          ? `Candidate size ${candidateBytes} bytes is within ${maxBytes} byte budget.`
          : `Candidate size ${candidateBytes} bytes exceeds ${maxBytes} byte limit.`,
    });

    // 3. Secret-leak scan on candidate file
    const secretHits = scanForSecrets(candidateContent);
    assertions.push({
      rule: 'No hardcoded credentials or private keys',
      passed: secretHits.length === 0,
      detail:
        secretHits.length === 0
          ? 'Scanned candidate bytes cleanly — 0 credential patterns detected.'
          : `Blocked credential pattern detected: ${secretHits.join(', ')}.`,
    });

    // 4. Real parser/compiler syntax check inside shadow clone
    const ext = path.extname(normalizedRelPath).toLowerCase();
    if (ext === '.json') {
      try {
        JSON.parse(candidateContent);
        assertions.push({
          rule: 'JSON syntax validation (shadow parse)',
          passed: true,
          detail: `Shadow file "${normalizedRelPath}" parsed as valid JSON.`,
        });
      } catch (err) {
        assertions.push({
          rule: 'JSON syntax validation (shadow parse)',
          passed: false,
          detail: err instanceof Error ? err.message : 'Invalid JSON syntax.',
        });
      }
    } else if (ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.jsx') {
      const loader = ext.slice(1) as 'ts' | 'tsx' | 'js' | 'jsx';
      try {
        await transform(candidateContent, {
          loader,
          sourcefile: normalizedRelPath,
        });
        assertions.push({
          rule: `TypeScript/JS syntax check (esbuild ${loader})`,
          passed: true,
          detail: `Shadow clone compiled "${normalizedRelPath}" with 0 syntax errors.`,
        });
      } catch (err) {
        assertions.push({
          rule: `TypeScript/JS syntax check (esbuild ${loader})`,
          passed: false,
          detail: err instanceof Error ? err.message.split('\n')[0] : 'Syntax check failed.',
        });
      }
    } else {
      assertions.push({
        rule: 'UTF-8 text & shadow write verification',
        passed: fs.existsSync(shadowFilePath),
        detail: `Verified shadow file write (${candidateBytes} bytes) inside isolated temp clone.`,
      });
    }

    const failed = assertions.find((a) => !a.passed);
    const unifiedDiff = buildUnifiedDiff(normalizedRelPath, beforeContent, candidateContent);
    const beforeBytes = beforeContent === null ? 0 : Buffer.byteLength(beforeContent, 'utf8');

    return {
      normalizedRelPath,
      beforeContent,
      unifiedDiff,
      stateDiff: {
        filePath: normalizedRelPath,
        existedBefore: beforeContent !== null,
        sizeBytes: {
          before: beforeBytes,
          after: candidateBytes,
          delta: candidateBytes - beforeBytes,
        },
        shadowDirVerified: true,
      },
      verification: {
        passed: !failed,
        reason: failed ? failed.detail : undefined,
        assertions,
      },
    };
  } finally {
    fs.rmSync(shadowDir, { recursive: true, force: true });
  }
}

// =========================================================================
// CUSTOM INTERACTIVE ARTIFACT GENERATOR & SAFE STATIC PREVIEW SERVING
// =========================================================================

export interface GeneratedArtifactBundle {
  appTitle: string;
  summary: string;
  indexHtml: string;
  appStateJson: string;
  appLogicTs: string;
}

export async function generateCustomArtifact(
  prompt: string,
  options?: { apiKey?: string; nvidiaApiKey?: string },
): Promise<GeneratedArtifactBundle> {
  const cleanPrompt = String(prompt ?? '').trim();
  if (!cleanPrompt) {
    throw new Error('Describe a mini-app to generate before submitting.');
  }
  if (cleanPrompt.length > 2000) {
    throw new Error('Artifact prompt must be 2000 characters or fewer.');
  }

  const target = resolveLlmTarget({
    apiKey: options?.apiKey,
    nvidiaApiKey: options?.nvidiaApiKey,
  });

  const systemInstruction = `You are an expert frontend & TypeScript engineer generating a crisp, interactive mini-app artifact inside a live Rewind sandbox workspace.
You must return THREE tightly integrated workspace files in JSON:
1. "appStateJson": Valid pretty-printed JSON containing realistic initial records, metrics, and status fields matching the user's app idea (keep it concise: 4-8 realistic items).
2. "appLogicTs": Clean, strictly typed TypeScript ESM module exporting pure functions (e.g. calculateSummary, filterItems, formatCurrency or domain-specific helpers) that compute derived metrics and transformations over the state in app-state.json. Must compile cleanly with esbuild TypeScript loader and have ZERO external npm imports.
3. "indexHtml": A complete, self-contained HTML5 document that:
   - Uses Tailwind CSS via <script src="https://cdn.tailwindcss.com"></script> plus clean light-mode typography (slate/white surfaces, crisp borders, high contrast).
   - Loads initial state via fetch('./app-state.json') and imports exported helper functions directly via <script type="module"> import * as logic from './app-logic.ts'; </script> (the Rewind preview server transpiles ./app-logic.ts to ESM JavaScript on the fly!).
   - Renders interactive controls (search/filter, add/toggle/update items in client memory, live summary KPI cards computed via ./app-logic.ts).
   - Displays a visible error banner inside the page if fetching ./app-state.json or importing ./app-logic.ts fails, so broken states are immediately obvious.
   - Never uses alert(), confirm(), prompt(), localStorage, sessionStorage, or window.parent.`;

  let parsed: Partial<GeneratedArtifactBundle>;
  try {
    parsed = await generateStructuredJson<Partial<GeneratedArtifactBundle>>(target, {
      systemInstruction,
      prompt: `Generate an interactive mini-app artifact for: "${cleanPrompt}"`,
      schemaName: 'generated_artifact_bundle',
      geminiSchema: {
        type: Type.OBJECT,
        properties: {
          appTitle: {
            type: Type.STRING,
            description: 'Short title of the generated mini-app (3-6 words).',
          },
          summary: {
            type: Type.STRING,
            description: '1-sentence description of the generated files and capabilities.',
          },
          appStateJson: {
            type: Type.STRING,
            description: 'Complete UTF-8 JSON string for app-state.json.',
          },
          appLogicTs: {
            type: Type.STRING,
            description: 'Complete UTF-8 TypeScript ESM source for app-logic.ts.',
          },
          indexHtml: {
            type: Type.STRING,
            description: 'Complete UTF-8 HTML5 document for index.html.',
          },
        },
        required: ['appTitle', 'summary', 'appStateJson', 'appLogicTs', 'indexHtml'],
      },
      jsonSchema: {
        type: 'object',
        properties: {
          appTitle: { type: 'string' },
          summary: { type: 'string' },
          appStateJson: { type: 'string' },
          appLogicTs: { type: 'string' },
          indexHtml: { type: 'string' },
        },
        required: ['appTitle', 'summary', 'appStateJson', 'appLogicTs', 'indexHtml'],
        additionalProperties: false,
      },
    });
  } catch (err) {
    throw new Error(
      `Failed to generate artifact JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const appTitle = String(parsed.appTitle ?? 'Custom Workspace App').trim().slice(0, 120);
  const summary = String(parsed.summary ?? 'Generated interactive workspace artifact.').trim();
  const rawState = String(parsed.appStateJson ?? '').trim();
  const rawLogic = String(parsed.appLogicTs ?? '').trim();
  const rawHtml = String(parsed.indexHtml ?? '').trim();

  if (!rawState || !rawLogic || !rawHtml) {
    throw new Error('Generated artifact is missing one or more required files (index.html, app-state.json, app-logic.ts).');
  }

  // Validate JSON cleanly and format consistently
  let formattedState: string;
  try {
    const parsedState = JSON.parse(rawState);
    formattedState = JSON.stringify(parsedState, null, 2) + '\n';
  } catch (err) {
    throw new Error(
      `Generated app-state.json is invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Verify TypeScript compiles cleanly with esbuild
  try {
    await transform(rawLogic, {
      loader: 'ts',
      sourcefile: 'app-logic.ts',
    });
  } catch (err) {
    throw new Error(
      `Generated app-logic.ts failed TypeScript verification: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`,
    );
  }

  return {
    appTitle,
    summary,
    indexHtml: rawHtml.endsWith('\n') ? rawHtml : `${rawHtml}\n`,
    appStateJson: formattedState,
    appLogicTs: rawLogic.endsWith('\n') ? rawLogic : `${rawLogic}\n`,
  };
}

const PREVIEW_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.ts': 'application/javascript; charset=utf-8',
  '.tsx': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export interface WorkspacePreviewFileResult {
  normalizedRelPath: string;
  contentType: string;
  body: string | Buffer;
  isHtml: boolean;
}

/**
 * Safely reads a file from `workspaceRoot` using `resolveWorkspacePath()` confinement.
 * TypeScript files (`.ts`/`.tsx`) are transpiled on the fly via `esbuild` so sandboxed
 * preview apps can import `./app-logic.ts` natively inside `<script type="module">`.
 */
export async function readWorkspacePreviewFile(
  workspaceRoot: string,
  requestedRelPath: string,
): Promise<WorkspacePreviewFileResult | null> {
  const cleanRel = String(requestedRelPath ?? '').replace(/^\/+/, '').trim() || 'index.html';
  const { absolutePath, normalizedRelPath } = resolveWorkspacePath(workspaceRoot, cleanRel);

  if (!fs.existsSync(absolutePath)) {
    return null;
  }
  const stat = fs.statSync(absolutePath);
  if (!stat.isFile()) {
    return null;
  }

  const ext = path.extname(normalizedRelPath).toLowerCase();
  const contentType = PREVIEW_MIME_TYPES[ext] ?? 'application/octet-stream';

  if (ext === '.ts' || ext === '.tsx') {
    const source = fs.readFileSync(absolutePath, 'utf8');
    const loader = ext === '.tsx' ? 'tsx' : 'ts';
    const result = await transform(source, {
      loader,
      format: 'esm',
      sourcefile: normalizedRelPath,
    });
    return {
      normalizedRelPath,
      contentType,
      body: result.code,
      isHtml: false,
    };
  }

  if (contentType.startsWith('text/') || contentType.includes('json') || contentType.includes('javascript') || contentType.includes('svg')) {
    return {
      normalizedRelPath,
      contentType,
      body: fs.readFileSync(absolutePath, 'utf8'),
      isHtml: ext === '.html' || ext === '.htm',
    };
  }

  return {
    normalizedRelPath,
    contentType,
    body: fs.readFileSync(absolutePath),
    isHtml: false,
  };
}

