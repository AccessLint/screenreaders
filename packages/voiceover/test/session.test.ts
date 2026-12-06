import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  captureVoiceOver,
  openVoiceOver,
  VoiceOverCommandError,
  type VoiceOverCursorProgress,
  type VoiceOverSession,
  withVoiceOver,
} from '../src';
import * as desktopLock from '../src/desktop-lock';
import * as desktopRunner from '../src/desktop-runner';
import type { RunnerOperation, XCTestReply } from '../src/runner-protocol';
import * as safari from '../src/safari-target';

const url = 'https://example.com/';
const firstRead = { id: 'read', command: { kind: 'read' } } as const;
const nextMove = { id: 'move', command: { kind: 'move', direction: 'forward' } } as const;

afterEach(() => mock.restore());

function desktopFixture(launch: desktopRunner.XCTestRunner) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'accesslint-session-test-'));
  const lock = path.join(directory, 'desktop.lock');
  fs.mkdirSync(lock);
  spyOn(desktopLock, 'acquireDesktopLock').mockReturnValue({ directory: lock, release() {} });
  spyOn(desktopRunner, 'prepareXCTest').mockReturnValue(launch);

  return { directory, lock };
}

function stubSafariTarget() {
  const marker = 'AccessLint Safari test page';
  const identify = mock(async (_signal: AbortSignal) => marker);
  const confirm = mock(async (_signal: AbortSignal) => {});
  const verify = mock(async (_signal?: AbortSignal) => {});
  const create = spyOn(safari, 'createSafariTarget').mockImplementation((_url, journal) => ({
    async identify(signal) {
      journal.recordSafariStarting();

      return identify(signal);
    },
    confirm,
    verify,
    async close() {
      journal.recordSafariClosed();
    },
  }));

  return { create, marker, identify, confirm, verify };
}

test.each(['file:///index.html', new URL('file:///index.html')])(
  'withVoiceOver validates URL target %p before desktop startup',
  async (target) => {
    await expect(withVoiceOver(target, () => {})).rejects.toThrow(
      'Provide an absolute HTTP or HTTPS URL without embedded credentials.',
    );
  },
);

test('withVoiceOver rejects cancellation before opening Safari', async () => {
  const target = stubSafariTarget();
  const reason = new Error('Cancelled before opening Safari.');
  const signal = AbortSignal.abort(reason);

  await expect(withVoiceOver(url, () => {}, { signal })).rejects.toBe(reason);
  expect(target.create).not.toHaveBeenCalled();
});

