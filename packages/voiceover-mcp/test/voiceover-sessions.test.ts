/// <reference lib="es2024.promise" />

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { VoiceOverSession } from '@accesslint/voiceover';
import { createVoiceOverSessions } from '../src/voiceover-sessions.ts';

const target = { bundleId: 'com.apple.Safari', processId: 123, windowTitle: 'Fixture' };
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
    capabilities: ['read', 'move'],
    async window() {
      calls.push('scope');

      return target;
    },
    async run({ command }) {
      calls.push(command.kind);

      return {
        outcome: 'completed',
        dispatch: 'sent',
        source: 'current-speech',
        speech: 'Fixture',
      };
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
  const actions = {
    async observe() {
      return { outcome: 'observed' as const };
    },
    async act(window: typeof target, input: typeof action, _options?: { signal?: AbortSignal }) {
      assert.deepEqual(window, target);
      assert.equal(input.action, 'vo-rotor');
      calls.push('rotor');

      return { outcome: 'observed' as const, actionStatus: 'sent' as const };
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
  }, actions);

  return { calls, sdk, sessions };
}

test('native commands and rotor input reuse one SDK session and replay a receipt without input', async () => {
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
  assert.equal(receipt.outcome, 'observed');
  assert.equal(receipt.dispatch, 'sent');
  assert.deepEqual(await sessions.command(command), receipt);
  assert.equal((await sessions.command({ ...command, command: read })).outcome, 'blocked');
  assert.deepEqual(calls, ['open', 'read', 'scope', 'rotor', 'scope']);

  const closed = await sessions.close(sessionId);
  assert.ok('cleanup' in closed);
  assert.equal(closed.cleanup?.status, 'verified');
});

test('lost scope blocks further input and preserves evidence of dispatch', async () => {
  const { calls, sdk, sessions } = fixture();
  const getWindow = sdk.window;
  let checks = 0;
  sdk.window = async () => {
    checks++;
    if (checks > 1) {
      throw new Error('Safari window lost focus.');
    }

    return getWindow();
  };
  const opened = await sessions.open({ url: 'https://example.com/' });
  assert.ok('sessionId' in opened);
  const sessionId = opened.sessionId;
  const receipt = await sessions.command({ sessionId, commandId: 'rotor', command: action });
  assert.equal(receipt.outcome, 'interrupted');
  assert.equal(receipt.dispatch, 'sent');
  assert.equal(
    (await sessions.command({ sessionId, commandId: 'other', command: action })).outcome,
    'blocked',
  );
  await sessions.shutdown();
  assert.deepEqual(calls, ['open', 'scope', 'rotor', 'close']);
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
