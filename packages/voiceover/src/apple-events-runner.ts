import { EventEmitter, once } from 'node:events';
import { accessSync, constants } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as z from 'zod';
import { sampleSchema } from './commands';
import { runNative } from './desktop-helpers';
import { type createDesktopRunner, XCTestCommandError } from './desktop-runner';
import type { RunnerOperation, RunnerTarget, XCTestReply } from './runner-protocol';
import type { VoiceOverWindow } from './session';

type DesktopRunner = ReturnType<typeof createDesktopRunner>;
const foregroundWindow = z.object({
  bundleId: z.literal('com.apple.Safari'),
  processId: z.int().positive(),
  windowTitle: z.string().min(1),
});

class FocusLost extends Error {}

function nativeExit(error: unknown, code: number) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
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
  try {
    await writeFile(reply, '', { mode: 0o600 });
    await runNative(
      '/usr/bin/open',
      ['-n', '-g', '-a', app, '--stdout', reply, '--args', '--reply', ...args],
      stop,
    );
    for (;;) {
      stop.throwIfAborted();
      const data = await readFile(reply, 'utf8');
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
    await rm(directory, { recursive: true, force: true });
  }
}

export async function checkAppleEvents({
  prompt = false,
  signal,
}: {
  prompt?: boolean;
  signal?: AbortSignal;
} = {}) {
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
  focusLost: () => void,
  native = runObserver,
) {
  const events = new EventEmitter();
  let target: Extract<RunnerTarget, { kind: 'safari' }> | undefined;
  let markedWindow: VoiceOverWindow | undefined;
  let windowTitle: string | undefined;
  let window: VoiceOverWindow | undefined;
  let active: Promise<XCTestReply> | undefined;
  let sequence = 0;

  async function foreground(signal: AbortSignal) {
    try {
      return foregroundWindow.parse(JSON.parse(await native(observer, ['window'], signal)));
    } catch (error) {
      if (nativeExit(error, 2)) {
        throw new FocusLost('Safari is not the foreground window.');
      }
      throw error;
    }
  }

  async function match(title: string, signal: AbortSignal, processId?: number) {
    const deadline = performance.now() + 10_000;
    do {
      try {
        const candidate = await foreground(signal);
        if (
          candidate.windowTitle === title &&
          (processId === undefined || candidate.processId === processId)
        ) {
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
    const candidate = await foreground(signal);
    if (candidate.processId !== window?.processId || candidate.windowTitle !== window.windowTitle) {
      throw new FocusLost('The foreground Safari window changed.');
    }

    return candidate;
  }

  async function execute(operation: RunnerOperation, signal: AbortSignal): Promise<XCTestReply> {
    let dispatch: XCTestReply['dispatch'] = 'not-sent';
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
      const sample = async () =>
        sampleSchema.parse(
          JSON.parse(await native(observer, ['sample', ...targetArguments], signal)),
        );
      const before = await sample();
      if (operation === 'read') {
        await verify(signal);

        return { ...reply, speech: before.voiceOverCursor.trim() || undefined };
      }

      dispatch = 'unknown';
      await native(observer, ['move', operation, ...targetArguments], signal);
      dispatch = 'sent';
      let cursorChanged = false;
      for (let sampleIndex = 0; sampleIndex < 8; sampleIndex++) {
        await delay(125, undefined, { signal });
        const after = await sample();
        await verify(signal);
        cursorChanged = Boolean(
          after.voiceOverCursor && after.voiceOverCursor !== before.voiceOverCursor,
        );
        const cursorText = after.voiceOverCursor.trim().toLowerCase();
        if (
          cursorChanged &&
          cursorText &&
          after.phrase !== before.phrase &&
          after.phrase.toLowerCase().includes(cursorText)
        ) {
          return {
            ...reply,
            speech: after.phrase,
            cursorProgress: 'changed',
            cursorProgressSource: 'cursor-sample',
          };
        }
      }

      return cursorChanged
        ? { ...reply, cursorProgress: 'changed', cursorProgressSource: 'cursor-sample' }
        : { ...reply, cursorProgress: 'unknown' };
    } catch (error) {
      if (error instanceof FocusLost || nativeExit(error, 2)) {
        focusLost();
        if (nativeExit(error, 2) && dispatch === 'unknown') {
          dispatch = 'not-sent';
        }
      }
      throw new XCTestCommandError(error, dispatch);
    }
  }

  return {
    async start(options: Parameters<DesktopRunner['start']>[0]) {
      if (options.target.kind !== 'safari') {
        throw new Error('The Apple Events backend requires a Safari URL target.');
      }
      const lifetime = AbortSignal.timeout(
        Math.max(0, Math.floor(options.sessionDeadline - performance.now())),
      );
      const signal = options.signal ? AbortSignal.any([options.signal, lifetime]) : lifetime;
      target = options.target;
      events.emit('started');
      try {
        await once(events, 'ready', { signal });
        for (;;) {
          await delay(500, undefined, { signal });
          if (!active) {
            await verify(signal);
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
      markedWindow = await match(target.titleMarker, signal);
    },
    confirmTarget(title?: string) {
      windowTitle = title;
    },
    async waitUntilReady(signal: AbortSignal) {
      if (!windowTitle || !markedWindow) {
        throw new Error('Safari did not confirm the automation window title.');
      }
      window = await match(windowTitle, signal, markedWindow.processId);
      events.emit('ready');
    },
    async request(operation: RunnerOperation, signal: AbortSignal) {
      active = execute(operation, signal);
      try {
        return await active;
      } finally {
        active = undefined;
      }
    },
  };
}
