import crypto from 'node:crypto';
import { sanitizeOlostepPayload } from '../../server/promptInjectionGuard.ts';
import type { PromptInjectionReport } from '../../server/types.ts';
import type { RewindClient } from './rewindClient.ts';

export type OlostepFormat = 'markdown' | 'json' | 'html' | 'text';

export interface OlostepScrapeParams {
  url: string;
  formats?: OlostepFormat[];
  country?: string;
  waitBeforeScraping?: number;
}

export interface OlostepSearchParams {
  query: string;
  country?: string;
  maxResults?: number;
}

export interface OlostepCrawlParams {
  startUrl: string;
  maxPages?: number;
  includeUrls?: string[];
  excludeUrls?: string[];
  formats?: OlostepFormat[];
}

export interface OlostepAnswerParams {
  task: string;
  jsonFormat?: Record<string, unknown>;
}

export interface OlostepCallOptions {
  /** Override idempotency key for transactional deduplication */
  idempotencyKey?: string;
  /** Optional lease token when running under a Rewind task lease */
  leaseId?: string;
  /** Optional speculative branch ID */
  branchId?: string;
  /** Run in read-only ghost-execution mode (tagged with `ghost: true`) */
  ghost?: boolean;
  /** Replay from checkpoint snapshot without hitting live URLs or burning credits */
  replayMode?: boolean;
}

export interface OlostepToolExecutionResult<TJson = unknown> {
  checkpointId: string;
  provider: 'olostep';
  operation: 'scrape' | 'search' | 'crawl' | 'answer';
  cacheHit: boolean;
  ghost: boolean;
  artifactId?: string;
  replayedFromCheckpointId?: string;
  markdown_content?: string;
  json_content?: TJson;
  promptInjection?: PromptInjectionReport;
  raw: Record<string, unknown>;
}

export interface CreateOlostepToolsOptions {
  /**
   * Optional Olostep REST API key for standalone direct-REST SDK execution.
   * When omitted, calls route through `rewindClient`'s server-side MCP/REST gateway
   * so API keys stay strictly on the Rewind server.
   */
  apiKey?: string;
  /** Defaults to `https://api.olostep.com/v1` */
  apiBaseUrl?: string;
  /** When true, always invoke Olostep REST API directly from the SDK with local transactional snapshotting */
  directRest?: boolean;
  /** Default ghost-execution flag for all calls created by this wrapper */
  defaultGhost?: boolean;
  /** Quarantine payloads when active high-risk prompt injection (tool hijack / secret exfil) is detected (default true) */
  quarantineOnHighRisk?: boolean;
  /** Wrap scraped markdown inside tamper-escaped <untrusted_web_content> data boundary tags (default true) */
  wrapInDataFence?: boolean;
  /** Custom fetch implementation (useful for testing) */
  fetchImpl?: typeof fetch;
}

interface StandaloneCheckpointRecord {
  checkpointId: string;
  operation: 'scrape' | 'search' | 'crawl' | 'answer';
  inputHash: string;
  input: Record<string, unknown>;
  result: OlostepToolExecutionResult;
  reverted: boolean;
  timestamp: number;
}

export interface OlostepTools {
  scrapeUrl<TJson = unknown>(
    params: OlostepScrapeParams,
    options?: OlostepCallOptions,
  ): Promise<OlostepToolExecutionResult<TJson>>;
  searchWeb<TJson = unknown>(
    params: OlostepSearchParams,
    options?: OlostepCallOptions,
  ): Promise<OlostepToolExecutionResult<TJson>>;
  crawlSite<TJson = unknown>(
    params: OlostepCrawlParams,
    options?: OlostepCallOptions,
  ): Promise<OlostepToolExecutionResult<TJson>>;
  answerQuery<TJson = unknown>(
    params: OlostepAnswerParams,
    options?: OlostepCallOptions,
  ): Promise<OlostepToolExecutionResult<TJson>>;
  /**
   * Enables or disables replay mode on this SDK wrapper.
   * When active (or after `rewindToCheckpoint`), identical calls short-circuit
   * network requests and return cached immutable snapshots.
   */
  setReplayMode(enabled: boolean): void;
  /** Rewinds execution back to a checkpoint ID (delegates to RewindClient when connected) */
  rewindToCheckpoint(checkpointId: string, reason: string, leaseId?: string): Promise<void>;
  /** Returns locally tracked SDK checkpoints & immutable snapshot hits */
  getLocalCheckpoints(): ReadonlyArray<StandaloneCheckpointRecord>;
}

