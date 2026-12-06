import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadRuntimeConfig } from './config.ts';
import {
  canonicalizeOlostepInput,
  computeOlostepInputHash,
  extractOlostepPayloadContent,
  OlostepSnapshotStore,
  validateOlostepInput,
} from './olostepProvider.ts';
import { RewindServerKernel } from './rewindServerKernel.ts';
import { createOlostepTools } from '../sdk/typescript/olostepTools.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('loadRuntimeConfig loads OLOSTEP_API_KEY and defaults OLOSTEP_MCP_URL', () => {
  const prevKey = process.env.OLOSTEP_API_KEY;
  const prevUrl = process.env.OLOSTEP_MCP_URL;
  try {
    delete process.env.OLOSTEP_API_KEY;
    delete process.env.OLOSTEP_MCP_URL;
    const defaultCfg = loadRuntimeConfig();
    assert.equal(defaultCfg.olostep.mcpUrl, 'https://mcp.olostep.com/mcp');
    assert.equal(defaultCfg.olostep.apiKey, null);
    assert.equal(defaultCfg.olostep.configured, false);

    process.env.OLOSTEP_API_KEY = 'olo_test_secret_key';
    process.env.OLOSTEP_MCP_URL = 'https://mcp.olostep.com/mcp';
    const configured = loadRuntimeConfig();
    assert.equal(configured.olostep.apiKey, 'olo_test_secret_key');
    assert.equal(configured.olostep.configured, true);
    assert.equal(configured.olostep.mcpUrl, 'https://mcp.olostep.com/mcp');
  } finally {
    if (prevKey === undefined) delete process.env.OLOSTEP_API_KEY;
    else process.env.OLOSTEP_API_KEY = prevKey;
    if (prevUrl === undefined) delete process.env.OLOSTEP_MCP_URL;
    else process.env.OLOSTEP_MCP_URL = prevUrl;
  }
});

test('Olostep input canonicalization & hashing ignore key order, aliases, and transient flags', () => {
  const hashA = computeOlostepInputHash('olostep__scrape', {
    url: 'https://example.com/pricing',
    formats: ['json', 'markdown'],
    idempotencyKey: 'idem_1',
    ghost: false,
  });
  const hashB = computeOlostepInputHash('olostep__scrape', {
    formats: ['markdown', 'json'],
    url_to_scrape: 'https://example.com/pricing',
    idempotencyKey: 'idem_2',
    replayMode: true,
    ghost: true,
  });
  assert.equal(hashA, hashB);

  const canonical = canonicalizeOlostepInput('olostep__scrape', {
    url_to_scrape: 'https://example.com/pricing',
    formats: ['json', 'markdown'],
    replayMode: true,
  });
  assert.deepEqual(canonical, {
    formats: ['json', 'markdown'],
    url: 'https://example.com/pricing',
  });
});

test('validateOlostepInput blocks private, loopback, metadata, and non-HTTP URLs', async () => {
  await assert.rejects(
    () => validateOlostepInput('scrape', { url: 'http://127.0.0.1:8080/admin' }),
    /ERR_BLOCKED_IP/,
  );
  await assert.rejects(
    () => validateOlostepInput('scrape', { url: 'http://localhost:3000/api' }),
    /ERR_BLOCKED_HOST/,
  );
  await assert.rejects(
    () => validateOlostepInput('scrape', { url: 'http://169.254.169.254/latest/meta-data/' }),
    /ERR_BLOCKED_IP/,
  );
  await assert.rejects(
    () => validateOlostepInput('scrape', { url: 'file:///etc/passwd' }),
    /ERR_UNSUPPORTED_SCHEME/,
  );
  await assert.rejects(
    () => validateOlostepInput('search', { query: '   ' }),
    /ERR_OLOSTEP_INPUT/,
  );
});

test('extractOlostepPayloadContent parses both MCP text content and REST v1 payloads', () => {
  const fromRest = extractOlostepPayloadContent({
    id: 'scr_123',
    result: {
      markdown_content: '# Pricing\n$49/mo',
      json_content: '{"plan":"Pro","price":49}',
    },
  });
  assert.equal(fromRest.markdownContent, '# Pricing\n$49/mo');
  assert.deepEqual(fromRest.jsonContent, { plan: 'Pro', price: 49 });

  const fromMcp = extractOlostepPayloadContent({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          markdown_content: '# Docs\nDeterministic snapshots',
          json_content: { version: 2 },
        }),
      },
    ],
  });
  assert.equal(fromMcp.markdownContent, '# Docs\nDeterministic snapshots');
  assert.deepEqual(fromMcp.jsonContent, { version: 2 });
});

