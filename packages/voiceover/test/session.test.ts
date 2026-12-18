import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appleEventsCommandSchema, openVoiceOver, withVoiceOver } from '../src';
import * as apple from '../src/apple-events-runner';
import * as desktopHelpers from '../src/desktop-helpers';
import * as desktopLock from '../src/desktop-lock';
import * as safari from '../src/safari-target';

const applicationId = 'com.apple.TextEdit';
const url = 'https://example.com/';
const marker = 'Test document';
const createRunner = apple.createAppleEventsRunner;
const directories: string[] = [];

afterEach(() => {
  mock.restore();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

// Keep the real session, observer runner, input journal and queue. Stub only OS interactions.
function desktop(bundleId = applicationId) {
  const directory = mkdtempSync(join(tmpdir(), 'accesslint-session-test-'));
  directories.push(directory);
  const lock = join(directory, 'desktop.lock');
  spyOn(desktopLock, 'acquireDesktopLock').mockImplementation(() => {
    mkdirSync(lock);

    return { directory: lock, release() {} };
  });
  const preflight = spyOn(apple, 'checkAppleEvents').mockResolvedValue('observer');
  const create = spyOn(safari, 'createSafariTarget').mockImplementation((_url, journal) => ({
    async identify() {
      journal.recordSafariStarting();

      return marker;
    },
    async verify() {},
    async prepareText() {
      throw new Error('Unexpected text input');
    },
    async close() {
      journal.recordSafariClosed();
    },
  }));
  const state = {
    window: { bundleId, processId: 42, windowTitle: marker },
    cursor: 'Start heading level 1',
    phrase: 'heading level 1 Start',
    moves: [] as string[][],
    activations: 0,
    onSample: async (_signal?: AbortSignal) => {},
    onMove: () => {},
  };
  const calls: string[][] = [];
  spyOn(apple, 'createAppleEventsRunner').mockImplementation((observer, journal, lostFocus) =>
    createRunner(observer, journal, lostFocus, async (_, args, signal) => {
      calls.push(args);
      switch (args[0]) {
        case 'window':
          return JSON.stringify(state.window);
        case 'sample':
          await state.onSample(signal);

          return JSON.stringify({
            phrase: state.phrase,
            voiceOverCursor: state.cursor,
            keyboardCursor: state.cursor,
          });
        case 'move':
          state.moves.push(args);
          state.cursor = 'Reviews link';
          state.phrase = 'link Reviews';
          state.onMove();

          return '';
        case 'activate':
          state.activations++;
          state.phrase = 'Expanded';

          return '';
        default:
          throw new Error('Unexpected observer command');
      }
    }),
  );

  return { calls, create, directory, lock, preflight, state };
}

test.skipIf(process.platform !== 'darwin')(
  'explicit recovery archives only abandoned, verified desktop locks without a lease',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'accesslint-lock-test-'));
    directories.push(home);
    spyOn(os, 'homedir').mockReturnValue(home);
    const cache = join(home, 'Library/Caches/com.accesslint.voiceover');
    const lock = join(cache, 'desktop.lock');
    mkdirSync(lock, { recursive: true });
    const desktop = desktopLock.createVoiceOverReservation(join(home, 'desktop'));
    const state = { version: 2, runId: 'run-Test', browser: 'closed' };
    function record(ownerPid: number, inputPending: boolean) {
      writeFileSync(join(lock, 'state.json'), JSON.stringify({ ...state, ownerPid, inputPending }));
    }
    record(process.pid, false);
    expect(desktop.idle({ recoverLock: true })).toBe(false);
    record(2_000_000_000, true);
    expect(desktop.idle({ recoverLock: true })).toBe(false);
    record(2_000_000_000, false);
    expect(desktop.idle()).toBe(false);
    expect(desktop.idle({ recoverLock: true })).toBe(true);
    expect(existsSync(join(cache, 'recovered-desktop-lock-run-Test/state.json'))).toBe(true);
  },
);

