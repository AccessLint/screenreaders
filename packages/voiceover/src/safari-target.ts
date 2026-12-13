import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import * as z from 'zod';

import type { createDesktopJournal } from './desktop-lock';
import { createSiteNavigation } from './safari-navigation';
import type { VoiceOverSessionOptions } from './session';

type SafariJournal = Pick<
  ReturnType<typeof createDesktopJournal>,
  'recordSafariStarting' | 'recordSafariClosed'
>;

const driverPath = '/usr/bin/safaridriver';
const requestTimeoutMs = 10_000;
const sessionCreationTimeoutMs = 30_000;
const replySchema = z.object({ value: z.unknown() });
const errorSchema = z.object({ error: z.string(), message: z.string() });
const statusSchema = z.object({ ready: z.literal(true) });
const sessionSchema = z.object({ sessionId: z.string().min(1) });
const elementKey = 'element-6066-11e4-a52e-4f735466cecf';
const textFieldSchema = z.object({ [elementKey]: z.string().min(1) }).nullable();
const handlesSchema = z.array(z.string().min(1));

class WebDriverError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function sessionError(error: WebDriverError) {
  if (
    /allow remote automation|remote automation (?:is )?(?:disabled|turned off)/i.test(error.message)
  ) {
    return new Error(
      'Safari blocked WebDriver automation. Enable “Allow remote automation and external agents” in Safari > Settings > Developer, then retry.\n' +
        'If Developer is hidden, enable “Show features for web developers” under Advanced.\n' +
        'You can also run /usr/bin/safaridriver --enable.',
      { cause: error },
    );
  }

  if (/safaridriver.*requires authorization/i.test(error.message)) {
    return new Error(
      'Safari WebDriver requires authorization. Run /usr/bin/safaridriver --enable, then retry.',
      { cause: error },
    );
  }

  return error;
}

async function availablePort(): Promise<number> {
  const socket = createServer();
  await once(socket.listen(0, '127.0.0.1'), 'listening');
  const address = socket.address();
  await new Promise<void>((resolve, reject) => {
    socket.close((error) => (error ? reject(error) : resolve()));
  });
  if (!address || typeof address === 'string') {
    throw new Error('Could not reserve a Safari WebDriver port.');
  }

  return address.port;
}

async function stopDriver(driver: ChildProcess, exited: Promise<void>) {
  driver.kill('SIGTERM');
  const stopped = () => delay(3_000, false, { ref: false });
  const closed = exited.then(() => true);
  if (await Promise.race([closed, stopped()])) {
    return;
  }

  driver.kill('SIGKILL');
  if (!(await Promise.race([closed, stopped()]))) {
    throw new Error('Safari WebDriver did not exit.');
  }
}

