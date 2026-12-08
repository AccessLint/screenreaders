/// <reference lib="es2024.promise" />

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { VoiceOverSession } from '@accesslint/voiceover-protocol';
import { createConnectedWorker } from '../src/connected-worker.ts';
import { createVoiceOverSessions } from '../src/voiceover-sessions.ts';

const read = { kind: 'read' } as const;

function fixture() {
  const calls: string[] = [];
  const controller = new AbortController();
  let cleanup: Awaited<ReturnType<VoiceOverSession['close']>> | undefined;
  const sdk: VoiceOverSession = {
    url: 'https://example.com/',
    signal: controller.signal,
    capabilities: ['read', 'move'],
    async window() {
      throw new Error('Window verification belongs to the SDK.');
    },
    async run({ command }) {
      calls.push(command.kind);

      return {
        outcome: 'completed',
        dispatch: 'sent',
        source: 'current-speech',
        speech: 'Fixture',
      } as const;
    },
    async currentSpeech() {
      throw new Error('Use the native receipt.');
    },
    async move() {
      throw new Error('Use the native receipt.');
    },
    receipt() {},
    status() {
      return { phase: cleanup ? 'closed' : 'ready', expiresAt: 42, cleanup };
    },
    async close() {
      calls.push('close');
      controller.abort();
      cleanup = { status: 'verified', browser: 'closed', voiceover: 'restored', reason: 'closed' };

      return cleanup;
    },
  };
  const sessions = createVoiceOverSessions(async (input) => {
    calls.push('open');
    assert.equal(input.href, sdk.url);

    return sdk;
  });

  return { calls, sdk, sessions };
}

test('the hosted session replays command receipts and rejects a changed command with the same ID', async () => {
  const { calls, sdk, sessions } = fixture();
  const sessionId = 'test-session';
  const signal = new AbortController().signal;
  const opened = await sessions.open(new URL(sdk.url), { sessionId, signal });
  assert.equal(opened.outcome, 'opened');

  const command = { sessionId, commandId: 'read', command: read };
  const receipt = await sessions.command(command, { signal });
  assert.equal(receipt.outcome, 'completed');
  assert.deepEqual(await sessions.command(command, { signal }), receipt);
  assert.equal(
    (
      await sessions.command(
        { ...command, command: { kind: 'move', direction: 'forward' } },
        { signal },
      )
    ).outcome,
    'blocked',
  );
  const closed = await sessions.close(sessionId, signal);
  assert.ok('cleanup' in closed);
  assert.equal(closed.cleanup?.status, 'verified');
  await sessions.shutdown();
  assert.deepEqual(calls, ['open', 'read', 'close']);
});

test('hosted shutdown drains the active command before cleaning up the desktop', async () => {
  const { sdk, sessions, calls } = fixture();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  sdk.run = async (_input, { signal } = {}) => {
    entered.resolve();
    await finish.promise;
    assert.ok(signal?.aborted);
    calls.push('settled');

    return { outcome: 'interrupted', dispatch: 'unknown', reason: 'Interrupted' };
  };
  const sessionId = 'test-session';
  const signal = new AbortController().signal;
  const opened = await sessions.open(new URL(sdk.url), { sessionId, signal });
  assert.equal(opened.outcome, 'opened');
  const running = sessions.command({ sessionId, commandId: 'read', command: read }, { signal });
  await entered.promise;
  assert.equal(
    (await sessions.command({ sessionId, commandId: 'other', command: read }, { signal })).outcome,
    'busy',
  );

  const shutdown = sessions.shutdown();
  assert.deepEqual(calls, ['open']);
  finish.resolve();
  assert.equal((await running).dispatch, 'unknown');
  await shutdown;
  assert.deepEqual(calls, ['open', 'settled', 'close']);
});

test('the connected Mac registers only the embedded listener and shuts it down on disconnect', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'accesslint-worker-test-'));
  const stateFile = join(directory, 'worker.json');
  const connected = Promise.withResolvers<void>();
  const settings = { resource: 'https://mcp.example.test/mcp', port: 18443 };
  const registration = {
    worker_id: '11',
    account_id: '12',
    user_id: '13',
    test_url: 'https://example.com/',
  };
  const calls: string[] = [];
  let pairingCode: string | undefined;
  const worker = createConnectedWorker({
    settings,
    report(event) {
      pairingCode ??= event.pairingCode;
      if (event.connected) {
        connected.resolve();
      }
    },
    stateFile,
    async open() {
      throw new Error('Only the embedded MCP listener may open sessions.');
    },
    async startGateway(gatewaySettings, binding, stateDirectory) {
      assert.deepEqual(gatewaySettings, settings);
      assert.deepEqual(binding, registration);
      assert.equal(stateDirectory, directory);
      calls.push('start');

      return async () => {
        calls.push('stop');
      };
    },
    async fetcher(input, init) {
      try {
        const url = new URL(String(input));
        assert.equal(url.origin, 'https://app.accesslint.com');
        const secret = new Headers(init?.headers).get('authorization')?.split(' ')[1];
        assert.ok(secret);
        assert.equal(createHash('sha256').update(secret).digest('base64url'), pairingCode);
        assert.notEqual(secret, pairingCode);
        assert.equal(init?.body, '{}');
        if (url.pathname === '/api/v1/voiceover_worker/revoke') {
          calls.push('revoke');

          return new Response(null, { status: 204 });
        }
        assert.equal(url.pathname, '/api/v1/voiceover_worker/embedded');
        calls.push('register');

        return Response.json(registration);
      } catch (error) {
        connected.reject(error);

        return new Response(null, { status: 500 });
      }
    },
  });
  try {
    await worker.pair();
    await connected.promise;
    assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).approved, true);
    await worker.disconnect();
    await assert.rejects(readFile(stateFile, 'utf8'), { code: 'ENOENT' });
    assert.deepEqual(calls, ['register', 'start', 'stop', 'revoke']);
  } finally {
    await worker.shutdown();
    await rm(directory, { recursive: true, force: true });
  }
});
