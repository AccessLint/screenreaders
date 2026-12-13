import { EventEmitter, once } from 'node:events';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as z from 'zod';
import {
  type ActResult,
  type AppleEventsAction,
  sampleSchema,
  type VoiceOverRotorCommand,
} from './commands';
import { runNative } from './desktop-helpers';
import type { createDesktopJournal } from './desktop-lock';
import { type createDesktopRunner, XCTestCommandError } from './desktop-runner';
import type { RunnerOperation, RunnerReply, RunnerTarget } from './runner-protocol';
import { NavigationBlocked } from './safari-navigation';
import type { createSafariTarget } from './safari-target';
import type { VoiceOverWindow } from './session';

type DesktopRunner = ReturnType<typeof createDesktopRunner>;
const foregroundWindow = z.object({
  bundleId: z.literal('com.apple.Safari'),
  processId: z.int().positive(),
  windowTitle: z.string().min(1),
});

class FocusLost extends Error {}

const foregroundLost = 2;
const outsideWebArea = 3;
const missingRotor = 4;
const rotorWindow = z.int().positive().nullable();

function nativeExit(error: unknown, code: number) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function phraseMatchesCursor(
  phrase: string,
  cursorText: string | null,
  operation: RunnerOperation,
) {
  if (!cursorText) {
    return false;
  }

  const cursor = cursorText.toLowerCase();
  const spoken = phrase.trim().toLowerCase();
  if (operation === 'read' ? spoken === cursor : spoken.includes(cursor)) {
    return true;
  }

  const match = /^(?<role>(?:visited )?link|heading level \d+) (?<label>.+)$/s.exec(spoken);

  return match?.groups !== undefined && `${match.groups.label} ${match.groups.role}` === cursor;
}

function observerApp() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('The Apple Events backend requires an Apple silicon Mac.');
  }
  const path = join(__dirname, '..', 'native', 'darwin-arm64', 'AccessLint VoiceOver Observer.app');
  try {
    accessSync(join(path, 'Contents/MacOS/voiceover-observer'), constants.X_OK);
  } catch (cause) {
    throw new Error('The packaged VoiceOver observer is missing or cannot be executed.', { cause });
  }

  return path;
}

const observerReply = z.strictObject({ code: z.int(), output: z.string() });

async function runObserver(app: string, args: string[], signal?: AbortSignal, timeoutMs = 5000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const directory = await mkdtemp(join(tmpdir(), 'voiceover-'));
  const reply = join(directory, 'reply');
  let pipe: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (args[0] === 'preview') {
      await runNative('/usr/bin/mkfifo', ['-m', '600', reply], stop);
      pipe = await open(reply, constants.O_RDWR | constants.O_NONBLOCK);
    } else {
      await writeFile(reply, '', { mode: 0o600 });
    }
    await runNative(
      '/usr/bin/open',
      ['-n', '-g', '-a', app, '--stdout', reply, '--args', '--reply', ...args],
      stop,
    );
    const buffer = pipe && Buffer.alloc(65536);
    let data = '';
    for (;;) {
      stop.throwIfAborted();
      if (pipe && buffer) {
        try {
          const { bytesRead } = await pipe.read(buffer);
          data += buffer.toString('utf8', 0, bytesRead);
          if (data.length > 2_000_000) {
            throw new Error('The Safari preview was too large.');
          }

          if (bytesRead && !data.endsWith('\n')) {
            continue;
          }
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EAGAIN')) {
            throw error;
          }
        }
      } else {
        data = await readFile(reply, 'utf8');
      }

      if (data.endsWith('\n')) {
        const { code, output } = observerReply.parse(JSON.parse(data));
        if (code !== 0) {
          throw Object.assign(new Error(output.trim()), { code });
        }

        return output;
      }
      await delay(20, undefined, { signal: stop });
    }
  } finally {
    await pipe?.close();
    await rm(directory, { recursive: true, force: true });
  }
}

type ObserverOptions = { prompt?: boolean; signal?: AbortSignal };

export async function verifyVoiceOverCursor({ signal }: { signal?: AbortSignal } = {}) {
  await runObserver(observerApp(), ['verify'], signal);
}

