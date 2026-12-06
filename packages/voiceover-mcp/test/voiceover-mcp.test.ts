/// <reference lib="es2024.promise" />

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';

type RpcResponse = {
  jsonrpc: string;
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

const installedExecutable = process.env.ACCESSLINT_VOICEOVER_TEST_EXECUTABLE;

async function connect(t: TestContext, packageDirectory?: string, preview = false) {
  const command = installedExecutable ?? process.execPath;
  const args = installedExecutable
    ? []
    : [fileURLToPath(new URL('../lib/voiceover-mcp.cjs', import.meta.url))];
  if (preview) {
    args.push('--safari-preview');
  }
  const env = { ...process.env, ACCESSLINT_VOICEOVER_PACKAGE: packageDirectory };
  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<RpcResponse>>>();
  const received = new Set<number>();
  const exited = Promise.withResolvers<number | null>();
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
    exited.resolve(code);
    failPending(new Error(`MCP process exited (${code}) ${stderr}`));
  });
  lines.on('line', (line) => {
    try {
      const message: RpcResponse = JSON.parse(line);
      const id = message.id;
      if (id !== undefined) {
        received.add(id);
      }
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

  function start(method: string, params: Record<string, unknown> = {}) {
    const id = ++nextId;
    const deferred = Promise.withResolvers<RpcResponse>();
    pending.set(id, deferred);
    send({ id, method, params });

    return { id, response: deferred.promise };
  }

  async function request(method: string, params: Record<string, unknown> = {}) {
    const response = await start(method, params).response;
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

  async function call(name: string, args: object = {}) {
    const reply = await request('tools/call', { name, arguments: args });

    return reply.structuredContent as Record<string, unknown>;
  }

  return { call, child, exited: exited.promise, received, request, send, start };
}

test('stdio MCP supports initialization, tool discovery, and a read-only status call', {
  timeout: 8000,
}, async (t) => {
  const { request } = await connect(t);
  const { tools } = await request('tools/list');
  assert.ok(Array.isArray(tools));
  assert.deepEqual(tools.map(({ name }) => name).sort(), [
    'voiceover_act',
    'voiceover_interrupt_cleanup',
    'voiceover_observe',
    'voiceover_start',
    'voiceover_status',
    'voiceover_stop',
  ]);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object');
  }
  assert.equal(
    tools.find(({ name }) => name === 'voiceover_act')?.inputSchema.properties.expectedPhrase.type,
    'string',
  );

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
  }
});

function fakePackage(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'voiceover-mcp-fake-package-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ main: './lease.cjs' }));
  writeFileSync(
    join(directory, 'lease.cjs'),
    `
    const { appendFileSync } = require('node:fs')
    const { join } = require('node:path')
    const { setTimeout: delay } = require('node:timers/promises')
    const cleanup = { status: 'verified', reason: 'closed' }
    exports.openVoiceOver = async (url, { signal }) => {
      if (new URL(url).pathname === '/opening') {
        appendFileSync(join(__dirname, 'events'), 'opening\\n')
        try {
          await delay(5_000, undefined, { signal })
        } catch (error) {
          throw Object.assign(error, { cleanup })
        }
      }
      let phase = 'ready'
      let cursor = 0
      const receipts = new Map()
      function close() {
        if (phase !== 'closed') appendFileSync(join(__dirname, 'events'), 'closed\\n')
        phase = 'closed'
        return cleanup
      }
      return {
        url,
        capabilities: ['read', 'move'],
        status: () => ({ phase, expiresAt: Date.now() + 60_000, cleanup: phase === 'closed' ? cleanup : undefined }),
        receipt: id => receipts.get(id),
        async run({ id, command }, { signal }) {
          if (receipts.has(id)) return receipts.get(id)
          phase = 'busy'
          receipts.set(id, { outcome: 'pending' })
          try {
            if (command.direction === 'out') await delay(5_000, undefined, { signal })
            if (command.direction === 'forward') cursor++
            phase = 'ready'
            receipts.set(id, { outcome: 'completed', dispatch: 'sent', speech: 'Item ' + cursor })
          } catch (error) {
            close()
            receipts.set(id, { outcome: 'interrupted', dispatch: 'unknown' })
          }
          return receipts.get(id)
        },
        async close() { return close() },
      }
    }
  `,
  );

  return directory;
}

test('package mode exposes four scoped tools, tracks a cursor, and reports a cancelled command through status', {
  timeout: 8_000,
}, async (t) => {
  const directory = fakePackage(t);
  const first = await connect(t, directory);
  const other = await connect(t, directory);
  const { call } = first;
  const { tools } = await first.request('tools/list');
  assert.ok(Array.isArray(tools));
  assert.deepEqual(tools.map(({ name }) => name).sort(), [
    'voiceover_interrupt_cleanup',
    'voiceover_session_close',
    'voiceover_session_command',
    'voiceover_session_open',
    'voiceover_session_status',
  ]);
  const { sessionId, outcome } = await call('voiceover_session_open', {
    url: 'http://localhost:8000/',
  });
  assert.equal(outcome, 'opened');
  assert.equal(typeof sessionId, 'string');
  assert.deepEqual(await other.call('voiceover_session_status', { sessionId }), {
    outcome: 'missing',
  });
  assert.equal(
    (await call('voiceover_session_open', { url: 'http://localhost:8001/' })).outcome,
    'busy',
  );
  const move = { sessionId, commandId: 'move', command: { kind: 'move', direction: 'forward' } };
  assert.equal((await call('voiceover_session_command', move)).speech, 'Item 1');
  assert.equal((await call('voiceover_session_command', move)).speech, 'Item 1');
  const read = { sessionId, commandId: 'read', command: { kind: 'read' } };
  assert.equal((await call('voiceover_session_command', read)).speech, 'Item 1');
  const command = {
    sessionId,
    commandId: 'cancelled',
    command: { kind: 'move', direction: 'out' },
  };
  const waiting = first.start('tools/call', {
    name: 'voiceover_session_command',
    arguments: command,
  });
  void waiting.response.catch(() => {});
  assert.equal((await call('voiceover_session_status', { sessionId })).phase, 'busy');
  assert.equal(
    (await call('voiceover_session_command', { ...read, commandId: 'overlap' })).outcome,
    'busy',
  );
  first.send({ method: 'notifications/cancelled', params: { requestId: waiting.id } });
  let status = await call('voiceover_session_status', { sessionId, commandId: 'cancelled' });
  for (let retry = 0; status.phase !== 'closed' && retry < 20; retry++) {
    await delay(10);
    status = await call('voiceover_session_status', { sessionId, commandId: 'cancelled' });
  }
  assert.equal(status.phase, 'closed');
  assert.deepEqual(status.receipt, { outcome: 'interrupted', dispatch: 'unknown' });
  assert.deepEqual(status.cleanup, { status: 'verified', reason: 'closed' });
  assert.equal(first.received.has(waiting.id), false);
  assert.equal((await call('voiceover_session_close', { sessionId })).phase, 'closed');
  assert.equal((await call('voiceover_session_close', { sessionId })).phase, 'closed');
  const next = await call('voiceover_session_open', { url: 'http://localhost:8000/' });
  assert.equal(next.outcome, 'opened');
  assert.equal(
    (await call('voiceover_session_command', { ...command, sessionId: next.sessionId })).dispatch,
    'not-sent',
  );
  await call('voiceover_session_close', { sessionId: next.sessionId });
  assert.equal(readFileSync(join(directory, 'events'), 'utf8'), 'closed\nclosed\n');
});

test('matching Codex Interrupt cancels startup and stdin EOF closes the next lease', {
  timeout: 8_000,
}, async (t) => {
  const directory = fakePackage(t);
  const mcp = await connect(t, directory);
  const { call } = mcp;
  const metadata = { sessionId: 'host', 'x-codex-turn-metadata': { turn_id: 'opening' } };
  const opening = mcp.start('tools/call', {
    name: 'voiceover_session_open',
    arguments: { url: 'http://localhost/opening' },
    _meta: metadata,
  });
  assert.equal((await call('voiceover_session_status')).phase, 'opening');
  assert.equal(readFileSync(join(directory, 'events'), 'utf8'), 'opening\n');
  await call('voiceover_interrupt_cleanup', { session_id: 'host', turn_id: 'other' });
  assert.equal((await call('voiceover_session_status')).phase, 'opening');
  await call('voiceover_interrupt_cleanup', { session_id: 'host', turn_id: 'opening' });
  const opened = (await opening.response).result?.structuredContent as Record<string, unknown>;
  assert.equal(opened.phase, 'closed');
  assert.deepEqual(opened.cleanup, { status: 'verified', reason: 'closed' });
  assert.equal(
    (await call('voiceover_session_open', { url: 'http://localhost/' })).outcome,
    'opened',
  );
  mcp.child.stdin.end();
  assert.equal(await mcp.exited, 0);
  assert.equal(readFileSync(join(directory, 'events'), 'utf8'), 'opening\nclosed\n');
});

test('a closed output pipe closes a ready session even while stdin is open', {
  timeout: 8_000,
}, async (t) => {
  const directory = fakePackage(t);
  const mcp = await connect(t, directory);
  assert.equal(
    (await mcp.call('voiceover_session_open', { url: 'http://localhost/' })).outcome,
    'opened',
  );
  const outputClosed = once(mcp.child.stdout, 'close');
  mcp.child.stdout.destroy();
  await outputClosed;
  void mcp.start('ping').response.catch(() => {});
  const events = join(directory, 'events');
  for (let attempt = 0; !existsSync(events) && attempt < 40; attempt++) {
    await delay(25);
  }
  assert.equal(readFileSync(events, 'utf8'), 'closed\n');
});

const installedPackage = process.env.ACCESSLINT_VOICEOVER_TEST_PACKAGE;
const graphicalURL = process.env.ACCESSLINT_VOICEOVER_TEST_URL;

test('the installed SDK handles URL validation over MCP stdio', {
  skip: !installedExecutable && !installedPackage,
  timeout: 8_000,
}, async (t) => {
  const { call } = await connect(t, installedPackage, true);
  const reply = await call('voiceover_session_open', { url: 'relative-url' });
  assert.equal(reply.outcome, 'blocked');
  assert.equal(reply.phase, 'closed');
  assert.match(String(reply.reason), /absolute HTTP or HTTPS URL/);
});

test('the installed SDK moves Voiceover across successive MCP calls on the test desktop', {
  skip: (!installedExecutable && !installedPackage) || !graphicalURL,
  timeout: 230_000,
}, async (t) => {
  const { call } = await connect(t, installedPackage, true);
  const opened = await call('voiceover_session_open', { url: graphicalURL });
  assert.equal(opened.outcome, 'opened', JSON.stringify(opened));
  const { sessionId } = opened;
  assert.equal(typeof sessionId, 'string');
  const commands = [
    { kind: 'read' },
    { kind: 'move', direction: 'forward' },
    { kind: 'move', direction: 'backward' },
    { kind: 'move', direction: 'in' },
    { kind: 'move', direction: 'out' },
  ];
  const utterances = new Set<string>();
  try {
    for (const [index, command] of commands.entries()) {
      const input = { sessionId, commandId: String(index), command };
      const receipt = await call('voiceover_session_command', input);
      assert.equal(receipt.outcome, 'completed', JSON.stringify(receipt));
      assert.equal(receipt.dispatch, 'sent');
      assert.deepEqual(await call('voiceover_session_command', input), receipt);
      if (typeof receipt.speech === 'string') {
        utterances.add(receipt.speech);
      }
    }
    assert.ok(
      utterances.size > 1,
      'Expected different Voiceover speech across navigation commands.',
    );
  } finally {
    await call('voiceover_session_close', { sessionId });
    let status = await call('voiceover_session_status', { sessionId });
    for (let attempt = 0; status.phase === 'closing' && attempt < 40; attempt++) {
      await delay(1_000);
      status = await call('voiceover_session_status', { sessionId });
    }
    assert.equal(status.phase, 'closed', JSON.stringify(status));
    const cleanup = status.cleanup as Record<string, unknown>;
    assert.equal(cleanup.status, 'verified', JSON.stringify(cleanup));
    assert.equal(cleanup.browser, 'closed');
    assert.equal(cleanup.voiceover, 'restored');
  }
});