export function createSafariTarget(
  url: string,
  journal: SafariJournal,
  navigation?: VoiceOverSessionOptions['navigation'],
) {
  const marker = `AccessLint VoiceOver ${randomUUID()}`;
  const start = new URL(url);
  const site =
    navigation === 'same-site' || typeof navigation === 'object'
      ? createSiteNavigation(
          start,
          marker,
          (method, path, signal, body) => request(method, sessionPath + path, signal, body),
          typeof navigation === 'object' ? navigation.domains : undefined,
        )
      : undefined;
  let endpoint: string;
  let driver: ChildProcess | undefined;
  let exited: Promise<void> | undefined;
  let driverFailure: Error | undefined;
  let sessionPath: string | undefined;
  let sessionRequested = false;
  let sessionRejected = false;
  let originalTitle: string | undefined;
  let windowHandle: string;

  async function request(
    method: string,
    path: string,
    signal?: AbortSignal,
    body?: object,
    timeout = requestTimeoutMs,
  ) {
    if (driverFailure) {
      throw driverFailure;
    }

    const deadline = AbortSignal.timeout(timeout);
    const response = await fetch(endpoint + path, {
      method,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const { value } = replySchema.parse(await response.json());
    if (!response.ok) {
      const { error, message } = errorSchema.parse(value);
      throw new WebDriverError(error, message);
    }

    return value;
  }

  async function windowHandles(signal?: AbortSignal) {
    return handlesSchema.parse(await request('GET', `${sessionPath}/window/handles`, signal));
  }

  async function verify(signal?: AbortSignal) {
    const windows = await windowHandles(signal);
    if (windows.length !== 1 || windows[0] !== windowHandle) {
      throw new Error(
        'The original Safari WebDriver page is no longer the only open automation page.',
      );
    }

    if (site) {
      return site.verify(signal);
    }

    if (navigation === 'exact-url') {
      const current = z.string().parse(await request('GET', `${sessionPath}/url`, signal));
      if (new URL(current).href !== start.href) {
        throw new Error('Safari navigated away from the configured VoiceOver test URL.');
      }

      if (originalTitle !== undefined) {
        const title = await request('POST', `${sessionPath}/execute/sync`, signal, {
          script: 'return document.title;',
          args: [],
        });
        if (title !== marker) {
          throw new Error('The original Safari automation window lost its VoiceOver marker.');
        }
      }
    }
  }

  return {
    async identify(signal: AbortSignal) {
      const port = await availablePort();
      endpoint = `http://127.0.0.1:${port}`;
      signal.throwIfAborted();
      journal.recordSafariStarting();

      const child = spawn(driverPath, ['--port', String(port)], {
        detached: true,
        stdio: 'ignore',
      });
      driver = child;
      child.once('error', (error) => {
        driverFailure = new Error('Could not start Safari WebDriver.', { cause: error });
      });
      child.once('exit', (code, signal) => {
        driverFailure = new Error(`Safari WebDriver exited (${signal ?? `exit ${code}`}).`);
      });
      exited = new Promise<void>((resolve) => child.once('close', () => resolve()));

      const readyDeadline = performance.now() + 5_000;
      for (;;) {
        await delay(75, undefined, { signal });
        try {
          statusSchema.parse(await request('GET', '/status', signal, undefined, 500));
          break;
        } catch (error) {
          signal.throwIfAborted();
          if (driverFailure || performance.now() >= readyDeadline) {
            throw new Error('Safari WebDriver did not start.', { cause: driverFailure ?? error });
          }
        }
      }

      signal.throwIfAborted();
      sessionRequested = true;
      try {
        // Read the session ID even during cancellation so teardown can delete the session.
        // A cold Safari launch on a hosted Mac can exceed the regular request deadline.
        const { sessionId } = sessionSchema.parse(
          await request(
            'POST',
            '/session',
            undefined,
            { capabilities: { alwaysMatch: { browserName: 'safari', platformName: 'macOS' } } },
            sessionCreationTimeoutMs,
          ),
        );
        sessionPath = `/session/${encodeURIComponent(sessionId)}`;
      } catch (error) {
        if (!(error instanceof WebDriverError)) {
          throw error;
        }

        sessionRejected = true;
        throw sessionError(error);
      }

      signal.throwIfAborted();
      await request('POST', `${sessionPath}/timeouts`, signal, { pageLoad: 25_000 });
      signal.throwIfAborted();
      // Wait for an in-flight navigation before sending Delete Session to the driver.
      await request('POST', `${sessionPath}/url`, undefined, { url }, 30_000);
      signal.throwIfAborted();
      windowHandle = z
        .string()
        .min(1)
        .parse(await request('GET', `${sessionPath}/window`, signal));
      await verify(signal);
      if (site) {
        return marker;
      }
      originalTitle = z.string().parse(
        await request('POST', `${sessionPath}/execute/sync`, signal, {
          script: 'const title = document.title; document.title = arguments[0]; return title;',
          args: [marker],
        }),
      );

      return marker;
    },

    async confirm(signal: AbortSignal) {
      await verify(signal);
      if (navigation) {
        return;
      }
      const restored = await request('POST', `${sessionPath}/execute/sync`, signal, {
        script:
          'if (document.title !== arguments[0]) return false; document.title = arguments[1]; return true;',
        args: [marker, originalTitle],
      });
      if (restored !== true) {
        throw new Error(
          'The Safari page title changed before VoiceOver attachment could be confirmed.',
        );
      }
    },

    verify,

    async prepareText(text: string, signal: AbortSignal) {
      const field = textFieldSchema.parse(
        await request('POST', `${sessionPath}/execute/sync`, signal, {
          script: `
            if (location.href !== arguments[0] || document.title !== arguments[1]) {
              throw new Error('Safari left the marked test page.');
            }
            let field = document.activeElement;
            while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
            if (!field || !document.hasFocus() || field.matches(':disabled, iframe') || field.readOnly) return null;
            if (field instanceof HTMLInputElement) {
              return ['text', 'search', 'email', 'tel', 'url', 'number'].includes(field.type) ? field : null;
            }
            return field instanceof HTMLTextAreaElement || field.isContentEditable ? field : null;
          `,
          args: [site?.href ?? start.href, marker],
        }),
      );
      if (!field) {
        return;
      }

      const path = `${sessionPath}/element/${encodeURIComponent(field[elementKey])}/value`;

      return async () => {
        await request('POST', path, undefined, { text });
      };
    },

    async close() {
      if (!driver || !exited) {
        return;
      }

      try {
        if (sessionPath) {
          try {
            await request('DELETE', sessionPath, undefined, undefined, 5_000);
          } catch (error) {
            if (!(error instanceof WebDriverError) || error.code !== 'invalid session id') {
              throw error;
            }
          }
        } else if (sessionRequested && !sessionRejected) {
          throw new Error('Safari WebDriver session creation did not report an outcome.');
        }
      } finally {
        await stopDriver(driver, exited);
      }
      journal.recordSafariClosed();
    },
  };
}
