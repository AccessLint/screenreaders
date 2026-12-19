import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VoiceOverStartupError } from '@accesslint/voiceover';
import { runSafariSmoke } from './safari-smoke.mts';

const heading = 'Parcel tracking heading level 1';
const button = 'Track parcel button';
const tracked = 'Parcel tracked button';
const cleanup = {
  status: 'verified', voiceover: 'unchanged', browser: 'closed', reason: 'Closed by the caller.',
};

function read(cursorText) {
  return {
    outcome: 'completed', dispatch: 'sent', source: 'cursor-text',
    cursorText, speech: cursorText, lastPhrase: null,
  };
}

function action(name, before, phrase, rotorOpen) {
  const baseline = { phrase: before, voiceOverCursor: button, keyboardCursor: button, timeMs: 1000 };
  const cursorText = name === 'vo-activate' ? tracked : button;
  const after = { phrase, voiceOverCursor: cursorText, keyboardCursor: cursorText, timeMs: 1200 };
  return {
    outcome: 'observed', dispatch: 'sent', actionStatus: 'sent', source: 'action-sample',
    action: name, rotorOpen, baseline, after, samples: [after],
    cursorText, speech: phrase, lastPhrase: phrase,
  };
}

function simulation() {
  const receipts = {
    heading: read(heading),
    move: {
      ...read(button), source: 'move-announcement', speech: null,
      cursorProgress: 'changed', cursorProgressSource: 'cursor-sample',
    },
    open: action('open', button, 'Headings', true),
    list: action('next-list', 'Headings', 'Form controls', true),
    cancel: action('cancel', 'Form controls', button, false),
    button: read(button),
    activate: action('vo-activate', button, tracked),
    later: read(tracked),
  };
  const calls = [];
  const ids = new Set();
  const session = {
    capabilities: ['read', 'move', 'rotor', 'act'],
    async window() {
      return { bundleId: 'com.apple.Safari', processId: 42, windowTitle: 'AccessLint VoiceOver test' };
    },
    async run({ id, command }) {
      assert.ok(id && !ids.has(id));
      ids.add(id);
      const receipt = Object.values(receipts)[ids.size - 1];
      calls.push(command.direction ?? command.action ?? command.kind);
      return receipt;
    },
    async close() {
      calls.push('close');
      return cleanup;
    },
  };
  const sdk = {
    async checkVoiceOverPermissions() { return 'verified'; },
    async verifyVoiceOverCursor() { calls.push('verify'); },
    async openVoiceOver(url) {
      calls.push('open-session');
      assert.equal(url.hostname, '127.0.0.1');
      assert.equal(url.protocol, 'http:');
      const html = await (await fetch(url)).text();
      for (const text of ['Parcel tracking', 'Track parcel', 'Parcel tracked']) {
        assert.ok(html.includes(text));
      }
      return session;
    },
  };
  const events = [];
  const run = () => runSafariSmoke(sdk, AbortSignal.timeout(5000), event => events.push(event));
  return { sdk, session, receipts, calls, events, run };
}

test('one simulated Safari session reads back the changed button with fresh command IDs', async () => {
  const { run, calls, events } = simulation();
  await run();
  assert.deepEqual(calls, [
    'verify', 'open-session', 'read', 'forward', 'open', 'next-list', 'cancel',
    'read', 'vo-activate', 'read', 'close',
  ]);
  assert.ok(events.some(event => event.phase === 'cleanup' && event.status === 'verified'));
  assert.ok(events.filter(event => event.outcome).every(event => event.ms >= 0));
});

test('only the heading under the cursor counts, even if the last phrase names it', async () => {
  const { run, calls, session } = simulation();
  session.run = async ({ command }) => {
    calls.push(command.kind);
    return command.kind === 'read'
      ? { ...read('Shipping desk web area'), lastPhrase: heading }
      : { ...read(null), source: 'move-announcement', cursorProgress: 'unknown' };
  };
  await assert.rejects(run, /Parcel tracking heading/);
  assert.equal(calls.filter(command => command === 'move').length, 12);
  assert.equal(calls.at(-1), 'close');
});

for (const [step, invalid, lastCommand] of [
  ['move', { cursorProgress: 'unknown' }, 'forward'],
  ['move', { dispatch: 'unknown' }, 'forward'],
  ['open', { rotorOpen: false }, 'open'],
  ['cancel', { rotorOpen: true }, 'cancel'],
  ['activate', { actionStatus: 'not-sent' }, 'vo-activate'],
  ['activate', { baseline: { voiceOverCursor: tracked } }, 'vo-activate'],
  ['activate', { after: { voiceOverCursor: button } }, 'vo-activate'],
  ['later', { cursorText: button, speech: button }, 'read'],
  ['later', { speech: button }, 'read'],
]) {
  test(`rejects invalid ${step} ${Object.keys(invalid)[0]} and still closes Safari`, async () => {
    const { run, calls, receipts, events } = simulation();
    Object.assign(receipts[step], invalid);
    await assert.rejects(run);
    assert.deepEqual(calls.slice(-2), [lastCommand, 'close']);
    assert.ok(events.some(event => event.outcome === 'failed'));
  });
}

test('an interrupted move with uncertain delivery closes Safari without retrying', async () => {
  const { run, receipts, calls } = simulation();
  receipts.move = { outcome: 'interrupted', dispatch: 'unknown', reason: 'Focus lost' };
  await assert.rejects(run, /Focus lost/);
  assert.deepEqual(calls, ['verify', 'open-session', 'read', 'forward', 'close']);
});

test('rotor visibility alone does not prove a fresh announcement', async () => {
  const { run, calls, receipts } = simulation();
  for (const receipt of [receipts.open, receipts.list]) {
    receipt.after.phrase = receipt.baseline.phrase;
    receipt.speech = receipt.lastPhrase = null;
  }
  await assert.rejects(run);
  assert.ok(calls.includes('next-list'));
  assert.ok(!calls.includes('vo-activate'));
  assert.equal(calls.at(-1), 'close');
});

for (const permission of ['automation', 'accessibility', 'voiceover-applescript']) {
  test(`missing ${permission} approval stops before startup`, async () => {
    const { sdk, run, calls } = simulation();
    sdk.checkVoiceOverPermissions = async options => {
      assert.equal(options.request, undefined);
      return permission;
    };
    await assert.rejects(run, new RegExp(permission));
    assert.deepEqual(calls, []);
  });
}

const unverified = { ...cleanup, status: 'unverified', browser: 'unverified' };

test('rejects unverified cleanup even after a successful readback', async () => {
  const { session, run } = simulation();
  session.close = async () => unverified;
  await assert.rejects(run, /cleanup|unverified/i);
});

test('surfaces unverified cleanup when Safari fails to start', async () => {
  const { sdk, run } = simulation();
  sdk.openVoiceOver = async () => {
    throw new VoiceOverStartupError(new Error('Safari did not start'), unverified);
  };
  await assert.rejects(run, error => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.errors[0].message, /Safari did not start/);
    assert.match(error.errors[1].message, /Unverified cleanup/);
    return true;
  });
});

test('retains both a command failure and a cleanup failure', async () => {
  const { run, session, receipts } = simulation();
  receipts.open = { outcome: 'blocked', dispatch: 'not-sent', reason: 'Outside web area' };
  session.close = async () => ({ ...cleanup, browser: 'not-launched' });
  await assert.rejects(run, error => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.errors[0].message, /Outside web area/);
    assert.match(error.errors[1].message, /Unverified cleanup/);
    return true;
  });
});
