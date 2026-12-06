import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runLiveGeminiAgent } from './geminiAgent.ts';
import {
  generateStructuredJson,
  generateToolTurn,
  resolveLlmTarget,
} from './llmProvider.ts';
import { RewindServerKernel } from './rewindServerKernel.ts';
import { Type } from '@google/genai';

function withEnv(
  patch: Record<string, string | undefined>,
  fn: () => Promise<void> | void,
): Promise<void> | void {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(patch)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
    return;
  } catch (err) {
    restore();
    throw err;
  }
}

test('resolveLlmTarget selects gemini-3.5-flash-lite or nvidia/nemotron-3.5-bolt-e4b accurately', () => {
  withEnv(
    {
      GEMINI_API_KEY: undefined,
      NVIDIA_API_KEY: undefined,
      LLM_PROVIDER: undefined,
      GEMINI_MODEL: undefined,
      NVIDIA_MODEL: undefined,
    },
    () => {
      // 1. Explicit NVIDIA key
      const nvExplicit = resolveLlmTarget({ nvidiaApiKey: 'nvapi-test-123' });
      assert.equal(nvExplicit.provider, 'nvidia');
      assert.equal(nvExplicit.model, 'nvidia/nemotron-3.5-bolt-e4b');

      // 2. Auto-detect nvapi- prefix passed in generic apiKey override
      const nvAuto = resolveLlmTarget({ apiKey: 'nvapi-auto-456' });
      assert.equal(nvAuto.provider, 'nvidia');
      assert.equal(nvAuto.model, 'nvidia/nemotron-3.5-bolt-e4b');

      // 3. Explicit Gemini key uses gemini-3.5-flash-lite
      const gemExplicit = resolveLlmTarget({ apiKey: 'AIzaSyFakeKey' });
      assert.equal(gemExplicit.provider, 'gemini');
      assert.equal(gemExplicit.model, 'gemini-3.5-flash-lite');

      // 4. Missing keys throws informative error
      assert.throws(() => resolveLlmTarget({ apiKey: 'MY_GEMINI_API_KEY' }), /No LLM API key/);
    },
  );

  withEnv(
    {
      GEMINI_API_KEY: 'AIzaSyServerGem',
      NVIDIA_API_KEY: 'nvapi-server-nv',
      LLM_PROVIDER: 'nvidia',
    },
    () => {
      const target = resolveLlmTarget();
      assert.equal(target.provider, 'nvidia');
      assert.equal(target.model, 'nvidia/nemotron-3.5-bolt-e4b');
    },
  );

  withEnv(
    {
      GEMINI_API_KEY: undefined,
      NVIDIA_API_KEY: 'nvapi-only-server',
      LLM_PROVIDER: undefined,
    },
    () => {
      const target = resolveLlmTarget();
      assert.equal(target.provider, 'nvidia');
      assert.equal(target.model, 'nvidia/nemotron-3.5-bolt-e4b');
    },
  );
});

test('NVIDIA Nemotron 3.5 Bolt E4B executes tool turns, structured JSON, and Rewind agent run end-to-end', async () => {
  const requests: Array<{ auth?: string; body: Record<string, unknown> }> = [];
  let turnCounter = 0;

  const mockServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      requests.push({ auth: req.headers.authorization, body });

      res.setHeader('Content-Type', 'application/json');

      if (body.response_format) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '<think>reasoning</think>```json\n{"ok":true,"note":"reconciled"}\n```',
                },
              },
            ],
            usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
          }),
        );
        return;
      }

      turnCounter += 1;
      if (turnCounter === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '<think>listing workspace first</think>',
                  tool_calls: [
                    {
                      id: 'call_list_1',
                      type: 'function',
                      function: { name: 'fs_list_files', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
          }),
        );
        return;
      }

      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'Workspace inspected cleanly with Nemotron Bolt E4.',
              },
            },
          ],
          usage: { prompt_tokens: 25, completion_tokens: 9, total_tokens: 34 },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address();
  assert.ok(addr && typeof addr === 'object');
  const mockBaseUrl = `http://127.0.0.1:${addr.port}/v1`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-nv-test-'));
  const stateFilePath = path.join(tmpDir, 'data', 'state.json');
  const eventLogFilePath = path.join(tmpDir, 'data', 'events.jsonl');

  try {
    await withEnv(
      {
        NVIDIA_API_BASE_URL: mockBaseUrl,
        GEMINI_API_KEY: undefined,
        NVIDIA_API_KEY: undefined,
      },
      async () => {
        const fakeNvKey = 'nvapi-ephemeral-secret-key-999';
        const kernel = new RewindServerKernel({
          workspaceRoot: path.join(tmpDir, 'workspace'),
          stateFilePath,
          eventLogFilePath,
        });

        // 1. Live agent run with NVIDIA key
        const runResult = await runLiveGeminiAgent(kernel, 'Inspect the workspace files.', {
          injectFailureAtStep: null,
          nvidiaApiKey: fakeNvKey,
        });

        assert.equal(runResult.telemetry.model, 'nvidia/nemotron-3.5-bolt-e4b');
        assert.equal(runResult.stepsExecuted, 1);
        assert.equal(runResult.telemetry.totalTokens, 64);
        assert.match(runResult.finalText, /Nemotron Bolt E4/);

        // 2. Direct structured JSON generation via NVIDIA NIM
        const target = resolveLlmTarget({ nvidiaApiKey: fakeNvKey });
        const jsonOut = await generateStructuredJson<{ ok: boolean; note: string }>(target, {
          systemInstruction: 'Return JSON.',
          prompt: 'Verify.',
          schemaName: 'verify_out',
          geminiSchema: {
            type: Type.OBJECT,
            properties: {
              ok: { type: Type.BOOLEAN },
              note: { type: Type.STRING },
            },
            required: ['ok', 'note'],
          },
          jsonSchema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              note: { type: 'string' },
            },
            required: ['ok', 'note'],
            additionalProperties: false,
          },
        });
        assert.deepEqual(jsonOut, { ok: true, note: 'reconciled' });

        // 3. Direct generateToolTurn check
        const singleTurn = await generateToolTurn(target, {
          systemInstruction: 'System',
          messages: [{ role: 'user', text: 'Done' }],
          tools: kernel.listAllTools().slice(0, 1),
        });
        assert.equal(singleTurn.toolCalls.length, 0);
        assert.ok(singleTurn.text.length > 0);

        // 4. Verify request auth & model + zero secret persistence
        assert.ok(requests.length >= 3);
        assert.equal(requests[0].auth, `Bearer ${fakeNvKey}`);
        assert.equal(requests[0].body.model, 'nvidia/nemotron-3.5-bolt-e4b');

        if (fs.existsSync(stateFilePath)) {
          assert.equal(fs.readFileSync(stateFilePath, 'utf8').includes(fakeNvKey), false);
        }
        if (fs.existsSync(eventLogFilePath)) {
          assert.equal(fs.readFileSync(eventLogFilePath, 'utf8').includes(fakeNvKey), false);
        }
      },
    );
  } finally {
    mockServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
