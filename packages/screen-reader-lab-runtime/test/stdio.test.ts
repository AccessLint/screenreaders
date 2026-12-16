import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type {
  VoiceOverCommand,
  VoiceOverCommandReceipt,
  VoiceOverSession,
} from '@accesslint/voiceover';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createGatewayLeases } from '../src/gateway-leases.ts';
import { runStdio } from '../src/stdio.ts';

function fixtureSession(target: string, close: VoiceOverSession['close']): VoiceOverSession {
  function run(request: {
    id: string;
    command: VoiceOverCommand;
  }): Promise<VoiceOverCommandReceipt>;
  function run(
    request: Parameters<VoiceOverSession['run']>[0],
  ): ReturnType<VoiceOverSession['run']>;
  async function run({
    command,
  }: Parameters<VoiceOverSession['run']>[0]): ReturnType<VoiceOverSession['run']> {
    if (command.kind === 'rotor') {
      return {
        outcome: 'observed',
        dispatch: 'sent',
        actionStatus: 'sent',
        action: command.action,
        source: 'action-sample',
        speech: 'Headings',
        cursorText: 'Name',
        lastPhrase: 'Headings',
        rotorOpen: command.action !== 'select' && command.action !== 'cancel',
        after: { timeMs: 1, phrase: 'Headings', voiceOverCursor: 'Name', keyboardCursor: '' },
      };
    }

    if (command.kind === 'act') {
      const phrase = command.action === 'vo-activate' ? 'Name, edit text' : 'Name updated';
      const sample = { timeMs: 1, phrase, voiceOverCursor: 'Name', keyboardCursor: 'Name' };

      return {
        outcome: 'observed',
        dispatch: 'sent',
        actionStatus: 'sent',
        action: command.action,
        source: 'action-sample',
        speech: command.text === 'again' ? null : phrase,
        cursorText: 'Name',
        lastPhrase: command.text === 'again' ? null : phrase,
        baseline: { ...sample, phrase: command.text === 'again' ? phrase : 'Heading' },
        after: sample,
      };
    }

    if (command.kind === 'move') {
      return {
        outcome: 'completed',
        dispatch: 'sent',
        speech: null,
        source: 'move-announcement',
        cursorText: 'Reviews link',
        lastPhrase: null,
        cursorProgress: 'changed',
      };
    }

    return { outcome: 'completed', dispatch: 'sent', speech: 'Fixture', source: 'cursor-text' };
  }

  return {
    url: target,
    async preview() {
      return '/9j/fixture';
    },
    signal: new AbortController().signal,
    capabilities: ['read', 'move', 'act', 'rotor'],
    async currentSpeech() {
      return 'Fixture';
    },
    async move() {
      throw new Error('Use the command interface');
    },
    async window() {
      throw new Error('No desktop required');
    },
    receipt() {},
    run,
    status() {
      return { phase: 'ready', expiresAt: Date.now() + 60_000 };
    },
    close,
  };
}

