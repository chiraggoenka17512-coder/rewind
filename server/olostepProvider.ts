import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeOlostepPayload } from './promptInjectionGuard.ts';
import { assertSafePublicUrl } from './security.ts';
import type {
  OlostepOperation,
  OlostepSnapshotArtifact,
  PromptInjectionReport,
  UpstreamMcpServer,
  UpstreamToolDescriptor,
} from './types.ts';

export const OLOSTEP_UPSTREAM_ID = 'up_olostep';
export const OLOSTEP_SERVER_NAME = 'olostep';
export const DEFAULT_OLOSTEP_MCP_URL = 'https://mcp.olostep.com/mcp';
export const DEFAULT_OLOSTEP_API_BASE_URL = 'https://api.olostep.com/v1';

const TRANSIENT_CONTROL_KEYS = new Set([
  'idempotencyKey',
  'replayMode',
  'ghost',
  'ghostMode',
  'transport',
  'forceLive',
]);

export const OLOSTEP_DEFAULT_TOOLS: UpstreamToolDescriptor[] = [
  {
    name: 'scrape',
    namespacedName: 'olostep__scrape',
    description:
      'Scrape a live web page via Olostep into clean markdown_content, json_content, or HTML. Automatically snapshotted per checkpoint and replayed from cache on rewind.',
    tier: 'reversible',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public HTTP/HTTPS URL to scrape' },
        url_to_scrape: { type: 'string', description: 'Alias for url (Olostep REST format)' },
        formats: {
          type: 'array',
          items: { type: 'string', enum: ['markdown', 'json', 'html', 'text'] },
          description: 'Desired output formats (default ["markdown"])',
        },
        country: { type: 'string', description: 'Optional 2-letter ISO country code for geolocation' },
        wait_before_scraping: {
          type: 'integer',
          description: 'Optional milliseconds to wait for dynamic JS rendering',
        },
        replayMode: {
          type: 'boolean',
          description: 'When true, short-circuits live network calls if a checkpoint snapshot matches',
        },
        ghost: {
          type: 'boolean',
          description: 'Tag this read-only scrape as ghost-execution inspection (ghost: true)',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'search',
    namespacedName: 'olostep__search',
    description:
      'Run a real-time web search via Olostep and checkpoint structured SERP / markdown results for deterministic replay.',
    tier: 'reversible',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query string' },
        country: { type: 'string', description: 'Optional 2-letter ISO country code' },
        max_results: { type: 'integer', description: 'Maximum results to capture (default 10)' },
        replayMode: { type: 'boolean' },
        ghost: { type: 'boolean' },
      },
      required: ['query'],
    },
  },
  {
    name: 'crawl',
    namespacedName: 'olostep__crawl',
    description:
      'Crawl multiple pages starting from a root URL via Olostep, snapshotting discovered pages into an immutable checkpoint artifact.',
    tier: 'reversible',
    inputSchema: {
      type: 'object',
      properties: {
        start_url: { type: 'string', description: 'Public HTTP/HTTPS root URL to crawl' },
        url: { type: 'string', description: 'Alias for start_url' },
        max_pages: { type: 'integer', description: 'Maximum pages to crawl (1-100)' },
        include_urls: { type: 'array', items: { type: 'string' } },
        exclude_urls: { type: 'array', items: { type: 'string' } },
        formats: { type: 'array', items: { type: 'string' } },
        replayMode: { type: 'boolean' },
        ghost: { type: 'boolean' },
      },
      required: ['start_url'],
    },
  },
  {
    name: 'answer',
    namespacedName: 'olostep__answer',
    description:
      'Ask Olostep Answers to research a web question and return cited JSON / markdown output, persisted as an immutable checkpoint artifact.',
    tier: 'reversible',
    inputSchema: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Research question or extraction prompt' },
        query: { type: 'string', description: 'Alias for task' },
        json_format: {
          type: 'object',
          description: 'Optional JSON schema object for structured extraction',
        },
        replayMode: { type: 'boolean' },
        ghost: { type: 'boolean' },
      },
      required: ['task'],
    },
  },
];