function stableSort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSort);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = stableSort(v);
    }
    return out;
  }
  return value;
}

function hashOperationInput(operation: string, input: Record<string, unknown>): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ operation, input: stableSort(input) }))
    .digest('hex');
}

function assertPublicHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL "${rawUrl}".`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http/https allowed.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '169.254.169.254' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Target host "${host}" is not allowed for Olostep web calls.`);
  }
  return parsed.toString();
}

function parseRestResultContent(raw: Record<string, unknown>): {
  markdown_content?: string;
  json_content?: unknown;
} {
  const container =
    raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result)
      ? (raw.result as Record<string, unknown>)
      : raw;

  const markdown_content =
    typeof container.markdown_content === 'string'
      ? container.markdown_content
      : typeof raw.markdown_content === 'string'
        ? raw.markdown_content
        : typeof container.markdown === 'string'
          ? container.markdown
          : undefined;

  let json_content: unknown =
    container.json_content !== undefined
      ? container.json_content
      : raw.json_content !== undefined
        ? raw.json_content
        : container.answer;

  if (typeof json_content === 'string') {
    try {
      json_content = JSON.parse(json_content);
    } catch {
      // Keep raw string if not JSON
    }
  }

  return { markdown_content, json_content };
}

/**
 * Typed Rewind SDK helper wrapping Olostep (`scrapeUrl`, `searchWeb`, `crawlSite`, `answerQuery`)
 * inside Rewind's transactional checkpoint, ghost-execution, and deterministic snapshot replay primitives.
 */
