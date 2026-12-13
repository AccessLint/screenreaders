import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openVoiceOver, withVoiceOver } from '../src';
import * as desktopHelpers from '../src/desktop-helpers';
import * as desktopLock from '../src/desktop-lock';
import * as desktopRunner from '../src/desktop-runner';
import type {
  RunnerMessage,
  RunnerOperation,
  RunnerRequest,
  RunnerTarget,
} from '../src/runner-protocol';
import * as safari from '../src/safari-target';

afterEach(() => mock.restore());

async function withTestRunner(
  target: RunnerTarget,
  respond: (command: Extract<RunnerRequest, { kind: 'command' }>) => RunnerMessage | undefined,
  use: (lock: string) => Promise<void>,
  { restore = true } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'accesslint-session-test-'));
  const lock = join(directory, 'desktop.lock');
  spyOn(desktopLock, 'acquireDesktopLock').mockImplementation(() => {
    mkdirSync(lock);

    return { directory: lock, release() {} };
  });
  spyOn(desktopRunner, 'prepareXCTest').mockReturnValue({
    observer: 'test-observer',
    async launch(run, options) {
      expect(options.target).toEqual(target);
      let owned = false;
      run.connect((message) => {
        if (message.kind === 'ack' && message.event === 'target-matched') {
          owned = true;
          run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: false });
          run.receive({ kind: 'event', event: 'ready' });
        } else if (message.kind === 'command') {
          const response = respond(message);
          if (response) {
            run.receive(response);
          }
        }
      });
      run.receive({ kind: 'event', event: 'target-matched' });

      if (options.signal && !options.signal.aborted) {
        await once(options.signal, 'abort');
      }

      if (owned && restore) {
        run.receive({ kind: 'event', event: 'restored' });
      }
    },
  });

  try {
    await use(lock);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('the SDK reads and moves in Safari, then restores VoiceOver and releases the desktop', async () => {
  const url = 'https://example.com/';
  const titleMarker = 'AccessLint Safari test page';
  const create = spyOn(safari, 'createSafariTarget').mockImplementation((_url, journal) => ({
    async identify() {
      journal.recordSafariStarting();

      return titleMarker;
    },
    async confirm() {},
    async verify() {},
    async prepareText() {
      throw new Error('Unexpected text input');
    },
    async close() {
      journal.recordSafariClosed();
    },
  }));
  const operations: RunnerOperation[] = [];
  await withTestRunner(
    { kind: 'safari', titleMarker },
    ({ operation, sequence }) => {
      operations.push(operation);

      return {
        kind: 'reply',
        reply: {
          sequence,
          dispatch: 'sent',
          speech: operation === 'read' ? 'First heading' : 'Second heading',
        },
      };
    },
    async (lock) => {
      const session = await withVoiceOver(url, async (session) => {
        expect(session.status().phase).toBe('ready');
        expect(await session.currentSpeech()).toBe('First heading');
        expect(await session.move('forward')).toBe('Second heading');

        return session;
      });

      expect(create).toHaveBeenCalledWith(url, expect.any(Object));
      expect(operations).toEqual(['read', 'forward']);
      expect(session.status().cleanup).toMatchObject({
        status: 'verified',
        browser: 'closed',
        voiceover: 'restored',
      });
      expect(existsSync(lock)).toBe(false);
    },
  );
});

test('the SDK dispatches one guarded key to a foreground app and captures the result', async () => {
  const applicationId = 'com.apple.TextEdit';
  const window = { bundleId: applicationId, processId: 42, windowTitle: 'Test Document' };
  spyOn(desktopHelpers, 'checkTarget').mockImplementation(async (target) => {
    expect(target).toEqual(window);
  });
  const sendKey = spyOn(desktopHelpers, 'sendKey').mockResolvedValue(undefined);
  spyOn(desktopHelpers, 'sample').mockImplementation(async () => {
    const label = sendKey.mock.calls.length === 0 ? 'Test Document' : 'Next control';

    return { timeMs: Date.now(), phrase: label, voiceOverCursor: label, keyboardCursor: label };
  });

  await withTestRunner(
    { kind: 'application', applicationId },
    ({ operation, sequence }) => {
      expect(operation).toBe('scope');

      return { kind: 'reply', reply: { sequence, dispatch: 'sent', target: window } };
    },
    async () => {
      const session = await openVoiceOver({ applicationId });
      try {
        expect(await session.window()).toEqual(window);
        expect(
          await session.run({
            id: 'tab',
            command: { kind: 'act', action: 'tab', expectedPhrase: 'Next control' },
          }),
        ).toMatchObject({
          outcome: 'observed',
          actionStatus: 'sent',
          baseline: { phrase: 'Test Document' },
          after: { phrase: 'Next control', keyboardCursor: 'Next control' },
        });
        expect(sendKey).toHaveBeenCalledTimes(1);
        expect(sendKey).toHaveBeenCalledWith(window, { action: 'tab' }, expect.any(Object));
      } finally {
        expect(await session.close()).toMatchObject({
          status: 'verified',
          browser: 'not-launched',
          voiceover: 'restored',
        });
      }
    },
  );
});

test('the SDK queues commands in order and skips commands cancelled while waiting', async () => {
  const applicationId = 'com.apple.TextEdit';
  const window = { bundleId: applicationId, processId: 42, windowTitle: 'Test Document' };
  const input = new EventEmitter();
  const keyStarted = once(input, 'started');
  const keyReleased = once(input, 'release');
  spyOn(desktopHelpers, 'checkTarget').mockResolvedValue(undefined);
  const sendKey = spyOn(desktopHelpers, 'sendKey').mockImplementation(async () => {
    input.emit('started');
    await keyReleased;
  });
  spyOn(desktopHelpers, 'sample').mockImplementation(async () => {
    const label = sendKey.mock.calls.length === 0 ? 'Test Document' : 'Next control';

    return { timeMs: Date.now(), phrase: label, voiceOverCursor: label, keyboardCursor: label };
  });

  const operations: RunnerOperation[] = [];
  await withTestRunner(
    { kind: 'application', applicationId },
    ({ operation, sequence }) => {
      operations.push(operation);

      return {
        kind: 'reply',
        reply: {
          sequence,
          dispatch: 'sent',
          ...(operation === 'scope' ? { target: window } : { speech: operation }),
        },
      };
    },
    async () => {
      const session = await openVoiceOver({ applicationId });
      try {
        const tab = session.run({
          id: 'tab',
          command: { kind: 'act', action: 'tab', expectedPhrase: 'Next control' },
        });
        await keyStarted;

        const readRequest = { id: 'read', command: { kind: 'read' } } as const;
        const read = session.run(readRequest);
        const cancel = new AbortController();
        const cancelled = session.run(
          { id: 'back', command: { kind: 'move', direction: 'backward' } },
          { signal: cancel.signal },
        );
        const results = Promise.allSettled([tab, read, session.move('forward')]);

        expect(await session.run(readRequest)).toEqual({ outcome: 'pending', dispatch: 'unknown' });
        cancel.abort(new Error('Cancelled before dispatch.'));
        expect(await cancelled).toEqual({
          outcome: 'interrupted',
          dispatch: 'not-sent',
          reason: 'Cancelled before dispatch.',
        });
        expect(operations).toEqual(['scope']);

        input.emit('release');
        expect(await results).toMatchObject([
          { status: 'fulfilled', value: { outcome: 'observed' } },
          { status: 'fulfilled', value: { outcome: 'completed', speech: 'read' } },
          { status: 'fulfilled', value: 'forward' },
        ]);
        expect(await session.run(readRequest)).toMatchObject({
          outcome: 'completed',
          speech: 'read',
        });
        expect(operations).toEqual(['scope', 'scope', 'read', 'forward']);
      } finally {
        input.emit('release');
        await session.close();
      }
    },
  );
});

test('closing the session interrupts queued commands before dispatch', async () => {
  const applicationId = 'com.apple.TextEdit';
  const runner = new EventEmitter();
  const started = once(runner, 'command');
  const operations: RunnerOperation[] = [];

  await withTestRunner(
    { kind: 'application', applicationId },
    ({ operation }) => {
      operations.push(operation);
      runner.emit('command');

      return undefined;
    },
    async () => {
      const session = await openVoiceOver({ applicationId });
      try {
        const read = session.run({ id: 'read', command: { kind: 'read' } });
        await started;
        const moveRequest = {
          id: 'move',
          command: { kind: 'move', direction: 'forward' },
        } as const;
        const move = session.run(moveRequest);
        expect(await session.run(moveRequest)).toEqual({ outcome: 'pending', dispatch: 'unknown' });

        const cleanup = session.close();
        expect(await move).toMatchObject({ outcome: 'interrupted', dispatch: 'not-sent' });
        expect(await read).toMatchObject({ outcome: 'interrupted', dispatch: 'unknown' });
        expect(await cleanup).toMatchObject({ status: 'verified', voiceover: 'restored' });
        expect(operations).toEqual(['read']);
      } finally {
        await session.close();
      }
    },
  );
});

test('cancelling Safari confirmation closes the browser before releasing the desktop', async () => {
  const titleMarker = 'AccessLint Safari test page';
  const confirming = new EventEmitter();
  const cancel = new AbortController();
  spyOn(safari, 'createSafariTarget').mockImplementation((_url, journal) => ({
    async identify() {
      journal.recordSafariStarting();

      return titleMarker;
    },
    async confirm(signal) {
      confirming.emit('started');
      await once(signal, 'abort');
      signal.throwIfAborted();
    },
    async verify() {},
    async prepareText() {
      throw new Error('Unexpected text input');
    },
    async close() {
      journal.recordSafariClosed();
    },
  }));

  await withTestRunner(
    { kind: 'safari', titleMarker },
    () => {
      throw new Error('XCTest received a command during startup.');
    },
    async (lock) => {
      const started = once(confirming, 'started');
      const opening = openVoiceOver('https://example.com/', { signal: cancel.signal });
      await started;
      expect(existsSync(lock)).toBe(true);
      cancel.abort(new Error('Cancelled Safari startup.'));
      await expect(opening).rejects.toMatchObject({
        message: expect.stringContaining('Cancelled Safari startup.'),
        cleanup: { status: 'verified', browser: 'closed', voiceover: 'unchanged' },
      });
      expect(existsSync(lock)).toBe(false);
    },
  );
});

test('focus loss interrupts a command with the dispatch reported by XCTest', async () => {
  const applicationId = 'com.apple.TextEdit';

  await withTestRunner(
    { kind: 'application', applicationId },
    ({ sequence }) => ({
      kind: 'event',
      event: 'focus-lost',
      command: { sequence, dispatch: 'sent' },
    }),
    async (lock) => {
      const session = await openVoiceOver({ applicationId });
      try {
        expect(await session.run({ id: 'read', command: { kind: 'read' } })).toMatchObject({
          outcome: 'interrupted',
          dispatch: 'sent',
          reason: 'The target application window lost focus.',
        });
      } finally {
        expect(await session.close()).toMatchObject({ status: 'verified', voiceover: 'restored' });
      }
      expect(existsSync(lock)).toBe(false);
    },
  );
});

test('closing without a VoiceOver restoration receipt retains the desktop lock', async () => {
  const applicationId = 'com.apple.TextEdit';

  await withTestRunner(
    { kind: 'application', applicationId },
    () => {
      throw new Error('XCTest received a command before closing.');
    },
    async (lock) => {
      const session = await openVoiceOver({ applicationId });
      expect(await session.close()).toMatchObject({
        status: 'unverified',
        voiceover: 'unverified',
      });
      expect(existsSync(lock)).toBe(true);
    },
    { restore: false },
  );
});

test('invalid targets and pre-cancelled sessions stop before desktop setup', async () => {
  const prepare = spyOn(desktopRunner, 'prepareXCTest');
  await expect(openVoiceOver('file:///tmp/test')).rejects.toThrow('HTTP or HTTPS');
  await expect(
    openVoiceOver('https://example.com/', { signal: AbortSignal.abort(new Error('cancelled')) }),
  ).rejects.toThrow('cancelled');
  expect(prepare).not.toHaveBeenCalled();
});

test('a failed callback releases the desktop before surfacing the original error', async () => {
  const applicationId = 'com.apple.TextEdit';
  const failure = new Error('test failed');
  await withTestRunner(
    { kind: 'application', applicationId },
    () => {
      throw new Error('Unexpected command');
    },
    async (lock) => {
      await expect(
        withVoiceOver(applicationId, () => {
          expect(existsSync(lock)).toBe(true);
          throw failure;
        }),
      ).rejects.toBe(failure);
      expect(existsSync(lock)).toBe(false);
    },
  );
});

test('the SDK validates commands locally and keeps receipts after close', async () => {
  const applicationId = 'com.apple.TextEdit';
  const operations: RunnerOperation[] = [];
  await withTestRunner(
    { kind: 'application', applicationId },
    ({ operation, sequence }) => {
      operations.push(operation);

      return { kind: 'reply', reply: { sequence, dispatch: 'sent', speech: 'Text' } };
    },
    async () => {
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
      ).toMatchObject({ outcome: 'blocked', dispatch: 'not-sent' });
      expect(operations).toEqual(['read']);
    },
  );
});