export function buildBuiltinOlostepUpstream(options: {
  mcpUrl?: string;
  hasApiKey: boolean;
  connectedAt?: number;
}): UpstreamMcpServer {
  return {
    id: OLOSTEP_UPSTREAM_ID,
    name: OLOSTEP_SERVER_NAME,
    url: (options.mcpUrl || DEFAULT_OLOSTEP_MCP_URL).trim(),
    provider: 'olostep',
    builtin: true,
    hasAuthHeader: options.hasApiKey,
    connectedAt: options.connectedAt ?? Date.now(),
    tools: OLOSTEP_DEFAULT_TOOLS.map((t) => ({ ...t })),
  };
}

export function isOlostepToolName(toolName: string, mcpServer?: string): boolean {
  const lower = toolName.trim().toLowerCase();
  if (mcpServer?.trim().toLowerCase() === 'olostep') return true;
  return lower.startsWith('olostep__') || lower.startsWith('olostep_');
}

export function normalizeOlostepOperation(toolName: string): OlostepOperation {
  const lower = toolName.trim().toLowerCase();
  const short = lower.includes('__') ? lower.slice(lower.indexOf('__') + 2) : lower;
  if (short.includes('crawl')) return 'crawl';
  if (short.includes('answer')) return 'answer';
  if (short.includes('search') || short.includes('google')) return 'search';
  return 'scrape';
}

/**
 * All Olostep web inspection operations (scrape, search, answer, crawl) are
 * read-only data fetches and are explicitly permitted to run during ghost-execution
 * mode to gather external web state while tagged with `ghost: true`.
 */
