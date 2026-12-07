/// <reference lib="es2024.promise" />

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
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

test('an outbound worker keeps its credential private and reports native cleanup', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'accesslint-worker-test-'));
  const stateFile = join(directory, 'worker.json');
  const opened = randomUUID();
  const read = randomUUID();
  const close = randomUUID();
  const finished = Promise.withResolvers<void>();
  const { sdk, calls } = fixture();
  let pairingCode: string | undefined;
  let openDispatched = false;
  const worker = createConnectedWorker({
    report(event) {
      pairingCode ??= event.pairingCode;
    },
    stateFile,
    async open(target) {
      assert.ok(target instanceof URL);
      assert.equal(target.href, sdk.url);

      return sdk;
    },
    async fetcher(input, init) {
      try {
        const url = new URL(String(input));
        assert.equal(url.origin, 'https://app.accesslint.com');
        const headers = new Headers(init?.headers);
        const secret = headers.get('authorization')?.split(' ')[1];
        const data = JSON.parse(String(init?.body));
        assert.ok(secret);
        assert.equal(createHash('sha256').update(secret).digest('base64url'), pairingCode);
        assert.notEqual(secret, pairingCode);
        if (url.pathname.endsWith('/revoke')) {
          return new Response(null, { status: 204 });
        }

        if (data.receipt?.id === opened) {
          assert.equal(data.receipt.result.outcome, 'opened');

          return Response.json({
            operation: {
              id: read,
              kind: 'command',
              arguments: {
                sessionId: data.receipt.result.sessionId,
                commandId: 'read-1',
                command: { kind: 'read' },
              },
            },
          });
        }

        if (data.receipt?.id === read) {
          assert.equal(data.receipt.result.speech, 'Fixture');

          return Response.json({
            operation: {
              id: close,
              kind: 'close',
              arguments: { sessionId: data.receipt.result.sessionId },
            },
          });
        }

        if (data.receipt?.id === close) {
          assert.equal(data.receipt.result.cleanup.status, 'verified');
          finished.resolve();

          return Response.json({});
        }

        if (openDispatched) {
          return Response.json({});
        }

        openDispatched = true;

        return Response.json({
          operation: { id: opened, kind: 'open', arguments: { url: sdk.url } },
        });
      } catch (error) {
        finished.reject(error);

        return new Response(null, { status: 500 });
      }
    },
  });
  try {
    await worker.pair();
    await finished.promise;
    assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).approved, true);
    assert.deepEqual(calls, ['read', 'close']);
    await worker.disconnect();
    await assert.rejects(readFile(stateFile, 'utf8'), { code: 'ENOENT' });
  } finally {
    await worker.shutdown();
    await rm(directory, { recursive: true, force: true });
  }
});
