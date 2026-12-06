/// <reference lib="es2024.promise" />

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';

type RpcResponse = {
  jsonrpc: string;
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

const installedExecutable = process.env.ACCESSLINT_VOICEOVER_TEST_EXECUTABLE;

async function connect(t: TestContext) {
  const command = installedExecutable ?? process.execPath;
  const args = installedExecutable
    ? []
    : [fileURLToPath(new URL('../lib/voiceover-mcp.cjs', import.meta.url))];
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<RpcResponse>>>();
  let nextId = 0;
  let stderr = '';

  function failPending(error: unknown) {
    for (const { reject } of pending.values()) {
      reject(error);
    }
    pending.clear();
  }

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  child.stdin.on('error', failPending);
  child.on('error', failPending);
  child.on('close', (code) => {
    failPending(new Error(`MCP process exited (${code}) ${stderr}`));
  });
  lines.on('line', (line) => {
    try {
      const message: RpcResponse = JSON.parse(line);
      const id = message.id;
      const waiting = id === undefined ? undefined : pending.get(id);
      if (id !== undefined && waiting) {
        pending.delete(id);
        waiting.resolve(message);
      }
    } catch (error) {
      failPending(error);
    }
  });
  t.after(() => {
    lines.close();
    child.stdin.end();
    child.kill();
  });

  function send(message: { id?: number; method: string; params?: Record<string, unknown> }) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  async function request(method: string, params: Record<string, unknown> = {}) {
    const id = ++nextId;
    const deferred = Promise.withResolvers<RpcResponse>();
    pending.set(id, deferred);
    send({ id, method, params });

    const response = await deferred.promise;
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.error, undefined);
    assert.ok(response.result);

    return response.result;
  }

  const protocolVersion = '2025-11-25';
  const info = await request('initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  assert.equal(info.protocolVersion, protocolVersion);
  send({ method: 'notifications/initialized' });
  assert.deepEqual(await request('ping'), {});

  return request;
}

test('stdio MCP supports initialization, tool discovery, and a read-only status call', {
  timeout: 8000,
}, async (t) => {
  const request = await connect(t);
  const { tools } = await request('tools/list');
  assert.ok(Array.isArray(tools));
  assert.deepEqual(tools.map(({ name }) => name).sort(), [
    'voiceover_interrupt_cleanup',
    'voiceover_session_close',
    'voiceover_session_command',
    'voiceover_session_open',
    'voiceover_session_status',
    'voiceover_status',
  ]);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
  }
  assert.equal(
    tools.find(({ name }) => name === 'voiceover_session_open')?.inputSchema.properties
      .applicationId.type,
    'string',
  );
  for (const target of [{ url: 'relative-url' }, { applicationId: 'invalid id' }]) {
    const reply = await request('tools/call', {
      name: 'voiceover_session_open',
      arguments: target,
    });
    const status = reply.structuredContent as Record<string, unknown>;
    assert.equal(status.outcome, 'blocked');
    assert.equal(status.phase, 'closed');
  }

  const interrupt = await request('tools/call', {
    name: 'voiceover_interrupt_cleanup',
    arguments: {
      session_id: 'unowned-session',
      turn_id: 'unowned-turn',
    },
  });
  assert.deepEqual(interrupt.content, []);

  const result = await request('tools/call', { name: 'voiceover_status', arguments: {} });
  assert.ok(result.structuredContent && typeof result.structuredContent === 'object');
  assert.ok('platform' in result.structuredContent);
  assert.equal(result.structuredContent.platform, process.platform);
  if (process.platform === 'darwin') {
    assert.ok('voiceOverRunning' in result.structuredContent);
    assert.equal(typeof result.structuredContent.voiceOverRunning, 'boolean');

    const reply = await request('tools/call', {
      name: 'voiceover_status',
      arguments: { checkPermissions: true },
    });
    const status = reply.structuredContent as Record<string, unknown>;
    assert.equal(status.voiceOverRunning, result.structuredContent.voiceOverRunning);
    assert.equal(status.permissionCheckError, undefined);
    assert.ok(status.permissions && typeof status.permissions === 'object');
    assert.ok('accessibilityTrusted' in status.permissions);
    assert.equal(typeof status.permissions.accessibilityTrusted, 'boolean');
  }
});