export function isOlostepReadOnlyTool(toolName: string, mcpServer?: string): boolean {
  if (!isOlostepToolName(toolName, mcpServer)) return false;
  const op = normalizeOlostepOperation(toolName);
  return op === 'scrape' || op === 'search' || op === 'answer' || op === 'crawl';
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        sorted[key] = stableSortValue(v);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeOlostepInput(
  toolName: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const op = normalizeOlostepOperation(toolName);
  const cleaned: Record<string, unknown> = {};

  for (const [key, val] of Object.entries(input)) {
    if (TRANSIENT_CONTROL_KEYS.has(key) || val === undefined) continue;
    cleaned[key] = val;
  }

  // Normalize synonymous Olostep parameter names so MCP and REST callers share cache keys
  if (op === 'scrape') {
    const resolvedUrl =
      typeof cleaned.url === 'string' && cleaned.url.trim()
        ? cleaned.url.trim()
        : typeof cleaned.url_to_scrape === 'string'
          ? cleaned.url_to_scrape.trim()
          : undefined;
    if (resolvedUrl) {
      cleaned.url = resolvedUrl;
      delete cleaned.url_to_scrape;
    }
    if (Array.isArray(cleaned.formats)) {
      cleaned.formats = [...cleaned.formats].map((f) => String(f).toLowerCase()).sort();
    }
  } else if (op === 'crawl') {
    const resolvedStart =
      typeof cleaned.start_url === 'string' && cleaned.start_url.trim()
        ? cleaned.start_url.trim()
        : typeof cleaned.url === 'string'
          ? cleaned.url.trim()
          : undefined;
    if (resolvedStart) {
      cleaned.start_url = resolvedStart;
      delete cleaned.url;
    }
  } else if (op === 'answer') {
    const resolvedTask =
      typeof cleaned.task === 'string' && cleaned.task.trim()
        ? cleaned.task.trim()
        : typeof cleaned.query === 'string'
          ? cleaned.query.trim()
          : undefined;
    if (resolvedTask) {
      cleaned.task = resolvedTask;
      delete cleaned.query;
    }
  } else if (op === 'search') {
    if (typeof cleaned.query === 'string') {
      cleaned.query = cleaned.query.trim();
    }
  }

  return stableSortValue(cleaned) as Record<string, unknown>;
}

export function computeOlostepInputHash(
  toolName: string,
  input: Record<string, unknown>,
): string {
  const op = normalizeOlostepOperation(toolName);
  const canonical = canonicalizeOlostepInput(toolName, input);
  const serialized = JSON.stringify({ op, input: canonical });
  return crypto.createHash('sha256').update(serialized).digest('hex');
}

export async function validateOlostepInput(
  operation: OlostepOperation,
  input: Record<string, unknown>,
): Promise<{ url?: string; query?: string; formats?: string[] }> {
  const formats = Array.isArray(input.formats)
    ? input.formats.map((f) => String(f).trim().toLowerCase()).filter(Boolean)
    : undefined;

  if (operation === 'scrape') {
    const rawUrl = String(input.url ?? input.url_to_scrape ?? '').trim();
    if (!rawUrl) {
      throw new Error('ERR_OLOSTEP_INPUT: Olostep scrape requires a valid "url" parameter.');
    }
    const parsed = await assertSafePublicUrl(rawUrl);
    return { url: parsed.toString(), formats: formats ?? ['markdown'] };
  }

  if (operation === 'crawl') {
    const rawUrl = String(input.start_url ?? input.url ?? '').trim();
    if (!rawUrl) {
      throw new Error('ERR_OLOSTEP_INPUT: Olostep crawl requires a valid "start_url" parameter.');
    }
    const parsed = await assertSafePublicUrl(rawUrl);
    return { url: parsed.toString(), formats };
  }

  if (operation === 'search') {
    const query = String(input.query ?? '').trim();
    if (!query) {
      throw new Error('ERR_OLOSTEP_INPUT: Olostep search requires a non-empty "query" parameter.');
    }
    return { query, formats };
  }

  // answer
  const task = String(input.task ?? input.query ?? '').trim();
  if (!task) {
    throw new Error('ERR_OLOSTEP_INPUT: Olostep answer requires a non-empty "task" parameter.');
  }
  return { query: task, formats };
}

export function extractOlostepPayloadContent(raw: Record<string, unknown>): {
  markdownContent?: string;
  jsonContent?: unknown;
} {
  let markdownContent: string | undefined;
  let jsonContent: unknown;

  const inspectObject = (obj: Record<string, unknown>) => {
    if (typeof obj.markdown_content === 'string' && !markdownContent) {
      markdownContent = obj.markdown_content;
    } else if (typeof obj.markdown === 'string' && !markdownContent) {
      markdownContent = obj.markdown;
    } else if (typeof obj.text_content === 'string' && !markdownContent) {
      markdownContent = obj.text_content;
    }

    if (obj.json_content !== undefined && jsonContent === undefined) {
      if (typeof obj.json_content === 'string') {
        try {
          jsonContent = JSON.parse(obj.json_content);
        } catch {
          jsonContent = obj.json_content;
        }
      } else {
        jsonContent = obj.json_content;
      }
    } else if (obj.json !== undefined && jsonContent === undefined) {
      jsonContent = obj.json;
    } else if (obj.answer !== undefined && jsonContent === undefined) {
      jsonContent = obj.answer;
    } else if (Array.isArray(obj.results) && jsonContent === undefined) {
      jsonContent = obj.results;
    }
  };

  inspectObject(raw);

  // Olostep REST v1 wraps payloads in `{ id, result: { markdown_content, json_content } }`
  if (raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result)) {
    inspectObject(raw.result as Record<string, unknown>);
  }

  // Olostep MCP JSON-RPC responses often return `{ content: [{ type: "text", text: "..." }] }`
  if (Array.isArray(raw.content)) {
    const textChunks: string[] = [];
    for (const part of raw.content) {
      if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
        const text = part.text.trim();
        if (!text) continue;
        try {
          const parsed = JSON.parse(text) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            inspectObject(parsed as Record<string, unknown>);
            if (jsonContent === undefined) {
              jsonContent = parsed;
            }
          } else {
            textChunks.push(text);
          }
        } catch {
          textChunks.push(text);
        }
      }
    }
    if (!markdownContent && textChunks.length > 0) {
      markdownContent = textChunks.join('\n\n');
    }
  }

  return { markdownContent, jsonContent };
}

/**
 * Calls Olostep REST v1 API (`https://api.olostep.com/v1/scrapes`, `/crawls`, `/answers`).
 * Strictly server-side: `apiKey` is never serialized into returned payloads or error strings.
 */