test('stdio accepts a new URL per session and reserves the desktop until cleanup', {
  timeout: 8000,
}, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voiceover-stdio-'));
  const target = 'https://fixture.test/checkout?a=1&b=2#payment';
  const next = 'http://127.0.0.1:8080/other';
  const visited: string[] = [];
  const cleanup = {
    status: 'verified',
    browser: 'closed',
    voiceover: 'unchanged',
    reason: 'Closed',
  } as const;
  let closes = 0;
  const open = async (url: URL) => {
    visited.push(url.href);

    return fixtureSession(url.href, async () => {
      closes++;

      return cleanup;
    });
  };
  const connections: Array<() => Promise<void>> = [];
  t.after(async () => {
    await Promise.all(connections.map((close) => close()));
    await rm(dir, { recursive: true, force: true });
  });

  async function connect(policy: URL | 'per-session' = 'per-session') {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output })[Symbol.asyncIterator]();
    const done = runStdio(
      createGatewayLeases(dir, policy, open),
      new StdioServerTransport(input, output),
    );
    const close = async () => {
      input.end();
      await done;
      output.end();
    };
    connections.push(close);
    let id = 0;
    async function request(method: string, params: object) {
      id++;
      input.write(JSON.stringify({ jsonrpc: '2.0', method, id, params }) + '\n');
      const line = await lines.next();
      assert.ok(!line.done);
      const reply = JSON.parse(line.value);
      assert.equal(reply.id, id);
      assert.ok(!reply.error, JSON.stringify(reply.error));

      return reply.result;
    }
    const { serverInfo } = await request('initialize', {
      protocolVersion: '2025-11-25',
      clientInfo: { name: 'test', version: '1' },
      capabilities: {},
    });
    assert.equal(serverInfo.name, 'screen-reader-lab');
    assert.equal(serverInfo.title, 'Screen Reader Lab');
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    return {
      close,
      request,
      async call(tool: string, args: object) {
        return (await request('tools/call', { name: 'voiceover_session_' + tool, arguments: args }))
          .structuredContent;
      },
    };
  }
  const first = await connect();
  const second = await connect(new URL(target));
  assert.equal((await second.call('open', { url: next })).outcome, 'blocked');
  for (const url of [
    'file:///tmp/index',
    'data:text/plain,hi',
    'javascript:void(0)',
    'https://user:secret@fixture.test',
    'https://',
    '/relative',
    'https://999.999.999.999/',
  ]) {
    assert.equal((await first.call('open', { url })).outcome, 'blocked', url);
  }
  assert.deepEqual(visited, []);
  assert.deepEqual(await readdir(dir), []);
  const opened = await first.call('open', { url: target });
  assert.equal(opened.outcome, 'opened');
  assert.equal(opened.url, target);
  const session = { sessionId: opened.sessionId };
  assert.equal((await second.call('status', session)).outcome, 'missing');
  assert.equal((await second.call('open', { url: target })).outcome, 'busy');
  assert.equal((await first.call('open', { url: next })).outcome, 'busy');
  const read = await first.call('command', {
    ...session,
    commandId: 'read',
    command: { kind: 'read' },
  });
  assert.equal(read.speech, 'Fixture');
  const move = await first.call('command', {
    ...session,
    commandId: 'move',
    command: { kind: 'move', direction: 'forward' },
  });
  assert.equal(move.cursorText, 'Reviews link');
  assert.equal(move.lastPhrase, null);
  assert.equal(move.speech, null);
  assert.equal(move.cursorProgress, 'changed');
  const before = await first.call('status', session);
  const widget = async (enabled?: boolean) => {
    const reply = await first.request('tools/call', {
      name: enabled === undefined ? 'voiceover_session_view' : 'voiceover_session_preview',
      arguments: enabled === undefined ? session : { ...session, enabled },
    });
    assert.deepEqual(reply.content, []);
    assert.equal(reply.structuredContent, undefined);

    return reply._meta;
  };
  const initial = await widget();
  assert.equal(initial.watching, false);
  assert.equal(initial.frame, undefined);
  assert.deepEqual(initial.sample, {
    cursorText: 'Reviews link',
    source: 'move-announcement',
    lastPhrase: null,
  });
  assert.equal((await widget(true)).frame, '/9j/fixture');
  assert.equal((await widget()).frame, '/9j/fixture');
  assert.equal((await widget(false)).frame, undefined);
  assert.equal((await first.call('status', session)).idleExpiresAt, before.idleExpiresAt);
  assert.deepEqual(opened.capabilities, ['read', 'move', 'act', 'rotor']);
  for (const action of [
    'open',
    'next-list',
    'previous-list',
    'next-item',
    'previous-item',
    'select',
    'cancel',
  ]) {
    const result = await first.call('command', {
      ...session,
      commandId: action,
      command: { kind: 'rotor', action },
    });
    assert.equal(result.action, action);
    assert.equal(result.rotorOpen, action !== 'select' && action !== 'cancel');
    assert.equal(result.lastPhrase, 'Headings');
  }
  const type = { kind: 'act', action: 'type-test-text' };
  for (const command of [
    { kind: 'act', action: 'vo-activate', text: 'extra' },
    { kind: 'act', action: 'return' },
    { kind: 'rotor', action: 'return' },
    { kind: 'rotor', action: 'open', text: 'extra' },
    type,
    ...['', 'line\n', '\t', 'a'.repeat(1025), '\uE007'].map((text) => ({ ...type, text })),
  ]) {
    const rejected = await first.request('tools/call', {
      name: 'voiceover_session_command',
      arguments: { ...session, commandId: 'invalid', command },
    });
    assert.equal(rejected.isError, true);
  }
  const activate = await first.call('command', {
    ...session,
    commandId: 'activate',
    command: { kind: 'act', action: 'vo-activate' },
  });
  assert.equal(activate.dispatch, 'sent');
  assert.equal(activate.cursorText, 'Name');
  assert.equal(activate.lastPhrase, 'Name, edit text');
  const typed = await first.call('command', {
    ...session,
    commandId: 'type',
    command: { kind: 'act', action: 'type-test-text', text: 'Ada' },
  });
  assert.equal(typed.outcome, 'observed');
  assert.equal(typed.speech, 'Name updated');
  assert.equal(typed.source, 'action-sample');
  assert.equal(typed.text, undefined);
  assert.equal(typed.baseline, undefined);
  assert.equal(typed.after, undefined);
  assert.equal(typed.samples, undefined);
  const stale = await first.call('command', {
    ...session,
    commandId: 'again',
    command: { ...type, text: 'again' },
  });
  assert.equal(stale.speech, null);
  assert.equal(stale.lastPhrase, null);
  await first.call('close', session);
  const receipt = await first.call('status', session);
  assert.equal(receipt.cleanup.status, 'verified');
  assert.deepEqual(await widget(), { phase: 'closed', watching: false, cleanup: 'verified' });
  const reopened = await first.call('open', { url: next });
  assert.equal(reopened.outcome, 'opened');
  assert.equal(reopened.url, next);
  assert.notEqual(reopened.sessionId, opened.sessionId);
  assert.deepEqual(visited, [target, next]);
  await first.close();
  assert.equal(closes, 2);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await second.call('open', { url: target })).outcome, 'opened');
  await second.close();
  assert.equal(closes, 3);
});

