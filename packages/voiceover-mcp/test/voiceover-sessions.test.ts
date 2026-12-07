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

const turn = { sessionId: 'codex-session', turnId: 'codex-turn' };
const action = { kind: 'act', action: 'vo-rotor' } as const;
const read = { kind: 'read' } as const;

function fixture() {
  const calls: string[] = [];
  const controller = new AbortController();
  let cleanup: Awaited<ReturnType<VoiceOverSession['close']>> | undefined;
  const sdk: VoiceOverSession = {
    url: 'https://example.com/',
    signal: controller.signal,
    capabilities: ['read', 'move', 'observe', 'act'],
    async window() {
      throw new Error('Window verification belongs to the SDK.');
    },
    async run({ command }) {
      calls.push(command.kind);
      if (command.kind === 'act') {
        return {
          outcome: 'interrupted',
          dispatch: 'sent',
          reason: 'Safari window lost focus.',
          scopeLost: true,
        } as const;
      }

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
    if (input instanceof URL) {
      assert.equal(input.href, sdk.url);

      return sdk;
    }
    const { url, ...controls } = sdk;

    return { ...controls, applicationId: input.applicationId };
  });

  return { calls, sdk, sessions };
}

test('native commands and rotor input use the same SDK session and replay its receipt', async () => {
  const { calls, sessions } = fixture();
  const opened = await sessions.open({ url: 'https://example.com/' });
  assert.equal(opened.outcome, 'opened');
  assert.ok('sessionId' in opened);
  const sessionId = opened.sessionId;

  assert.equal(
    (await sessions.command({ sessionId, commandId: 'read', command: read })).outcome,
    'completed',
  );
  const command = { sessionId, commandId: 'rotor', command: action };
  const receipt = await sessions.command(command);
  assert.equal(receipt.outcome, 'interrupted');
  assert.equal(receipt.dispatch, 'sent');
  assert.deepEqual(await sessions.command(command), receipt);
  assert.equal((await sessions.command({ ...command, command: read })).outcome, 'blocked');
  assert.equal(
    (await sessions.command({ sessionId, commandId: 'other', command: action })).outcome,
    'blocked',
  );
  await sessions.shutdown();
  assert.deepEqual(calls, ['open', 'read', 'act', 'close']);

  const closed = await sessions.close(sessionId);
  assert.ok('cleanup' in closed);
  assert.equal(closed.cleanup?.status, 'verified');
});

test('an application session drains in-flight work before interrupt cleanup', async () => {
  const { sdk, sessions, calls } = fixture();
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  sdk.run = async () => {
    entered.resolve();
    await finish.promise;
    calls.push('settled');

    return { outcome: 'interrupted', dispatch: 'unknown', reason: 'Interrupted' };
  };
  const opened = await sessions.open({ applicationId: 'com.apple.TextEdit' }, { turn });
  assert.ok('sessionId' in opened);
  assert.equal(opened.applicationId, 'com.apple.TextEdit');
  const sessionId = opened.sessionId;
  const running = sessions.command({ sessionId, commandId: 'read', command: read }, { turn });
  await entered.promise;
  assert.equal(
    (await sessions.command({ sessionId, commandId: 'rotor', command: action })).outcome,
    'busy',
  );

  sessions.interrupt(turn);
  assert.deepEqual(calls, ['open']);
  finish.resolve();
  assert.equal((await running).dispatch, 'unknown');
  await sessions.shutdown();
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