export async function callOlostepRestApi(params: {
  operation: OlostepOperation;
  input: Record<string, unknown>;
  apiKey: string;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<Record<string, unknown>> {
  const baseUrl = (params.apiBaseUrl || DEFAULT_OLOSTEP_API_BASE_URL).replace(/\/+$/, '');
  const fetchFn = params.fetchImpl ?? fetch;

  let endpoint = `${baseUrl}/scrapes`;
  let body: Record<string, unknown>;

  if (params.operation === 'scrape') {
    const urlToScrape = String(params.input.url ?? params.input.url_to_scrape ?? '').trim();
    const formats = Array.isArray(params.input.formats)
      ? params.input.formats.map((f) => String(f))
      : ['markdown'];
    endpoint = `${baseUrl}/scrapes`;
    body = {
      url_to_scrape: urlToScrape,
      formats,
      ...(typeof params.input.country === 'string' ? { country: params.input.country } : {}),
      ...(typeof params.input.wait_before_scraping === 'number'
        ? { wait_before_scraping: params.input.wait_before_scraping }
        : {}),
    };
  } else if (params.operation === 'crawl') {
    const startUrl = String(params.input.start_url ?? params.input.url ?? '').trim();
    endpoint = `${baseUrl}/crawls`;
    body = {
      start_url: startUrl,
      max_pages:
        typeof params.input.max_pages === 'number'
          ? Math.max(1, Math.min(100, Math.round(params.input.max_pages)))
          : 10,
      ...(Array.isArray(params.input.include_urls)
        ? { include_urls: params.input.include_urls }
        : {}),
      ...(Array.isArray(params.input.exclude_urls)
        ? { exclude_urls: params.input.exclude_urls }
        : {}),
    };
  } else if (params.operation === 'answer') {
    const task = String(params.input.task ?? params.input.query ?? '').trim();
    endpoint = `${baseUrl}/answers`;
    body = {
      task,
      ...(params.input.json_format && typeof params.input.json_format === 'object'
        ? { json_format: params.input.json_format }
        : {}),
    };
  } else {
    // search: uses Olostep scrapes with Google Search URL + google-search parser
    const query = String(params.input.query ?? '').trim();
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    endpoint = `${baseUrl}/scrapes`;
    body = {
      url_to_scrape: searchUrl,
      formats: ['json', 'markdown'],
      parser: { id: '@olostep/google-search' },
      ...(typeof params.input.country === 'string' ? { country: params.input.country } : {}),
    };
  }

  await assertSafePublicUrl(endpoint);

  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) {
    const preview = (await res.text().catch(() => '')).slice(0, 240);
    throw new Error(`Olostep REST HTTP ${res.status}: ${preview || res.statusText}`);
  }

  return (await res.json()) as Record<string, unknown>;
}

const ARTIFACT_ID_REGEX = /^olo_[a-f0-9]{16}$/;

/**
 * Durable, immutable artifact store for Olostep snapshots attached to checkpoints.
 * Files are written strictly inside `<tenantDataDir>/olostep-snapshots/` with atomic
 * temp-file renames and indexed by canonical input hash for O(1) rewind replay lookup.
 */
export class OlostepSnapshotStore {
  private readonly dirPath: string;
  private readonly indexFilePath: string;
  private artifacts: OlostepSnapshotArtifact[] = [];

  constructor(dirPath: string) {
    this.dirPath = path.resolve(dirPath);
    this.indexFilePath = path.join(this.dirPath, 'index.json');
    fs.mkdirSync(this.dirPath, { recursive: true });
    this.loadIndex();
  }

  private loadIndex(): void {
    if (!fs.existsSync(this.indexFilePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexFilePath, 'utf8')) as unknown;
      if (Array.isArray(raw)) {
        this.artifacts = raw.filter(
          (item): item is OlostepSnapshotArtifact =>
            Boolean(item && typeof item === 'object' && 'artifactId' in item && 'inputHash' in item),
        );
      }
    } catch {
      this.artifacts = [];
    }
  }

  private persistIndex(): void {
    fs.mkdirSync(this.dirPath, { recursive: true });
    const tmpPath = `${this.indexFilePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.artifacts, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.indexFilePath);
  }

  private resolveArtifactPath(artifactId: string): string {
    if (!ARTIFACT_ID_REGEX.test(artifactId)) {
      throw new Error(`ERR_INVALID_ARTIFACT_ID: Invalid Olostep artifact identifier.`);
    }
    const target = path.resolve(this.dirPath, `${artifactId}.json`);
    if (!target.startsWith(this.dirPath + path.sep)) {
      throw new Error('ERR_ARTIFACT_PATH_ESCAPE: Artifact path escapes snapshot directory.');
    }
    return target;
  }

  listArtifacts(): OlostepSnapshotArtifact[] {
    return this.artifacts.map((a) => ({ ...a }));
  }

  getArtifact(artifactId: string): OlostepSnapshotArtifact | null {
    const inMem = this.artifacts.find((a) => a.artifactId === artifactId);
    if (inMem) return { ...inMem };
    if (!ARTIFACT_ID_REGEX.test(artifactId)) return null;
    try {
      const filePath = this.resolveArtifactPath(artifactId);
      if (!fs.existsSync(filePath)) return null;
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as OlostepSnapshotArtifact;
    } catch {
      return null;
    }
  }

  findCachedArtifact(
    toolName: string,
    input: Record<string, unknown>,
  ): OlostepSnapshotArtifact | null {
    const inputHash = computeOlostepInputHash(toolName, input);
    // Prefer the most recent live-fetched immutable snapshot matching this exact input hash
    for (let i = this.artifacts.length - 1; i >= 0; i -= 1) {
      const entry = this.artifacts[i];
      if (entry.inputHash === inputHash && !entry.cacheHit) {
        return { ...entry };
      }
    }
    for (let i = this.artifacts.length - 1; i >= 0; i -= 1) {
      const entry = this.artifacts[i];
      if (entry.inputHash === inputHash) {
        return { ...entry };
      }
    }
    return null;
  }

  saveArtifact(params: {
    checkpointId: string;
    toolName: string;
    operation: OlostepOperation;
    input: Record<string, unknown>;
    transport: 'mcp' | 'rest';
    cacheHit: boolean;
    ghost: boolean;
    url?: string;
    query?: string;
    formats?: string[];
    rawPayload: Record<string, unknown>;
    sanitizedMarkdown?: string;
    sanitizedJson?: unknown;
    promptInjection?: PromptInjectionReport;
    quarantineOnHighRisk?: boolean;
    wrapInDataFence?: boolean;
  }): OlostepSnapshotArtifact {
    const normalizedInput = canonicalizeOlostepInput(params.toolName, params.input);
    const inputHash = computeOlostepInputHash(params.toolName, params.input);
    const extracted = extractOlostepPayloadContent(params.rawPayload);

    let markdownContent = params.sanitizedMarkdown;
    let jsonContent = params.sanitizedJson;
    let promptInjection = params.promptInjection;

    if (!promptInjection) {
      const guarded = sanitizeOlostepPayload(extracted, {
        sourceUrl: params.url,
        operation: params.operation,
        quarantineOnHighRisk: params.quarantineOnHighRisk ?? true,
        wrapInDataFence: params.wrapInDataFence ?? true,
      });
      markdownContent = guarded.markdownContent;
      jsonContent = guarded.jsonContent;
      promptInjection = guarded.report;
    }

    const artifactId = `olo_${crypto.randomBytes(8).toString('hex')}`;
    const serializedSafe = JSON.stringify({
      markdownContent,
      jsonContent,
      promptInjection,
    });

    const artifact: OlostepSnapshotArtifact = {
      artifactId,
      checkpointId: params.checkpointId,
      toolName: params.toolName,
      operation: params.operation,
      inputHash,
      normalizedInput,
      provider: 'olostep',
      transport: params.transport,
      cacheHit: params.cacheHit,
      ghost: params.ghost,
      capturedAt: Date.now(),
      ...(params.url ? { url: params.url } : {}),
      ...(params.query ? { query: params.query } : {}),
      ...(params.formats ? { formats: params.formats } : {}),
      ...(markdownContent !== undefined ? { markdownContent } : {}),
      ...(jsonContent !== undefined ? { jsonContent } : {}),
      promptInjection,
      rawPayload: {
        sanitized: true,
        quarantined: promptInjection.quarantined,
        riskLevel: promptInjection.riskLevel,
        findingsCount: promptInjection.findingsCount,
      },
      byteSize: Buffer.byteLength(serializedSafe, 'utf8'),
    };

    const filePath = this.resolveArtifactPath(artifactId);
    const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(artifact, null, 2), 'utf8');
    fs.renameSync(tmpFile, filePath);

    this.artifacts.push(artifact);
    if (this.artifacts.length > 200) {
      this.artifacts = this.artifacts.slice(-200);
    }
    this.persistIndex();
    return { ...artifact };
  }

  clear(): void {
    this.artifacts = [];
    if (fs.existsSync(this.dirPath)) {
      for (const entry of fs.readdirSync(this.dirPath)) {
        if (entry.endsWith('.json')) {
          try {
            fs.unlinkSync(path.join(this.dirPath, entry));
          } catch {
            // Ignore cleanup errors
          }
        }
      }
    }
    this.persistIndex();
  }
}