export async function authorizePreview({ prompt = true, signal }: ObserverOptions = {}) {
  await runObserver(
    observerApp(),
    [prompt ? 'authorize-preview' : 'preflight-preview'],
    signal,
    prompt ? 120_000 : 5000,
  );
}

export async function checkAppleEvents({ prompt = false, signal }: ObserverOptions = {}) {
  const observer = observerApp();
  await runObserver(
    observer,
    [prompt ? 'authorize' : 'preflight'],
    signal,
    prompt ? 120_000 : 5000,
  );

  return observer;
}

export function createAppleEventsRunner(
  observer: string,
  journal: Pick<
    ReturnType<typeof createDesktopJournal>,
    'recordInputPending' | 'recordInputComplete'
  >,
  focusLost: () => void,
  native = runObserver,
) {
  const events = new EventEmitter();
  let target: Extract<RunnerTarget, { kind: 'safari' }> | undefined;
  let window: VoiceOverWindow | undefined;
  let verifyPage: ((signal: AbortSignal) => Promise<void>) | undefined;
  let active: Promise<RunnerReply | ActResult> | undefined;
  let rotor: { id: number; dismiss: () => Promise<void> } | undefined;
  let sequence = 0;

  async function foreground(signal: AbortSignal) {
    try {
      return foregroundWindow.parse(JSON.parse(await native(observer, ['window'], signal)));
    } catch (error) {
      if (nativeExit(error, foregroundLost)) {
        throw new FocusLost('Safari is not the foreground window.');
      }
      throw error;
    }
  }

  async function match(title: string, signal: AbortSignal) {
    const deadline = performance.now() + 10_000;
    do {
      try {
        const candidate = await foreground(signal);
        if (candidate.windowTitle === title) {
          return candidate;
        }
      } catch (error) {
        if (!(error instanceof FocusLost)) {
          throw error;
        }
      }
      await delay(150, undefined, { signal });
    } while (performance.now() < deadline);
    throw new Error('Could not identify the marked Safari automation window in the foreground.');
  }

  async function verify(signal: AbortSignal) {
    let candidate = await foreground(signal);
    if (
      verifyPage &&
      candidate.processId === window?.processId &&
      candidate.windowTitle !== window.windowTitle
    ) {
      await verifyPage(signal);
      candidate = await foreground(signal);
    }

    if (candidate.processId !== window?.processId || candidate.windowTitle !== window.windowTitle) {
      throw new FocusLost('The foreground Safari window changed.');
    }

    return candidate;
  }

  async function sample(targetArguments: string[], signal: AbortSignal) {
    const read = () => native(observer, ['sample', ...targetArguments], signal);
    const value = await read().catch(async (error) => {
      if (!verifyPage || !nativeExit(error, foregroundLost)) {
        throw error;
      }
      await verifyPage(signal);
      await verify(signal);

      return read();
    });

    return { ...sampleSchema.parse(JSON.parse(value)), timeMs: Date.now() };
  }

  function inputDelivery(signal: AbortSignal) {
    let status: RunnerReply['dispatch'] = 'not-sent';

    return {
      get status() {
        return status;
      },
      async send(deliver: () => Promise<unknown>) {
        signal.throwIfAborted();
        journal.recordInputPending();
        status = 'unknown';
        try {
          await deliver();
        } catch (error) {
          if (nativeExit(error, missingRotor)) {
            rotor = undefined;
          }

          if (
            nativeExit(error, foregroundLost) ||
            nativeExit(error, outsideWebArea) ||
            nativeExit(error, missingRotor)
          ) {
            status = 'not-sent';
            if (!rotor) {
              journal.recordInputComplete();
            }
          }
          throw error;
        }
        status = 'sent';
        if (!rotor) {
          journal.recordInputComplete();
        }
      },
    };
  }

  async function sendRotor(
    action: VoiceOverRotorCommand['action'],
    targetArguments: string[],
    page: Pick<ReturnType<typeof createSafariTarget>, 'verify'>,
  ) {
    const send = async (operation: VoiceOverRotorCommand['action'], id: number) => {
      const reply = await native(observer, ['rotor', operation, ...targetArguments, String(id)]);

      return rotorWindow.parse(JSON.parse(reply));
    };
    const id = await send(action, rotor?.id ?? 0);
    if (id === null) {
      rotor = undefined;

      return;
    }
    rotor = {
      id,
      async dismiss() {
        await page.verify(AbortSignal.timeout(3000));
        try {
          if ((await send('cancel', id)) !== null) {
            throw new Error('The VoiceOver rotor remained open.');
          }
        } catch (error) {
          if (!nativeExit(error, missingRotor)) {
            throw error;
          }
        }
        journal.recordInputComplete();
      },
    };
  }

  async function act(
    command: AppleEventsAction | VoiceOverRotorCommand,
    signal: AbortSignal,
    page: Pick<ReturnType<typeof createSafariTarget>, 'prepareText' | 'verify'>,
  ): Promise<ActResult> {
    if (rotor && (command.kind !== 'rotor' || command.action === 'open')) {
      return {
        outcome: 'blocked',
        actionStatus: 'not-sent',
        message: 'Select an item or cancel the open rotor first.',
      };
    }

    if (!rotor && command.kind === 'rotor' && command.action !== 'open') {
      return { outcome: 'blocked', actionStatus: 'not-sent', message: 'Open the rotor first.' };
    }

    const input = inputDelivery(signal);
    try {
      await page.verify(signal);
      const target = await verify(signal);
      const targetArguments = [String(target.processId), target.windowTitle];
      const baseline = await sample(targetArguments, signal);
      await page.verify(signal);
      const send =
        command.kind === 'rotor'
          ? () => sendRotor(command.action, targetArguments, page)
          : command.action === 'vo-activate'
            ? () => native(observer, ['activate', ...targetArguments])
            : await page.prepareText(command.text, signal);
      if (!send) {
        return {
          outcome: 'blocked',
          actionStatus: input.status,
          message: 'Focus an editable non-password text field on the test page first.',
        };
      }

      await input.send(send);
      let after: ActResult['after'];
      for (let index = 0; index < 4; index++) {
        await delay(125, undefined, { signal });
        await page.verify(signal);
        after = await sample(targetArguments, signal);
        await verify(signal);
        if (after.phrase && after.phrase !== baseline.phrase) {
          break;
        }
      }

      await page.verify(signal);

      return {
        outcome: 'observed',
        actionStatus: input.status,
        action: command.action,
        ...(command.kind === 'rotor' && { rotorOpen: !!rotor }),
        baseline,
        after,
      };
    } catch (error) {
      if (error instanceof NavigationBlocked) {
        return { outcome: 'blocked', actionStatus: input.status, message: error.message };
      }

      if (error instanceof FocusLost || nativeExit(error, foregroundLost)) {
        focusLost();
      }

      if (nativeExit(error, missingRotor) && input.status === 'not-sent') {
        return {
          outcome: 'blocked',
          actionStatus: input.status,
          message:
            command.action === 'open'
              ? 'Dismiss the existing menu first.'
              : 'The rotor is no longer open.',
        };
      }

      if (nativeExit(error, outsideWebArea) && input.status === 'not-sent') {
        return {
          outcome: 'blocked',
          actionStatus: input.status,
          message: 'Move to an item on the web page first.',
        };
      }

      return {
        outcome: 'interrupted',
        actionStatus: input.status,
        message: 'VoiceOver input was interrupted.',
      };
    }
  }

  async function track<T extends RunnerReply | ActResult>(request: Promise<T>) {
    active = request;
    try {
      return await request;
    } finally {
      active = undefined;
    }
  }

  async function execute(operation: RunnerOperation, signal: AbortSignal): Promise<RunnerReply> {
    const input = inputDelivery(signal);
    const reply = { sequence: ++sequence, dispatch: 'sent' as const };
    try {
      const target = await verify(signal);
      if (operation === 'scope') {
        return { ...reply, target };
      }

      if (operation === 'recenter') {
        throw new Error('Recenter is unavailable with Apple Events.');
      }
      const targetArguments = [String(target.processId), target.windowTitle];
      const before = await sample(targetArguments, signal);
      const beforeCursor = before.voiceOverCursor.trim() || null;
      if (operation === 'read') {
        await verify(signal);
        const lastPhrase = phraseMatchesCursor(before.phrase, beforeCursor, operation)
          ? before.phrase
          : null;

        return {
          ...reply,
          speech: beforeCursor ?? undefined,
          observation: { cursorText: beforeCursor, lastPhrase },
        };
      }

      await input.send(() => native(observer, ['move', operation, ...targetArguments]));
      signal.throwIfAborted();
      let cursorText: string | null = null;
      let lastPhrase: string | null = null;
      for (let sampleIndex = 0; sampleIndex < 8; sampleIndex++) {
        await delay(125, undefined, { signal });
        const after = await sample(targetArguments, signal);
        await verify(signal);
        cursorText = after.voiceOverCursor.trim() || null;
        if (
          cursorText !== beforeCursor &&
          after.phrase !== before.phrase &&
          phraseMatchesCursor(after.phrase, cursorText, operation)
        ) {
          lastPhrase = after.phrase;
          break;
        }
      }

      const result = {
        ...reply,
        speech: lastPhrase ?? undefined,
        observation: { cursorText, lastPhrase },
      };

      return cursorText && cursorText !== beforeCursor
        ? { ...result, cursorProgress: 'changed', cursorProgressSource: 'cursor-sample' }
        : { ...result, cursorProgress: 'unknown' };
    } catch (error) {
      if (error instanceof FocusLost || nativeExit(error, foregroundLost)) {
        focusLost();
      }
      throw new XCTestCommandError(error, input.status);
    }
  }

  return {
    async start(
      options: Parameters<DesktopRunner['start']>[0] & {
        verifyPage?: (signal: AbortSignal) => Promise<void>;
      },
    ) {
      if (options.target.kind !== 'safari') {
        throw new Error('The Apple Events backend requires a Safari URL target.');
      }
      const lifetime = AbortSignal.timeout(
        Math.max(0, Math.floor(options.sessionDeadline - performance.now())),
      );
      const signal = options.signal ? AbortSignal.any([options.signal, lifetime]) : lifetime;
      target = options.target;
      verifyPage = options.verifyPage;
      events.emit('started');
      try {
        await once(events, 'ready', { signal });
        for (;;) {
          await delay(500, undefined, { signal });
          if (!active) {
            try {
              await verify(signal);
            } catch (error) {
              if (!(error instanceof NavigationBlocked)) {
                throw error;
              }
            }
          }
        }
      } catch (error) {
        if (error instanceof FocusLost) {
          focusLost();
        } else if (!signal.aborted) {
          throw error;
        }
      } finally {
        await active?.catch(() => {});
        await rotor?.dismiss();
      }
    },
    async waitForTargetMatch(signal: AbortSignal) {
      if (!target) {
        try {
          await once(events, 'started', { signal });
        } catch (error) {
          signal.throwIfAborted();
          throw error;
        }
      }

      if (!target) {
        throw new Error('The Safari automation target could not be started.');
      }
      window = await match(target.titleMarker, signal);
    },
    async waitUntilReady(signal: AbortSignal) {
      await verify(signal);
      events.emit('ready');
    },
    async preview(
      page: Pick<ReturnType<typeof createSafariTarget>, 'verify'>,
      signal: AbortSignal,
    ) {
      if (!window) {
        throw new FocusLost('The foreground Safari window changed.');
      }
      await page.verify(signal);
      const frame = await native(
        observer,
        [
          'preview',
          String(window.processId),
          window.windowTitle,
          ...(rotor ? [String(rotor.id)] : []),
        ],
        signal,
      );
      await page.verify(signal);
      signal.throwIfAborted();

      return frame ? z.string().startsWith('/9j/').parse(frame) : null;
    },
    get rotorOpen() {
      return !!rotor;
    },
    act(...args: Parameters<typeof act>) {
      return track(act(...args));
    },
    request(operation: RunnerOperation, signal: AbortSignal) {
      return track(execute(operation, signal));
    },
  };
}