test('confirms the Safari target, reuses its command cursor, and cleans up when the window changes', async () => {
  const target = stubSafariTarget();
  const observed: string[] = [];
  const speech: Partial<Record<RunnerOperation, string>> = {
    read: 'First heading',
    forward: 'Second heading',
  };
  let session: VoiceOverSession | undefined;
  const { directory, lock } = desktopFixture(async (run, { signal, titleMarker }) => {
    expect(titleMarker).toBe(target.marker);
    expect(target.confirm).not.toHaveBeenCalled();

    run.connect((message) => {
      if (message.kind === 'ack' && message.event === 'target-matched') {
        expect(target.confirm).toHaveBeenCalledTimes(1);
        run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: false });
        run.receive({ kind: 'event', event: 'ready' });
      } else if (message.kind === 'command') {
        observed.push(message.operation);
        const reply = {
          sequence: message.sequence,
          dispatch: 'sent',
          speech: speech[message.operation],
        } satisfies XCTestReply;
        run.receive({
          kind: 'reply',
          reply:
            message.operation === 'forward'
              ? { ...reply, cursorProgress: 'changed', cursorProgressSource: 'cursor-sample' }
              : reply,
        });
      }
    });
    run.receive({ kind: 'event', event: 'target-matched' });
    while (!signal?.aborted) {
      await delay(5);
    }
    run.receive({ kind: 'event', event: 'restored' });
  });

  try {
    session = await openVoiceOver(url);
    expect(target.create).toHaveBeenCalledWith(url, expect.any(Object));

    expect(await session.currentSpeech()).toBe('First heading');
    expect(await session.run(firstRead)).toMatchObject({
      outcome: 'completed',
      speech: 'First heading',
    });
    const moved = await session.run(nextMove);
    expect(moved).toMatchObject({
      outcome: 'completed',
      speech: 'Second heading',
      cursorProgress: 'changed',
      cursorProgressSource: 'cursor-sample',
    });
    expect(await session.move('in')).toBeNull();
    expect(await session.move('forward')).toBe('Second heading');
    expect(await session.run(nextMove)).toEqual(moved);
    expect(session.receipt(nextMove.id)).toEqual(moved);

    const signal = AbortSignal.abort(new Error('Cancelled before the move.'));
    const cancelled = session.move('backward', { signal });
    await expect(cancelled).rejects.toBeInstanceOf(VoiceOverCommandError);
    await expect(cancelled).rejects.toMatchObject({
      receipt: {
        outcome: 'interrupted',
        dispatch: 'not-sent',
        reason: 'Cancelled before the move.',
      },
    });

    target.verify.mockRejectedValueOnce(new Error('Safari window changed.'));
    expect(await session.run({ ...nextMove, id: 'blocked' })).toMatchObject({
      outcome: 'interrupted',
      dispatch: 'not-sent',
    });
    expect(observed).toEqual(['read', 'read', 'forward', 'in', 'forward']);
    expect(await session.close()).toMatchObject({
      status: 'verified',
      voiceover: 'restored',
      browser: 'closed',
    });
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    await session?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('waits for Safari startup to settle before releasing the lock on cancellation', async () => {
  const { directory, lock } = desktopFixture(async () => {
    throw new Error('XCTest should not start.');
  });
  const target = stubSafariTarget();
  const controller = new AbortController();
  const identifying = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  target.identify.mockImplementation(async () => {
    identifying.resolve();
    await reply.promise;

    return target.marker;
  });

  try {
    const opening = openVoiceOver(url, { signal: controller.signal });
    await identifying.promise;
    controller.abort(new Error('Cancelled Safari startup.'));
    expect(fs.existsSync(lock)).toBe(true);
    reply.resolve();
    await expect(opening).rejects.toMatchObject({
      message: expect.stringContaining('Cancelled Safari startup.'),
      cleanup: { status: 'verified', browser: 'closed' },
    });
    expect(target.confirm).not.toHaveBeenCalled();
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('withVoiceOver keeps diagnostics and propagates the callback error', async () => {
  stubSafariTarget();
  const failure = new Error('User callback failed.');
  const { directory, lock } = desktopFixture(async (run, { signal }) => {
    fs.writeFileSync(run.file('xcodebuild.log'), 'Runner output');
    run.connect(() => run.receive({ kind: 'event', event: 'ready' }));
    run.receive({ kind: 'event', event: 'target-matched' });
    while (!signal?.aborted) {
      await delay(5);
    }
  });
  let session: VoiceOverSession | undefined;

  try {
    const result = withVoiceOver(url, (opened) => {
      session = opened;
      throw failure;
    });
    await expect(result).rejects.toBe(failure);
    const receipt = session?.status().cleanup;
    expect(receipt?.status).toBe('verified');
    expect(
      receipt?.diagnostics &&
        fs.readFileSync(path.join(receipt.diagnostics, 'xcodebuild.log'), 'utf8'),
    ).toBe('Runner output');
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('retains the desktop lock when an interrupted command has no native cleanup receipt', async () => {
  stubSafariTarget();
  const dispatched = Promise.withResolvers<void>();
  const { directory, lock } = desktopFixture(async (run, { signal }) => {
    run.connect((message) => {
      if (message.kind === 'command') {
        dispatched.resolve();
      }
    });
    run.receive({ kind: 'event', event: 'target-matched' });
    run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: false });
    run.receive({ kind: 'event', event: 'ready' });
    while (!signal?.aborted) {
      await delay(5);
    }
  });
  let session: VoiceOverSession | undefined;

  try {
    session = await openVoiceOver(url);

    const controller = new AbortController();
    const moving = session.run(nextMove, { signal: controller.signal });
    await dispatched.promise;
    controller.abort();

    expect(await moving).toMatchObject({ outcome: 'interrupted', dispatch: 'unknown' });
    expect(await session.close()).toMatchObject({ status: 'unverified', voiceover: 'unverified' });
    expect(fs.existsSync(lock)).toBe(true);
  } finally {
    await session?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function captureFixture(
  speech: (string | null)[],
  cursorProgress: Partial<Record<number, VoiceOverCursorProgress>> = {},
) {
  stubSafariTarget();
  const commands: RunnerOperation[] = [];
  const desktop = desktopFixture(async (run, { signal }) => {
    fs.writeFileSync(run.file('xcodebuild.log'), 'Runner output');
    run.connect((message) => {
      if (message.kind === 'ack') {
        run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: false });
        run.receive({ kind: 'event', event: 'ready' });
      } else if (message.kind === 'command') {
        const index = commands.length;
        commands.push(message.operation);
        run.receive({
          kind: 'reply',
          reply: {
            sequence: message.sequence,
            dispatch: 'sent',
            speech: speech[index] ?? undefined,
            cursorProgress: cursorProgress[index],
          },
        });
      }
    });
    run.receive({ kind: 'event', event: 'target-matched' });
    while (!signal?.aborted) {
      await delay(5);
    }
    run.receive({ kind: 'event', event: 'restored' });
  });

  return { ...desktop, commands };
}

test.each(['unchanged', 'unknown'] as const)(
  'resumes after a backward probe reports %s and samples speech after a silent move',
  async (probeProgress) => {
    const endMarker = 'Cobalt Meridian fixture complete';
    const { directory, lock, commands } = captureFixture(
      ['Window', 'Heading', 'Heading', 'Heading', 'Heading', null, 'Second heading', endMarker],
      { 1: 'changed', 2: 'unchanged', 3: 'unchanged', 4: probeProgress },
    );

    try {
      expect(await captureVoiceOver(url, { endMarker })).toEqual({
        url,
        utterances: ['Window', 'Heading', 'Heading', 'Heading', 'Second heading', endMarker],
        stopReason: 'marker-reached',
        voiceOverRestored: true,
      });
      expect(commands).toEqual([
        'read',
        'forward',
        'forward',
        'forward',
        'backward',
        'forward',
        'read',
        'forward',
      ]);
      expect(fs.existsSync(lock)).toBe(false);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('stops at the end of content when the backward probe reports a changed cursor', async () => {
  const { directory, commands } = captureFixture(
    ['Previous heading', 'Final heading', 'Final heading', 'Final heading', 'Previous heading'],
    { 1: 'changed', 2: 'unchanged', 3: 'unchanged', 4: 'changed' },
  );

  try {
    expect(await captureVoiceOver(url)).toEqual({
      url,
      utterances: ['Previous heading', 'Final heading', 'Final heading', 'Final heading'],
      stopReason: 'end-of-content',
      voiceOverRestored: true,
    });
    expect(commands).toEqual(['read', 'forward', 'forward', 'forward', 'backward']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('captureVoiceOver reports diagnostics when no speech was captured', async () => {
  const { directory, lock } = captureFixture([]);

  try {
    await expect(captureVoiceOver(url)).rejects.toMatchObject({
      cause: expect.objectContaining({ message: 'No speech was captured from macOS VoiceOver.' }),
      message: expect.stringContaining('Diagnostics: '),
    });
    const [run] = fs.readdirSync(directory);
    expect(run && fs.readFileSync(path.join(directory, run, 'xcodebuild.log'), 'utf8')).toBe(
      'Runner output',
    );
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