test.skipIf(process.platform !== 'darwin')(
  'reboot recovery checks both owners and never clears unverified input or an active desktop',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'accesslint-reboot-'));
    directories.push(home);
    spyOn(os, 'homedir').mockReturnValue(home);
    const cache = join(home, 'Library/Caches/com.accesslint.voiceover');
    const lock = join(cache, 'desktop.lock');
    mkdirSync(lock, { recursive: true });
    const desktop = desktopLock.createVoiceOverReservation(join(home, 'desktop'));
    const lease = join(home, 'desktop/desktop.lease');
    const current = execFileSync('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'], {
      encoding: 'utf8',
    }).trim();
    const prior = randomUUID();
    const owner = { ownerPid: process.pid, bootId: prior };
    const state = {
      ...owner,
      version: 2,
      runId: 'run-Reboot',
      browser: 'closed',
      inputPending: false,
    };
    const file = join(lock, 'state.json');
    writeFileSync(lease, JSON.stringify({ ...owner, id: randomUUID() }));
    writeFileSync(file, JSON.stringify({ ...state, bootId: current.toLowerCase() }));
    expect(desktop.recoverAfterReboot()).toBe('test_active');
    writeFileSync(file, JSON.stringify({ ...state, inputPending: true }));
    expect(desktop.recoverAfterReboot()).toBe('cleanup_required');
    expect(existsSync(lease)).toBe(true);
    expect(existsSync(file)).toBe(true);
    writeFileSync(file, JSON.stringify(state));
    writeFileSync(lease, JSON.stringify({ ownerPid: process.pid, id: randomUUID() }));
    expect(desktop.recoverAfterReboot()).toBe('cleanup_required');
    writeFileSync(lease, JSON.stringify({ ...owner, bootId: current, id: randomUUID() }));
    expect(desktop.recoverAfterReboot()).toBe('busy');
    writeFileSync(lease, JSON.stringify({ ...owner, id: randomUUID() }));
    expect(desktop.recoverAfterReboot()).toBe('idle');
    expect(existsSync(lease)).toBe(false);
    expect(existsSync(join(cache, 'recovered-desktop-lock-run-Reboot/state.json'))).toBe(true);
    expect(desktop.recoverAfterReboot()).toBe('idle');
  },
);

test('Safari uses the observer by default and keeps cursor text separate from speech', async () => {
  const { create, state, lock } = desktop('com.apple.Safari');
  const session = await withVoiceOver(url, async (session) => {
    expect(session.status().phase).toBe('ready');
    expect(session.capabilities).toContain('rotor');
    expect(await session.currentSpeech()).toBe('Start heading level 1');
    const request = { id: 'move', command: { kind: 'move', direction: 'forward' } } as const;
    const result = await session.run(request);
    expect(result).toMatchObject({
      outcome: 'completed',
      source: 'move-announcement',
      speech: 'link Reviews',
      cursorText: 'Reviews link',
      lastPhrase: 'link Reviews',
      cursorProgress: 'changed',
    });
    expect(await session.run(request)).toEqual(result);
    expect(state.moves).toEqual([['move', 'forward', '42', marker]]);

    return session;
  });

  expect(create).toHaveBeenCalledWith(url, expect.any(Object), 'exact-url');
  expect(session.status().cleanup).toMatchObject({
    status: 'verified',
    browser: 'closed',
    voiceover: 'unchanged',
  });
  expect(existsSync(lock)).toBe(false);
});

test('Safari keeps local sampling options separate from the MCP action allowlist', async () => {
  const { create, state } = desktop('com.apple.Safari');
  await withVoiceOver(
    url,
    async (session) => {
      const command = { kind: 'act', action: 'vo-activate', observationMs: 250 } as const;
      expect(appleEventsCommandSchema.safeParse(command).success).toBe(false);
      expect(await session.run({ id: 'activate', command })).toMatchObject({
        outcome: 'observed',
        actionStatus: 'sent',
        source: 'action-sample',
        speech: 'Expanded',
        cursorText: state.cursor,
        lastPhrase: 'Expanded',
        samples: expect.arrayContaining([expect.objectContaining({ phrase: 'Expanded' })]),
      });
      expect(await session.run({ id: 'again', command })).toMatchObject({
        outcome: 'observed',
        speech: null,
        lastPhrase: null,
      });
      expect(
        await session.run({ id: 'tab', command: { kind: 'act', action: 'tab' } }),
      ).toMatchObject({
        outcome: 'blocked',
        dispatch: 'not-sent',
      });
      expect(state.activations).toBe(2);
    },
    { backend: 'apple-events', navigation: 'same-site' },
  );
  expect(create).toHaveBeenCalledWith(url, expect.any(Object), 'same-site');
});