export function createOlostepTools(
  rewindClient?: Pick<RewindClient, 'callTool' | 'rewindToCheckpoint'> | null,
  options?: CreateOlostepToolsOptions,
): OlostepTools {
  const apiBaseUrl = (options?.apiBaseUrl ?? 'https://api.olostep.com/v1').replace(/\/+$/, '');
  const fetchFn = options?.fetchImpl ?? fetch;
  const useDirectRest = Boolean(options?.directRest || (!rewindClient && options?.apiKey));

  let replayModeActive = false;
  let localCounter = 0;
  const localCheckpoints: StandaloneCheckpointRecord[] = [];
  const snapshotCache = new Map<string, OlostepToolExecutionResult>();

  async function executeDirectRest<TJson>(
    operation: 'scrape' | 'search' | 'crawl' | 'answer',
    normalizedArgs: Record<string, unknown>,
    callOpts?: OlostepCallOptions,
  ): Promise<OlostepToolExecutionResult<TJson>> {
    const ghost = Boolean(callOpts?.ghost ?? options?.defaultGhost ?? false);
    const shouldReplay = Boolean(callOpts?.replayMode ?? replayModeActive);
    const inputHash = hashOperationInput(operation, normalizedArgs);

    // Deterministic replay short-circuit: zero network requests, zero API credits burned
    if (shouldReplay) {
      const cached = snapshotCache.get(inputHash);
      if (cached) {
        localCounter += 1;
        const checkpointId = `olo_chk_${String(localCounter).padStart(3, '0')}`;
        const replayedResult: OlostepToolExecutionResult<TJson> = {
          ...(cached as OlostepToolExecutionResult<TJson>),
          checkpointId,
          cacheHit: true,
          ghost,
          replayedFromCheckpointId: cached.checkpointId,
        };
        localCheckpoints.push({
          checkpointId,
          operation,
          inputHash,
          input: normalizedArgs,
          result: replayedResult,
          reverted: false,
          timestamp: Date.now(),
        });
        return replayedResult;
      }
    }

    const apiKey = options?.apiKey?.trim() || process.env.OLOSTEP_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        'OLOSTEP_API_KEY is required for direct Olostep REST execution. Configure it on the server or pass rewindClient.',
      );
    }

    let endpoint = `${apiBaseUrl}/scrapes`;
    let payload: Record<string, unknown>;

    if (operation === 'scrape') {
      const url = assertPublicHttpUrl(String(normalizedArgs.url));
      endpoint = `${apiBaseUrl}/scrapes`;
      payload = {
        url_to_scrape: url,
        formats: normalizedArgs.formats ?? ['markdown'],
        ...(normalizedArgs.country ? { country: normalizedArgs.country } : {}),
        ...(normalizedArgs.wait_before_scraping !== undefined
          ? { wait_before_scraping: normalizedArgs.wait_before_scraping }
          : {}),
      };
    } else if (operation === 'crawl') {
      const startUrl = assertPublicHttpUrl(String(normalizedArgs.start_url));
      endpoint = `${apiBaseUrl}/crawls`;
      payload = {
        start_url: startUrl,
        max_pages: normalizedArgs.max_pages ?? 10,
        ...(normalizedArgs.include_urls ? { include_urls: normalizedArgs.include_urls } : {}),
        ...(normalizedArgs.exclude_urls ? { exclude_urls: normalizedArgs.exclude_urls } : {}),
      };
    } else if (operation === 'answer') {
      endpoint = `${apiBaseUrl}/answers`;
      payload = {
        task: String(normalizedArgs.task),
        ...(normalizedArgs.json_format ? { json_format: normalizedArgs.json_format } : {}),
      };
    } else {
      const query = String(normalizedArgs.query);
      endpoint = `${apiBaseUrl}/scrapes`;
      payload = {
        url_to_scrape: `https://www.google.com/search?q=${encodeURIComponent(query)}`,
        formats: ['json', 'markdown'],
        parser: { id: '@olostep/google-search' },
        ...(normalizedArgs.country ? { country: normalizedArgs.country } : {}),
      };
    }

    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = (await res.text().catch(() => '')).slice(0, 240);
      throw new Error(`Olostep REST HTTP ${res.status}: ${errText || res.statusText}`);
    }

    const raw = (await res.json()) as Record<string, unknown>;
    const extracted = parseRestResultContent(raw);
    const sourceUrl =
      typeof normalizedArgs.url === 'string'
        ? normalizedArgs.url
        : typeof normalizedArgs.start_url === 'string'
          ? normalizedArgs.start_url
          : undefined;
    const guarded = sanitizeOlostepPayload(
      {
        markdownContent: extracted.markdown_content,
        jsonContent: extracted.json_content,
      },
      {
        sourceUrl,
        operation,
        quarantineOnHighRisk: options?.quarantineOnHighRisk ?? true,
        wrapInDataFence: options?.wrapInDataFence ?? true,
      },
    );

    localCounter += 1;
    const checkpointId = `olo_chk_${String(localCounter).padStart(3, '0')}`;
    const artifactId = `olo_${crypto.randomBytes(8).toString('hex')}`;

    const result: OlostepToolExecutionResult<TJson> = {
      checkpointId,
      provider: 'olostep',
      operation,
      cacheHit: false,
      ghost,
      artifactId,
      markdown_content: guarded.markdownContent,
      json_content: guarded.jsonContent as TJson,
      promptInjection: guarded.report,
      raw: {
        sanitized: true,
        quarantined: guarded.report.quarantined,
        riskLevel: guarded.report.riskLevel,
        findingsCount: guarded.report.findingsCount,
      },
    };

    snapshotCache.set(inputHash, result);
    localCheckpoints.push({
      checkpointId,
      operation,
      inputHash,
      input: normalizedArgs,
      result,
      reverted: false,
      timestamp: Date.now(),
    });
    return result;
  }

  async function executeViaRewindClient<TJson>(
    operation: 'scrape' | 'search' | 'crawl' | 'answer',
    normalizedArgs: Record<string, unknown>,
    callOpts?: OlostepCallOptions,
  ): Promise<OlostepToolExecutionResult<TJson>> {
    if (!rewindClient || useDirectRest) {
      return executeDirectRest<TJson>(operation, normalizedArgs, callOpts);
    }

    const ghost = Boolean(callOpts?.ghost ?? options?.defaultGhost ?? false);
    const replayMode = Boolean(callOpts?.replayMode ?? replayModeActive);
    const toolName = `olostep__${operation}`;

    const response = await rewindClient.callTool(
      toolName,
      {
        ...normalizedArgs,
        transport: 'rest',
        ...(ghost ? { ghost: true } : {}),
        ...(replayMode ? { replayMode: true } : {}),
      },
      {
        idempotencyKey: callOpts?.idempotencyKey,
        leaseId: callOpts?.leaseId,
      },
    );

    const checkpoint = response.result.checkpoint;
    if (response.result.outcome === 'failed') {
      throw new Error(response.result.errorReason ?? `Olostep ${operation} step failed.`);
    }

    const output = (checkpoint.action.output ?? {}) as Record<string, unknown>;
    const { markdown_content, json_content } = parseRestResultContent(output);

    return {
      checkpointId: checkpoint.id,
      provider: 'olostep',
      operation,
      cacheHit: Boolean(checkpoint.action.cacheHit ?? output.cacheHit),
      ghost: Boolean(checkpoint.action.ghost ?? output.ghost ?? ghost),
      artifactId:
        checkpoint.action.artifactId ??
        (typeof output.artifactId === 'string' ? output.artifactId : undefined),
      replayedFromCheckpointId:
        checkpoint.action.replayedFromCheckpointId ??
        (typeof output.replayedFromCheckpointId === 'string'
          ? output.replayedFromCheckpointId
          : undefined),
      markdown_content,
      json_content: json_content as TJson,
      promptInjection:
        checkpoint.action.promptInjection ??
        (output.promptInjection as PromptInjectionReport | undefined),
      raw: output,
    };
  }

  return {
    async scrapeUrl<TJson = unknown>(
      params: OlostepScrapeParams,
      callOpts?: OlostepCallOptions,
    ): Promise<OlostepToolExecutionResult<TJson>> {
      const url = assertPublicHttpUrl(params.url);
      return executeViaRewindClient<TJson>(
        'scrape',
        {
          url,
          formats: params.formats ?? ['markdown'],
          ...(params.country ? { country: params.country } : {}),
          ...(params.waitBeforeScraping !== undefined
            ? { wait_before_scraping: params.waitBeforeScraping }
            : {}),
        },
        callOpts,
      );
    },

    async searchWeb<TJson = unknown>(
      params: OlostepSearchParams,
      callOpts?: OlostepCallOptions,
    ): Promise<OlostepToolExecutionResult<TJson>> {
      const query = params.query.trim();
      if (!query) throw new Error('Olostep searchWeb requires a non-empty query.');
      return executeViaRewindClient<TJson>(
        'search',
        {
          query,
          ...(params.country ? { country: params.country } : {}),
          ...(params.maxResults !== undefined ? { max_results: params.maxResults } : {}),
        },
        callOpts,
      );
    },

    async crawlSite<TJson = unknown>(
      params: OlostepCrawlParams,
      callOpts?: OlostepCallOptions,
    ): Promise<OlostepToolExecutionResult<TJson>> {
      const startUrl = assertPublicHttpUrl(params.startUrl);
      return executeViaRewindClient<TJson>(
        'crawl',
        {
          start_url: startUrl,
          ...(params.maxPages !== undefined ? { max_pages: params.maxPages } : {}),
          ...(params.includeUrls ? { include_urls: params.includeUrls } : {}),
          ...(params.excludeUrls ? { exclude_urls: params.excludeUrls } : {}),
          ...(params.formats ? { formats: params.formats } : {}),
        },
        callOpts,
      );
    },

    async answerQuery<TJson = unknown>(
      params: OlostepAnswerParams,
      callOpts?: OlostepCallOptions,
    ): Promise<OlostepToolExecutionResult<TJson>> {
      const task = params.task.trim();
      if (!task) throw new Error('Olostep answerQuery requires a non-empty task.');
      return executeViaRewindClient<TJson>(
        'answer',
        {
          task,
          ...(params.jsonFormat ? { json_format: params.jsonFormat } : {}),
        },
        callOpts,
      );
    },

    setReplayMode(enabled: boolean): void {
      replayModeActive = enabled;
    },

    async rewindToCheckpoint(
      checkpointId: string,
      reason: string,
      leaseId?: string,
    ): Promise<void> {
      if (rewindClient && !useDirectRest) {
        await rewindClient.rewindToCheckpoint(checkpointId, reason, leaseId);
      } else {
        const idx = localCheckpoints.findIndex((c) => c.checkpointId === checkpointId);
        if (idx >= 0) {
          for (let i = idx + 1; i < localCheckpoints.length; i += 1) {
            localCheckpoints[i].reverted = true;
          }
        }
      }
      // Automatically engage deterministic replay mode after a rewind so subsequent
      // identical web calls return cached immutable snapshots without re-hitting live URLs
      replayModeActive = true;
    },

    getLocalCheckpoints(): ReadonlyArray<StandaloneCheckpointRecord> {
      return localCheckpoints.map((c) => ({ ...c }));
    },
  };
}