test('the gateway distinguishes startup and retries of a pending SDK command', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voiceover-lease-'));
  const target = 'https://fixture.test/';
  const session = fixtureSession(target, async () => ({
    status: 'verified',
    browser: 'closed',
    voiceover: 'unchanged',
    reason: 'Closed',
  }));
  const leases = createGatewayLeases(dir, new URL(target), async () => session);
  t.after(async () => {
    await leases.shutdown();
    await rm(dir, { recursive: true, force: true });
  });
  const signal = new AbortController().signal;
  const opening = leases.open('owner', target, signal, 'session');
  const input = {
    sessionId: 'session',
    commandId: 'move',
    command: { kind: 'move', direction: 'forward' },
  } as const;
  const status = leases.status('owner', 'session');
  assert.ok('phase' in status && status.phase === 'opening');
  assert.equal((await leases.command('owner', input, signal)).outcome, 'busy');
  await opening;
  session.status = () => ({ phase: 'busy', expiresAt: Date.now() + 60_000 });
  session.receipt = (id) => (id === 'move' ? { outcome: 'pending' } : undefined);
  session.run = async () => ({ outcome: 'pending', dispatch: 'unknown' }) as const;
  const retry = await leases.command('owner', input, signal);
  assert.equal(retry.outcome, 'pending');
  assert.equal(retry.dispatch, 'unknown');
  const other = await leases.command('owner', { ...input, commandId: 'other' }, signal);
  assert.equal(other.outcome, 'busy');
});

test('stopping the guest preview drops a pending frame and missing permission stops capture', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voiceover-preview-'));
  const target = 'https://fixture.test/';
  const session = fixtureSession(target, async () => ({
    status: 'verified',
    browser: 'closed',
    voiceover: 'unchanged',
    reason: 'Closed',
  }));
  const leases = createGatewayLeases(dir, new URL(target), async () => session);
  t.after(async () => {
    await leases.shutdown();
    await rm(dir, { recursive: true, force: true });
  });
  const signal = new AbortController().signal;
  await leases.open('owner', target, signal, 'session');
  const view = (enabled?: boolean) => leases.view('owner', 'session', signal, enabled);
  let captured = 0;
  session.preview = async (stop) => {
    captured++;
    await new Promise<void>((resolve) => {
      stop.addEventListener('abort', () => resolve(), { once: true });
    });

    return '/9j/pending';
  };
  const pending = view(true);
  assert.equal((await view()).watching, true);
  assert.equal(captured, 1);
  assert.equal((await view(false)).watching, false);
  assert.equal('frame' in (await pending), false);
  session.preview = async () => null;
  const denied = await view(true);
  assert.equal(denied.watching, false);
  assert.ok('error' in denied && denied.error?.includes('Screen Recording'));
  assert.equal('frame' in (await view()), false);
});