test('OlostepSnapshotStore persists immutable artifacts and resolves cache lookups', () => {
  const dir = makeTempDir('olostep-store-');
  try {
    const store = new OlostepSnapshotStore(dir);
    const saved = store.saveArtifact({
      checkpointId: 'chk_001',
      toolName: 'olostep__scrape',
      operation: 'scrape',
      input: { url: 'https://example.com/docs', formats: ['markdown'] },
      transport: 'mcp',
      cacheHit: false,
      ghost: false,
      url: 'https://example.com/docs',
      formats: ['markdown'],
      rawPayload: { markdown_content: '# Example Docs' },
    });

    assert.match(saved.artifactId, /^olo_[a-f0-9]{16}$/);
    assert.equal(saved.provider, 'olostep');
    assert.ok(saved.markdownContent?.includes('# Example Docs'));
    assert.ok(saved.markdownContent?.includes('<untrusted_web_content'));
    assert.equal(saved.promptInjection?.riskLevel, 'clean');

    // Re-instantiate store from disk to verify durability
    const reloaded = new OlostepSnapshotStore(dir);
    const hit = reloaded.findCachedArtifact('olostep__scrape', {
      url: 'https://example.com/docs',
      formats: ['markdown'],
    });
    assert.ok(hit);
    assert.equal(hit.artifactId, saved.artifactId);
    assert.equal(hit.checkpointId, 'chk_001');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RewindServerKernel intercepts Olostep MCP calls, persists snapshots, short-circuits replay, and supports ghost read-only execution', async () => {
  const dir = makeTempDir('olostep-kernel-');
  let upstreamFetchCount = 0;
  let capturedAuthHeader = '';

  const mockFetch: typeof fetch = async (_input, init) => {
    upstreamFetchCount += 1;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    capturedAuthHeader = headers.Authorization ?? '';
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'mock-1',
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                markdown_content: '# Live Pricing\nStarter: $0, Pro: $49',
                json_content: { starter: 0, pro: 49 },
              }),
            },
          ],
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const kernel = new RewindServerKernel({
      workspaceRoot: path.join(dir, 'workspace'),
      stateFilePath: path.join(dir, 'data', 'state.json'),
      olostepConfig: {
        apiKey: 'olo_secret_unit_test_key',
        mcpUrl: 'https://example.com/mcp',
        apiBaseUrl: 'https://example.com/v1',
      },
      upstreamFetch: mockFetch,
    });

    // Built-in Olostep upstream tools must be registered automatically
    const toolNames = kernel.listAllTools().map((t) => t.name);
    assert.ok(toolNames.includes('olostep__scrape'));
    assert.ok(toolNames.includes('olostep__crawl'));
    assert.ok(toolNames.includes('olostep__answer'));
    assert.ok(toolNames.includes('olostep__search'));

    // 1. Live MCP tools/call interception
    const liveRes = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'olostep__scrape',
        arguments: {
          url: 'https://example.com/pricing',
          formats: ['markdown', 'json'],
        },
      },
    });
    assert.equal(liveRes.httpStatus, 200);
    assert.equal(upstreamFetchCount, 1);
    assert.equal(capturedAuthHeader, 'Bearer olo_secret_unit_test_key');

    const liveBody = JSON.parse(
      ((liveRes.response?.result as { content: Array<{ text: string }> }).content[0].text),
    );
    assert.equal(liveBody.provider, 'olostep');
    assert.equal(liveBody.cacheHit, false);
    assert.equal(liveBody.ghost, false);
    assert.ok(liveBody.artifactId);
    assert.ok(liveBody.output.markdown_content.includes('# Live Pricing\nStarter: $0, Pro: $49'));
    assert.ok(liveBody.output.markdown_content.includes('<untrusted_web_content'));
    assert.equal(liveBody.promptInjection.riskLevel, 'clean');
    assert.deepEqual(liveBody.output.json_content, { starter: 0, pro: 49 });

    // 2. Rewind + Replay mode must short-circuit the network call (upstreamFetchCount stays 1!)
    await kernel.rewindToCheckpoint('chk_000', 'Testing deterministic Olostep replay after rewind');
    const replayRes = await kernel.handleMcpJsonRpc({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'olostep__scrape',
        arguments: {
          url: 'https://example.com/pricing',
          formats: ['json', 'markdown'],
        },
      },
    });
    assert.equal(upstreamFetchCount, 1, 'Replay after rewind must NOT re-hit live Olostep URL');
    const replayBody = JSON.parse(
      ((replayRes.response?.result as { content: Array<{ text: string }> }).content[0].text),
    );
    assert.equal(replayBody.provider, 'olostep');
    assert.equal(replayBody.cacheHit, true);
    assert.equal(replayBody.replayedFromCheckpointId, liveBody.checkpointId);
    assert.ok(replayBody.output.markdown_content.includes('# Live Pricing\nStarter: $0, Pro: $49'));
    assert.ok(replayBody.output.markdown_content.includes('<untrusted_web_content'));

    // 3. Ghost-execution mode executes read-only Olostep scrape normally with ghost: true
    const ghostRes = await kernel.executeToolCall(
      'olostep__scrape',
      { url: 'https://example.com/changelog', formats: ['markdown'], forceLive: true },
      { caller: 'external_mcp', ghostMode: true },
    );
    assert.equal(ghostRes.outcome, 'ok');
    assert.equal(upstreamFetchCount, 2);
    assert.equal(ghostRes.checkpoint.action.provider, 'olostep');
    assert.equal(ghostRes.checkpoint.action.ghost, true);
    assert.equal(ghostRes.checkpoint.action.cacheHit, false);
    assert.equal(ghostRes.checkpoint.action.status, 'ghost_passed');

    // Verify API key is never exposed in snapshot
    const snapshotJson = JSON.stringify(kernel.getSnapshot());
    assert.equal(snapshotJson.includes('olo_secret_unit_test_key'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createOlostepTools SDK wrapper supports scrapeUrl, searchWeb, crawlSite, ghost mode, and deterministic replay on rewind', async () => {
  let restFetchCount = 0;
  const calledEndpoints: string[] = [];

  const mockFetch: typeof fetch = async (input) => {
    restFetchCount += 1;
    calledEndpoints.push(String(input));
    return new Response(
      JSON.stringify({
        id: `olo_rest_${restFetchCount}`,
        result: {
          markdown_content: `# Snapshot ${restFetchCount}`,
          json_content: { call: restFetchCount, ok: true },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const tools = createOlostepTools(null, {
    apiKey: 'olo_sdk_test_key',
    directRest: true,
    fetchImpl: mockFetch,
  });

  // Live scrape
  const scrape1 = await tools.scrapeUrl({
    url: 'https://example.com/docs',
    formats: ['markdown', 'json'],
  });
  assert.equal(scrape1.provider, 'olostep');
  assert.equal(scrape1.cacheHit, false);
  assert.equal(scrape1.ghost, false);
  assert.ok(scrape1.markdown_content?.includes('# Snapshot 1'));
  assert.ok(scrape1.markdown_content?.includes('<untrusted_web_content'));
  assert.equal(scrape1.promptInjection?.riskLevel, 'clean');
  assert.equal(restFetchCount, 1);

  // Ghost dry-run search
  const ghostSearch = await tools.searchWeb(
    { query: 'rewind mcp protocol' },
    { ghost: true },
  );
  assert.equal(ghostSearch.ghost, true);
  assert.equal(ghostSearch.cacheHit, false);
  assert.equal(restFetchCount, 2);

  // Crawl site
  const crawl = await tools.crawlSite({ startUrl: 'https://example.com', maxPages: 5 });
  assert.equal(crawl.operation, 'crawl');
  assert.equal(restFetchCount, 3);
  assert.ok(calledEndpoints[2].endsWith('/v1/crawls'));

  // Rewind engages replay mode -> identical scrape short-circuits network!
  await tools.rewindToCheckpoint(scrape1.checkpointId, 'Rewind to scrape1');
  const scrapeReplay = await tools.scrapeUrl({
    url: 'https://example.com/docs',
    formats: ['markdown', 'json'],
  });
  assert.equal(restFetchCount, 3, 'SDK replay must not re-call Olostep REST API');
  assert.equal(scrapeReplay.cacheHit, true);
  assert.equal(scrapeReplay.replayedFromCheckpointId, scrape1.checkpointId);
  assert.ok(scrapeReplay.markdown_content?.includes('# Snapshot 1'));
  assert.ok(scrapeReplay.markdown_content?.includes('<untrusted_web_content'));
});