test('foreground navigation and observations stay bound to the requested app and window', async () => {
  const { calls, create, state } = desktop();
  const sendKey = spyOn(desktopHelpers, 'sendKey').mockImplementation(async () => {
    state.cursor = state.phrase = 'Next control';
  });
  const session = await openVoiceOver({ applicationId });
  try {
    expect(await session.window()).toEqual(state.window);
    expect(await session.move('forward')).toBe('link Reviews');
    expect(state.moves).toEqual([['move', 'forward', '42', marker, applicationId]]);
    expect(await session.run({ id: 'observe', command: { kind: 'observe' } })).toMatchObject({
      outcome: 'observed',
      observation: { phrase: 'link Reviews', voiceOverCursor: 'Reviews link' },
    });
    expect(
      await session.run({
        id: 'tab',
        command: { kind: 'act', action: 'tab', expectedPhrase: 'Next control' },
      }),
    ).toMatchObject({
      outcome: 'observed',
      actionStatus: 'sent',
      baseline: { phrase: 'link Reviews' },
      after: { phrase: 'Next control', keyboardCursor: 'Next control' },
    });
    expect(sendKey).toHaveBeenCalledTimes(1);
    expect(sendKey).toHaveBeenCalledWith(state.window, { action: 'tab' }, expect.any(Object));
    expect(calls).toContainEqual(['window', applicationId]);
    expect(calls).toContainEqual(['sample', '42', marker, applicationId]);
    expect(create).not.toHaveBeenCalled();
    expect(
      await session.run({ id: 'rotor', command: { kind: 'rotor', action: 'open' } }),
    ).toMatchObject({
      outcome: 'blocked',
      dispatch: 'not-sent',
    });
  } finally {
    expect(await session.close()).toMatchObject({
      status: 'verified',
      browser: 'not-launched',
      voiceover: 'unchanged',
    });
  }
});

test('a different foreground application is rejected before observation', async () => {
  const { calls, lock } = desktop('com.apple.Safari');
  await expect(openVoiceOver(applicationId)).rejects.toThrow('no longer in front');
  expect(calls).toEqual([['window', applicationId]]);
  expect(existsSync(lock)).toBe(false);
});

test('the SDK queues commands in order and skips commands cancelled while waiting', async () => {
  const { state } = desktop();
  const input = new EventEmitter();
  const started = once(input, 'started');
  const released = once(input, 'release');
  spyOn(desktopHelpers, 'sendKey').mockImplementation(async () => {
    input.emit('started');
    await released;
    state.cursor = state.phrase = 'Next control';
  });
  const session = await openVoiceOver(applicationId);
  try {
    const tab = session.run({
      id: 'tab',
      command: { kind: 'act', action: 'tab', expectedPhrase: 'Next control' },
    });
    await started;
    const request = { id: 'read', command: { kind: 'read' } } as const;
    const read = session.run(request);
    const cancel = new AbortController();
    const cancelled = session.run(
      { id: 'back', command: { kind: 'move', direction: 'backward' } },
      { signal: cancel.signal },
    );
    const results = Promise.all([tab, read, session.move('forward')]);
    expect(await session.run(request)).toEqual({ outcome: 'pending', dispatch: 'unknown' });
    cancel.abort(new Error('Cancelled before dispatch.'));
    expect(await cancelled).toEqual({
      outcome: 'interrupted',
      dispatch: 'not-sent',
      reason: 'Cancelled before dispatch.',
    });
    expect(state.moves).toHaveLength(0);
    input.emit('release');
    expect(await results).toMatchObject([
      { outcome: 'observed' },
      { outcome: 'completed', source: 'cursor-text', speech: 'Next control' },
      'link Reviews',
    ]);
    expect(await session.run(request)).toMatchObject({ speech: 'Next control' });
    expect(state.moves).toHaveLength(1);
  } finally {
    input.emit('release');
    await session.close();
  }
});

test('closing interrupts queued commands before dispatch', async () => {
  const { state } = desktop();
  const input = new EventEmitter();
  const started = once(input, 'started');
  state.onSample = async (signal) => {
    input.emit('started');
    if (signal) {
      await once(signal, 'abort');
      signal.throwIfAborted();
    }
  };
  const session = await openVoiceOver(applicationId);
  const read = session.run({ id: 'read', command: { kind: 'read' } });
  await started;
  const request = { id: 'move', command: { kind: 'move', direction: 'forward' } } as const;
  const move = session.run(request);
  expect(await session.run(request)).toEqual({ outcome: 'pending', dispatch: 'unknown' });
  const cleanup = session.close();
  expect(await move).toMatchObject({ outcome: 'interrupted', dispatch: 'not-sent' });
  expect(await read).toMatchObject({ outcome: 'interrupted', dispatch: 'not-sent' });
  expect(await cleanup).toMatchObject({ status: 'verified', voiceover: 'unchanged' });
  expect(state.moves).toHaveLength(0);
});

