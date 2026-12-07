import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { VoiceOverCommandError } from '@accesslint/voiceover-protocol';
import { openVoiceOver, withVoiceOver } from '../../voiceover/src';
import * as appleScript from '../src/apple-script';
import { startCompanion } from '../src/companion-server';
import * as desktopLock from '../src/desktop-lock';
import * as desktopRunner from '../src/desktop-runner';
import type { RunnerOperation, XCTestReply } from '../src/runner-protocol';
import * as safari from '../src/safari-target';
import { openLocalSession } from '../src/voiceover';

const url = 'https://example.com/';
const firstRead = { id: 'read', command: { kind: 'read' } } as const;
const nextMove = { id: 'move', command: { kind: 'move', direction: 'forward' } } as const;

afterEach(() => mock.restore());

function desktopFixture(launch: desktopRunner.XCTestRunner) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'accesslint-session-test-'));
  const lock = path.join(directory, 'desktop.lock');
  spyOn(desktopLock, 'acquireDesktopLock').mockImplementation(() => {
    fs.mkdirSync(lock);

    return { directory: lock, release() {} };
  });
  spyOn(desktopRunner, 'prepareXCTest').mockReturnValue(launch);

  return { directory, lock };
}

async function companionFixture(directory: string) {
  spyOn(desktopLock, 'cacheDirectory').mockReturnValue(directory);
  spyOn(desktopLock, 'getVoiceOverLockStatus').mockReturnValue({ state: 'free' });

  const previousAccess = process.env.ACCESSLINT_VOICEOVER_COMPANION;
  const host = await startCompanion(directory, () => {}).catch((error) => {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  });
  process.env.ACCESSLINT_VOICEOVER_COMPANION = host.authorize();

  async function dispose() {
    try {
      await host.shutdown();
    } finally {
      if (previousAccess === undefined) {
        delete process.env.ACCESSLINT_VOICEOVER_COMPANION;
      } else {
        process.env.ACCESSLINT_VOICEOVER_COMPANION = previousAccess;
      }
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }

  return { host, dispose };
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

test.each(['scope change', 'explicit close'])(
  'desktop commands share the session guard and preserve delivery after %s',
  async (ending) => {
    const bundleId = 'com.apple.TextEdit';
    const window = { bundleId, processId: 42, windowTitle: 'Test Document' };
    const started = Promise.withResolvers<void>();
    const finishInput = Promise.withResolvers<void>();
    let inputSent = false;
    let runnerSignal: AbortSignal | undefined;
    let keypresses = 0;
    spyOn(appleScript, 'runScript').mockImplementation(async (_script, [operation]) => {
      if (operation === 'target') {
        return String(window.processId);
      }

      if (operation === 'sample') {
        return JSON.stringify({
          phrase: inputSent ? 'Rotor' : 'Test Document',
          voiceOverCursor: 'Document',
          keyboardCursor: 'Document',
        });
      }

      expect(operation).toBe('vo-rotor');
      keypresses++;
      started.resolve();
      await finishInput.promise;
      inputSent = true;

      return '';
    });
    const { directory } = desktopFixture(async (run, { signal }) => {
      runnerSignal = signal;
      run.connect((request) => {
        if (request.kind === 'ack' && request.event === 'target-matched') {
          run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: true });
          run.receive({ kind: 'event', event: 'ready' });
        } else if (request.kind === 'command') {
          expect(request.operation).toBe('scope');
          run.receive({
            kind: 'reply',
            reply: {
              sequence: request.sequence,
              dispatch: 'sent',
              target: inputSent ? { ...window, windowTitle: 'Different Document' } : window,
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
    const request = {
      id: 'rotor',
      command: { kind: 'act', action: 'vo-rotor', expectedPhrase: 'Rotor', observationMs: 100 },
    } as const;

    try {
      const { session } = await openLocalSession({ applicationId: bundleId });
      try {
        const observe = { id: 'observe', command: { kind: 'observe' } } as const;
        const observation = await session.run(observe);
        if (!('observation' in observation) || !observation.observation) {
          throw new Error('Expected a desktop observation.');
        }

        expect(observation.observation.phrase).toBe('Test Document');
        observation.observation.phrase = 'Mutated by caller';
        expect(await session.run(observe)).toMatchObject({
          outcome: 'observed',
          observation: { phrase: 'Test Document' },
        });

        const running = session.run(request);
        await started.promise;
        expect(session.status().phase).toBe('busy');
        expect(await session.run(nextMove)).toMatchObject({
          outcome: 'blocked',
          dispatch: 'not-sent',
        });
        expect(await session.run(request)).toEqual({ outcome: 'pending', dispatch: 'unknown' });

        if (ending === 'explicit close') {
          void session.close();
          await delay(15);
          expect(session.signal.aborted).toBe(true);
          expect(runnerSignal?.aborted).toBe(false);
        }

        finishInput.resolve();
        const receipt = await running;
        expect(receipt).toMatchObject({
          outcome: 'interrupted',
          dispatch: 'sent',
          scopeLost: true,
        });
        expect(await session.run(request)).toEqual(receipt);
        expect(session.receipt(request.id)).toEqual(receipt);
        expect(keypresses).toBe(1);
      } finally {
        finishInput.resolve();
        expect(await session.close()).toMatchObject({ status: 'verified', voiceover: 'restored' });
      }
    } finally {
      fs.rmSync(directory, { force: true, recursive: true });
    }
  },
);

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

test.each(['openVoiceOver', 'withVoiceOver'] as const)(
  '%s attaches by application ID and leaves browser ownership untouched',
  async (api) => {
    const applicationId = 'com.apple.TextEdit';
    const window = { bundleId: applicationId, processId: 42, windowTitle: 'Test Document' };
    const safari = stubSafariTarget();
    const { directory } = desktopFixture(async (run, { signal, target }) => {
      expect(target).toEqual({ kind: 'application', applicationId });
      run.connect((request) => {
        if (request.kind === 'ack' && request.event === 'target-matched') {
          run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: true });
          run.receive({ kind: 'event', event: 'ready' });
        } else if (request.kind === 'command') {
          run.receive({
            kind: 'reply',
            reply: {
              sequence: request.sequence,
              dispatch: 'sent',
              ...(request.operation === 'scope' ? { target: window } : { speech: 'Test Document' }),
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
    const { dispose } = await companionFixture(directory);

    try {
      if (api === 'openVoiceOver') {
        const session = await openVoiceOver(applicationId);
        try {
          expect(session.applicationId).toBe(applicationId);
          expect(await session.window()).toEqual(window);
        } finally {
          expect(await session.close()).toMatchObject({
            status: 'verified',
            browser: 'not-launched',
          });
        }
      } else {
        expect(
          await withVoiceOver({ applicationId }, async (session) => {
            expect(session.applicationId).toBe(applicationId);

            return session.currentSpeech();
          }),
        ).toBe('Test Document');
      }
      expect(safari.create).not.toHaveBeenCalled();
    } finally {
      await dispose();
    }
  },
);

test('confirms the Safari target, reuses its command cursor, and cleans up when the window changes', async () => {
  const target = stubSafariTarget();
  const observed: string[] = [];
  const speech: Partial<Record<RunnerOperation, string>> = {
    read: 'First heading',
    forward: 'Second heading',
  };
  let session: Awaited<ReturnType<typeof openLocalSession>>['session'] | undefined;
  const { directory, lock } = desktopFixture(async (run, { signal, target: selection }) => {
    expect(selection).toEqual({ kind: 'safari', titleMarker: target.marker });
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
    ({ session } = await openLocalSession(url));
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

test('hosted sessions share the SDK desktop lease and close when hosted access is revoked', async () => {
  stubSafariTarget();
  const { directory } = desktopFixture(async (run, { signal }) => {
    run.connect((message) => {
      if (message.kind === 'ack' && message.event === 'target-matched') {
        run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: false });
        run.receive({ kind: 'event', event: 'ready' });
      }
    });
    run.receive({ kind: 'event', event: 'target-matched' });
    while (!signal?.aborted) {
      await delay(5);
    }
    run.receive({ kind: 'event', event: 'restored' });
  });
  const { host, dispose } = await companionFixture(directory);
  try {
    const signal = new AbortController().signal;
    await expect(
      host.openHosted({ applicationId: 'com.apple.Safari' }, { signal }),
    ).rejects.toThrow('can open Safari test URLs');
    const hosted = await host.openHosted(new URL(url), { signal });
    await expect(openVoiceOver(url)).rejects.toThrow('companion is busy');
    await host.revokeHosted();
    expect(await hosted.close()).toMatchObject({ status: 'verified' });

    const sdk = await openVoiceOver(url);
    await host.revokeHosted();
    expect(sdk.signal.aborted).toBe(false);
    expect(await sdk.close()).toMatchObject({ status: 'verified' });
  } finally {
    await dispose();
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
    const opening = openLocalSession(url, controller.signal);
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
  const { dispose } = await companionFixture(directory);
  let session: Awaited<ReturnType<typeof openLocalSession>>['session'] | undefined;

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
    await dispose();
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
  let session: Awaited<ReturnType<typeof openLocalSession>>['session'] | undefined;

  try {
    ({ session } = await openLocalSession(url));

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
