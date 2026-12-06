import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

test('AccountStore + Express session auth isolates tenants and authenticates per-user MCP bearer tokens', async () => {
  const { createRewindApp } = await import('../server.ts');
  const { TenantManager } = await import('./tenantManager.ts');
  const { loadRuntimeConfig } = await import('./config.ts');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-auth-test-'));
  const prevDataDir = process.env.REWIND_DATA_DIR;
  const prevWorkspaceDir = process.env.REWIND_WORKSPACE_DIR;
  const prevMcpToken = process.env.REWIND_MCP_TOKEN;
  const prevTenants = process.env.REWIND_TENANTS;

  process.env.REWIND_DATA_DIR = tmpRoot;
  process.env.REWIND_WORKSPACE_DIR = path.join(tmpRoot, 'default-workspace');
  delete process.env.REWIND_MCP_TOKEN;
  delete process.env.REWIND_TENANTS;

  const runtimeConfig = loadRuntimeConfig();
  const tenants = new TenantManager(runtimeConfig);
  const app = createRewindApp(tenants, runtimeConfig);
  const server = http.createServer(app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    // 1. Unauthenticated session returns null
    const anonRes = await fetch(`${baseUrl}/api/auth/session`);
    assert.equal(anonRes.status, 200);
    const anonBody = (await anonRes.json()) as { user: unknown; mcpToken: unknown };
    assert.equal(anonBody.user, null);
    assert.equal(anonBody.mcpToken, null);

    // 2. Sign up User A -> HttpOnly SameSite=Lax cookie + isolated tenant + rw_mcp_ token
    const signupARes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Alice',
        email: 'alice@example.com',
        password: 'password-alice-123',
      }),
    });
    assert.equal(signupARes.status, 201);
    const cookieHeaderA = signupARes.headers.get('set-cookie') ?? '';
    assert.match(cookieHeaderA, /rewind_session=/);
    assert.match(cookieHeaderA, /HttpOnly/i);
    assert.match(cookieHeaderA, /SameSite=Lax/i);
    const cookieA = cookieHeaderA.split(';')[0];

    const signupA = (await signupARes.json()) as {
      user: { id: string; email: string; tenantId: string };
      mcpToken: string;
    };
    assert.equal(signupA.user.email, 'alice@example.com');
    assert.match(signupA.user.tenantId, /^usr_/);
    assert.match(signupA.mcpToken, /^rw_mcp_/);

    // 3. Wrong password returns 401; valid login returns 200 + fresh cookie
    const badLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'wrong-password' }),
    });
    assert.equal(badLoginRes.status, 401);

    const goodLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'password-alice-123' }),
    });
    assert.equal(goodLoginRes.status, 200);
    const freshCookieA = (goodLoginRes.headers.get('set-cookie') ?? '').split(';')[0];
    assert.ok(freshCookieA.startsWith('rewind_session='));

    // 4. Session endpoint restores user & mcpToken from cookie
    const sessionARes = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: freshCookieA },
    });
    assert.equal(sessionARes.status, 200);
    const sessionA = (await sessionARes.json()) as {
      user: { tenantId: string } | null;
      mcpToken: string | null;
    };
    assert.equal(sessionA.user?.tenantId, signupA.user.tenantId);
    assert.equal(sessionA.mcpToken, signupA.mcpToken);

    // 5. Per-user MCP bearer token authenticates /mcp tools/list & invalid rw_mcp_* returns 401
    const badMcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer rw_mcp_definitely_invalid',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(badMcpRes.status, 401);

    const goodMcpRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signupA.mcpToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    assert.equal(goodMcpRes.status, 200);
    const mcpTools = (await goodMcpRes.json()) as { result: { tools: Array<{ name: string }> } };
    assert.equal(mcpTools.result.tools.length, 19);

    // 6. Sign up User B -> isolated tenantId; writing into User A tenant does not appear in User B
    const signupBRes = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Bob',
        email: 'bob@example.com',
        password: 'password-bob-123',
      }),
    });
    assert.equal(signupBRes.status, 201);
    const cookieB = (signupBRes.headers.get('set-cookie') ?? '').split(';')[0];
    const signupB = (await signupBRes.json()) as {
      user: { tenantId: string };
      mcpToken: string;
    };
    assert.notEqual(signupB.user.tenantId, signupA.user.tenantId);
    assert.notEqual(signupB.mcpToken, signupA.mcpToken);

    const writeARes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signupA.mcpToken}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'fs_write_file',
          arguments: { path: 'alice-only.txt', content: 'isolated secret note' },
        },
      }),
    });
    assert.equal(writeARes.status, 200);

    const filesARes = await fetch(`${baseUrl}/api/workspace/files`, {
      headers: { Cookie: freshCookieA },
    });
    const filesA = (await filesARes.json()) as { files: Array<{ path: string }> };
    assert.ok(filesA.files.some((f) => f.path === 'alice-only.txt'));

    const filesBRes = await fetch(`${baseUrl}/api/workspace/files`, {
      headers: { Cookie: cookieB },
    });
    const filesB = (await filesBRes.json()) as { files: Array<{ path: string }> };
    assert.equal(
      filesB.files.some((f) => f.path === 'alice-only.txt'),
      false,
    );

    // 7. Rotate MCP token -> old token rejected (401), new token accepted (200)
    const rotateRes = await fetch(`${baseUrl}/api/auth/mcp-token/rotate`, {
      method: 'POST',
      headers: { Cookie: freshCookieA },
    });
    assert.equal(rotateRes.status, 200);
    const rotated = (await rotateRes.json()) as { mcpToken: string };
    assert.match(rotated.mcpToken, /^rw_mcp_/);
    assert.notEqual(rotated.mcpToken, signupA.mcpToken);

    const oldTokenCheck = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signupA.mcpToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }),
    });
    assert.equal(oldTokenCheck.status, 401);

    const newTokenCheck = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${rotated.mcpToken}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: {} }),
    });
    assert.equal(newTokenCheck.status, 200);

    // 7b. POST /api/workspace/target switches root without deleting files & rejects missing paths
    const customProjectDir = path.join(tmpRoot, 'existing-project');
    fs.mkdirSync(customProjectDir, { recursive: true });
    fs.writeFileSync(path.join(customProjectDir, 'keep-me.ts'), 'export const alive = true;\n', 'utf8');

    const badTargetRes = await fetch(`${baseUrl}/api/workspace/target`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: freshCookieA },
      body: JSON.stringify({ targetPath: path.join(tmpRoot, 'does-not-exist') }),
    });
    assert.equal(badTargetRes.status, 400);

    const goodTargetRes = await fetch(`${baseUrl}/api/workspace/target`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: freshCookieA },
      body: JSON.stringify({ targetPath: customProjectDir }),
    });
    assert.equal(goodTargetRes.status, 200);
    const targetBody = (await goodTargetRes.json()) as {
      workspaceRoot: string;
      snapshot: { workspaceFiles: Array<{ path: string }> };
    };
    assert.equal(targetBody.workspaceRoot, path.resolve(customProjectDir));
    assert.ok(targetBody.snapshot.workspaceFiles.some((f) => f.path === 'keep-me.ts'));
    assert.equal(
      fs.readFileSync(path.join(customProjectDir, 'keep-me.ts'), 'utf8'),
      'export const alive = true;\n',
    );

    // 8. Logout clears cookie and invalidates session token
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: freshCookieA },
    });
    assert.equal(logoutRes.status, 200);
    assert.match(logoutRes.headers.get('set-cookie') ?? '', /Max-Age=0/);

    const postLogoutRes = await fetch(`${baseUrl}/api/auth/session`, {
      headers: { Cookie: freshCookieA },
    });
    const postLogout = (await postLogoutRes.json()) as { user: unknown; mcpToken: unknown };
    assert.equal(postLogout.user, null);
    assert.equal(postLogout.mcpToken, null);
    void cookieA;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDataDir === undefined) delete process.env.REWIND_DATA_DIR;
    else process.env.REWIND_DATA_DIR = prevDataDir;
    if (prevWorkspaceDir === undefined) delete process.env.REWIND_WORKSPACE_DIR;
    else process.env.REWIND_WORKSPACE_DIR = prevWorkspaceDir;
    if (prevMcpToken === undefined) delete process.env.REWIND_MCP_TOKEN;
    else process.env.REWIND_MCP_TOKEN = prevMcpToken;
    if (prevTenants === undefined) delete process.env.REWIND_TENANTS;
    else process.env.REWIND_TENANTS = prevTenants;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('CLI init auto-installer creates .bak backup and configures antigravity, cursor, and claude', async () => {
  const { installMcpClientConfig } = await import('../cli/rewind.ts');
  const tmpCfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-cli-init-'));

  try {
    const agPath = path.join(tmpCfgDir, 'ag', 'mcp_config.json');
    fs.mkdirSync(path.dirname(agPath), { recursive: true });
    fs.writeFileSync(agPath, JSON.stringify({ mcpServers: { existing: { url: 'http://x' } } }), 'utf8');

    const agRes = installMcpClientConfig({
      client: 'antigravity',
      serverUrl: 'http://localhost:3000/mcp',
      token: 'rw_mcp_test_123',
      configPathOverride: agPath,
    });
    assert.equal(agRes.backupPath, `${agPath}.bak`);
    assert.equal(fs.existsSync(`${agPath}.bak`), true);
    const agJson = JSON.parse(fs.readFileSync(agPath, 'utf8')) as {
      mcpServers: Record<string, { serverUrl?: string; headers?: { Authorization: string } }>;
    };
    assert.equal(agJson.mcpServers.existing?.serverUrl, undefined);
    assert.equal(agJson.mcpServers.rewind.serverUrl, 'http://localhost:3000/mcp');
    assert.equal(agJson.mcpServers.rewind.headers?.Authorization, 'Bearer rw_mcp_test_123');

    const cursorPath = path.join(tmpCfgDir, 'cursor', 'mcp.json');
    const cursorRes = installMcpClientConfig({
      client: 'cursor',
      configPathOverride: cursorPath,
    });
    assert.equal(cursorRes.backupPath, null);
    const cursorJson = JSON.parse(fs.readFileSync(cursorPath, 'utf8')) as {
      mcpServers: { rewind: { url?: string } };
    };
    assert.equal(cursorJson.mcpServers.rewind.url, 'http://localhost:3000/mcp');

    const claudePath = path.join(tmpCfgDir, 'claude_desktop_config.json');
    installMcpClientConfig({ client: 'claude', configPathOverride: claudePath });
    const claudeJson = JSON.parse(fs.readFileSync(claudePath, 'utf8')) as {
      mcpServers: { rewind: { type?: string; url?: string } };
    };
    assert.equal(claudeJson.mcpServers.rewind.type, 'http');
    assert.equal(claudeJson.mcpServers.rewind.url, 'http://localhost:3000/mcp');
  } finally {
    fs.rmSync(tmpCfgDir, { recursive: true, force: true });
  }
});