test('cancelling Safari confirmation closes the browser before releasing the desktop', async () => {
  const { create, lock } = desktop('com.apple.Safari');
  const cancel = new AbortController();
  create.mockImplementation((_url, journal) => ({
    async identify() {
      journal.recordSafariStarting();

      return marker;
    },
    async verify(signal) {
      expect(existsSync(lock)).toBe(true);
      cancel.abort(new Error('Cancelled Safari startup.'));
      signal?.throwIfAborted();
    },
    async prepareText() {
      throw new Error('Unexpected text input');
    },
    async close() {
      journal.recordSafariClosed();
    },
  }));
  await expect(openVoiceOver(url, { signal: cancel.signal })).rejects.toMatchObject({
    message: expect.stringContaining('Cancelled Safari startup.'),
    cleanup: { status: 'verified', browser: 'closed', voiceover: 'unchanged' },
  });
  expect(existsSync(lock)).toBe(false);
});

test('focus loss after a move preserves dispatch and withholds speech', async () => {
  const { state, lock } = desktop();
  state.onMove = () => {
    state.window.processId++;
  };
  const session = await openVoiceOver(applicationId);
  try {
    expect(
      await session.run({ id: 'move', command: { kind: 'move', direction: 'forward' } }),
    ).toEqual({
      outcome: 'interrupted',
      dispatch: 'sent',
      reason: 'The target application window lost focus.',
    });
  } finally {
    expect(await session.close()).toMatchObject({ status: 'verified', voiceover: 'unchanged' });
  }
  expect(existsSync(lock)).toBe(false);
});

test('unknown keyboard delivery retains the desktop lock', async () => {
  const { lock } = desktop();
  spyOn(desktopHelpers, 'sendKey').mockRejectedValue(new Error('Delivery timed out.'));
  const session = await openVoiceOver(applicationId);
  expect(await session.run({ id: 'tab', command: { kind: 'act', action: 'tab' } })).toMatchObject({
    outcome: 'interrupted',
    dispatch: 'unknown',
  });
  expect(await session.close()).toMatchObject({ status: 'unverified', voiceover: 'unverified' });
  expect(existsSync(lock)).toBe(true);
});

test('locks from earlier SDK versions are never silently reclaimed', () => {
  const { directory, lock } = desktop();
  mkdirSync(lock);
  writeFileSync(
    join(lock, 'state.json'),
    JSON.stringify({
      version: 1,
      runId: 'run-old',
      ownerPid: 42,
      browser: 'untouched',
      voiceover: { state: 'untouched' },
    }),
  );
  expect(desktopLock.inspectDesktopLock(directory).state).toBe('cleanup-unverified');
});

test('invalid targets and pre-cancelled sessions stop before desktop setup', async () => {
  const { preflight } = desktop();
  await expect(openVoiceOver('file:///tmp/test')).rejects.toThrow('HTTP or HTTPS');
  await expect(
    openVoiceOver(url, { signal: AbortSignal.abort(new Error('cancelled')) }),
  ).rejects.toThrow('cancelled');
  expect(preflight).not.toHaveBeenCalled();
});

test('missing observer permissions fail before opening Safari or locking the desktop', async () => {
  const { preflight, create, lock } = desktop();
  preflight.mockRejectedValue(new Error('VoiceOver is off.'));
  await expect(openVoiceOver(url)).rejects.toMatchObject({
    message: 'VoiceOver is off.',
    cleanup: { status: 'verified', browser: 'not-launched', voiceover: 'unchanged' },
  });
  expect(create).not.toHaveBeenCalled();
  expect(existsSync(lock)).toBe(false);
});

test('a failed callback releases the desktop before surfacing the original error', async () => {
  const { lock } = desktop();
  const failure = new Error('test failed');
  await expect(
    withVoiceOver(applicationId, () => {
      expect(existsSync(lock)).toBe(true);
      throw failure;
    }),
  ).rejects.toBe(failure);
  expect(existsSync(lock)).toBe(false);
});

test('the SDK validates commands locally and keeps receipts after close', async () => {
  const { calls } = desktop();
  const request = { id: 'first', command: { kind: 'read' } } as const;
  const session = await openVoiceOver(applicationId);
  try {
    const extra = { kind: 'read', direction: 'forward' } as const;
    await expect(session.run({ id: 'invalid', command: extra })).rejects.toThrow(
      'Provide read or move',
    );
    expect(await session.run(request)).toMatchObject({ outcome: 'completed' });
  } finally {
    await session.close();
  }
  expect(session.receipt(request.id)).toEqual(await session.run(request));
  expect(
    await session.run({ id: 'first', command: { kind: 'move', direction: 'forward' } }),
  ).toMatchObject({
    outcome: 'blocked',
    dispatch: 'not-sent',
  });
  expect(calls.filter(([command]) => command === 'sample')).toHaveLength(1);
});
