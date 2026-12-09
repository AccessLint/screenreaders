import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openVoiceOver, withVoiceOver } from '../../voiceover/src';
import { startCompanion } from '../src/companion-server';
import * as desktopHelpers from '../src/desktop-helpers';
import * as desktopLock from '../src/desktop-lock';
import * as desktopRunner from '../src/desktop-runner';
import type { RunnerOperation, RunnerTarget, XCTestReply } from '../src/runner-protocol';
import * as safari from '../src/safari-target';

afterEach(() => mock.restore());

async function withCompanion(
  target: RunnerTarget,
  reply: (operation: RunnerOperation) => Pick<XCTestReply, 'speech' | 'target'>,
  use: (lock: string) => Promise<void>,
) {
  const directory = mkdtempSync(join(tmpdir(), 'accesslint-session-test-'));
  const lock = join(directory, 'desktop.lock');
  spyOn(desktopLock, 'getVoiceOverLockStatus').mockReturnValue({ state: 'free' });
  spyOn(desktopLock, 'acquireDesktopLock').mockImplementation(() => {
    mkdirSync(lock);

    return { directory: lock, release() {} };
  });
  spyOn(desktopRunner, 'prepareXCTest').mockReturnValue(async (run, options) => {
    expect(options.target).toEqual(target);
    run.connect((message) => {
      if (message.kind === 'ack' && message.event === 'target-matched') {
        run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: false });
        run.receive({ kind: 'event', event: 'ready' });
      } else if (message.kind === 'command') {
        run.receive({
          kind: 'reply',
          reply: { sequence: message.sequence, dispatch: 'sent', ...reply(message.operation) },
        });
      }
    });
    run.receive({ kind: 'event', event: 'target-matched' });

    if (options.signal && !options.signal.aborted) {
      await once(options.signal, 'abort');
    }
    run.receive({ kind: 'event', event: 'restored' });
  });

  const previousAccess = process.env.ACCESSLINT_VOICEOVER_COMPANION;
  let host: Awaited<ReturnType<typeof startCompanion>> | undefined;
  try {
    host = await startCompanion(() => {});
    process.env.ACCESSLINT_VOICEOVER_COMPANION = host.authorize();
    await use(lock);
  } finally {
    try {
      await host?.shutdown();
    } finally {
      if (previousAccess === undefined) {
        delete process.env.ACCESSLINT_VOICEOVER_COMPANION;
      } else {
        process.env.ACCESSLINT_VOICEOVER_COMPANION = previousAccess;
      }
      rmSync(directory, { recursive: true, force: true });
    }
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
    async close() {
      journal.recordSafariClosed();
    },
  }));
  const operations: RunnerOperation[] = [];
  await withCompanion(
    { kind: 'safari', titleMarker },
    (operation) => {
      operations.push(operation);

      return { speech: operation === 'read' ? 'First heading' : 'Second heading' };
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
  const keys: string[][] = [];
  spyOn(desktopHelpers, 'runDesktopInput').mockImplementation(async (args) => {
    switch (args[0]) {
      case 'target':
        return String(window.processId);
      case 'tab':
        keys.push(args);

        return '';
      default:
        throw new Error(`Unexpected desktop input operation: ${args[0]}`);
    }
  });
  spyOn(desktopHelpers, 'readVoiceOverSample').mockImplementation(async () => {
    const label = keys.length === 0 ? 'Test Document' : 'Next control';

    return JSON.stringify({ phrase: label, voiceOverCursor: label, keyboardCursor: label });
  });

  await withCompanion(
    { kind: 'application', applicationId },
    (operation) => {
      expect(operation).toBe('scope');

      return { target: window };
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
        expect(keys).toEqual([['tab', applicationId, window.windowTitle, '42']]);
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
