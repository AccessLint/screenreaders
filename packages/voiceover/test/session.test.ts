import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

import type { VoiceOverSession, PlaywrightWebKitPage } from '../src';
import { startSession, useVoiceOver } from '../src/session';
import { createWebKitTarget } from '../src/webkit-attachment';

const url = 'https://example.com/';
const firstRead = { id: 'read', command: { kind: 'read' } } as const;
const nextMove = { id: 'move', command: { kind: 'move', direction: 'forward' } } as const;

function desktopFixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'accesslint-session-test-'));
  const lock = path.join(directory, 'desktop.lock');
  fs.mkdirSync(lock);

  return { directory, lock };
}

function webKitFixture() {
  const document = { title: 'Two headings' };
  const context = {
    pages: () => pages,
    browser: () => ({ browserType: () => ({ name: () => 'webkit' }), contexts: () => [context] }),
  };
  const page: PlaywrightWebKitPage = {
    url: () => url,
    isClosed: () => false,
    context: () => context,
    async bringToFront() {},
    async evaluate<Result, Arg>(fn: (arg: Arg) => Result, arg: Arg): Promise<Result> {
      return runInNewContext('(' + fn.toString() + ')(arg)', { document, arg });
    },
  };
  const pages = [page];

  return { page, pages, document };
}

test('attaches to the WebKit page, reuses its command cursor, and cleans up when scope changes', async () => {
  const { directory, lock } = desktopFixture();
  const { page, pages, document } = webKitFixture();
  const observed: string[] = [];
  let session: VoiceOverSession | undefined;

  try {
    ({ session } = await startSession(
      url,
      { directory: lock, release() {} },
      async (run, { signal, webKitTitleMarker }) => {
        expect(webKitTitleMarker).toMatch(/^AccessLint VoiceOver /);
        expect(document.title).toBe(webKitTitleMarker);

        run.connect((message) => {
          if (message.kind === 'ack' && message.event === 'target-matched') {
            expect(document.title).toBe('Two headings');
            run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: false });
            run.receive({ kind: 'event', event: 'ready' });
          } else if (message.kind === 'command') {
            observed.push(message.operation);
            run.receive({
              kind: 'reply',
              reply: {
                sequence: message.sequence,
                dispatch: 'sent',
                speech: message.operation === 'read' ? 'First heading' : 'Second heading',
              },
            });
          }
        });
        run.receive({ kind: 'event', event: 'target-matched', pid: process.pid });

        while (!signal?.aborted) await delay(5);
        run.receive({ kind: 'event', event: 'restored' });
      },
      createWebKitTarget({ page }),
    ));

    expect(await session.run(firstRead)).toMatchObject({
      outcome: 'completed',
      speech: 'First heading',
    });
    const moved = await session.run(nextMove);
    expect(moved).toMatchObject({ outcome: 'completed', speech: 'Second heading' });
    expect(await session.run(nextMove)).toEqual(moved);

    pages.push(page);
    expect(await session.run({ ...nextMove, id: 'blocked' })).toMatchObject({
      outcome: 'interrupted',
      dispatch: 'not-sent',
    });
    expect(observed).toEqual(['read', 'forward']);
    expect(await session.close()).toMatchObject({
      status: 'verified',
      voiceover: 'restored',
      browser: 'playwright-owned',
    });
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    await session?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('restores the borrowed page title when startup is cancelled during the title update', async () => {
  const { directory, lock } = desktopFixture();
  const { page, document } = webKitFixture();
  const controller = new AbortController();
  const marked = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  const evaluate = page.evaluate;
  let firstEvaluation = true;
  page.evaluate = async (fn, arg) => {
    const waitForReply = firstEvaluation;
    firstEvaluation = false;
    const result = await evaluate(fn, arg);
    if (waitForReply) {
      marked.resolve();
      await reply.promise;
    }

    return result;
  };

  try {
    const opening = startSession(
      url,
      { directory: lock, release() {} },
      async () => {
        throw new Error('XCTest should not start.');
      },
      createWebKitTarget({ page }),
      controller.signal,
    );
    await marked.promise;
    controller.abort(new Error('Cancelled WebKit startup.'));
    expect(document.title).toStartWith('AccessLint VoiceOver ');
    reply.resolve();
    await expect(opening).rejects.toMatchObject({
      message: expect.stringContaining('Cancelled WebKit startup.'),
      cleanup: { status: 'verified', browser: 'playwright-owned' },
    });
    expect(document.title).toBe('Two headings');
    expect(fs.existsSync(lock)).toBe(false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test.each([false, true])(
  'keeps callback failure diagnostics with reporting set to %p',
  async (reportDiagnostics) => {
    const { directory, lock } = desktopFixture();
    const { page } = webKitFixture();
    const failure = new Error('No speech was captured.');

    const scope = await startSession(
      url,
      { directory: lock, release() {} },
      async (run, { signal }) => {
        fs.writeFileSync(run.file('xcodebuild.log'), 'Runner output');
        run.connect(() => run.receive({ kind: 'event', event: 'ready' }));
        run.receive({ kind: 'event', event: 'target-matched', pid: process.pid });
        while (!signal?.aborted) await delay(5);
      },
      createWebKitTarget({ page }),
    );

    try {
      const result = useVoiceOver(
        scope,
        () => {
          throw failure;
        },
        { reportDiagnostics },
      );
      if (reportDiagnostics) {
        await expect(result).rejects.toMatchObject({
          cause: failure,
          message: expect.stringContaining('Diagnostics: '),
        });
      } else {
        await expect(result).rejects.toBe(failure);
      }
      const receipt = await scope.session.close();
      expect(receipt.status).toBe('verified');
      expect(
        receipt.diagnostics &&
          fs.readFileSync(path.join(receipt.diagnostics, 'xcodebuild.log'), 'utf8'),
      ).toBe('Runner output');
      expect(fs.existsSync(lock)).toBe(false);
    } finally {
      await scope.session.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);

test('retains the desktop lock when an interrupted command has no native cleanup receipt', async () => {
  const { directory, lock } = desktopFixture();
  let session: VoiceOverSession | undefined;

  try {
    ({ session } = await startSession(
      url,
      { directory: lock, release() {} },
      async (run, { signal }) => {
        run.connect(() => {});
        run.receive({ kind: 'event', event: 'target-matched', pid: process.pid });
        run.receive({ kind: 'event', event: 'voiceover-owned', initiallyEnabled: false });
        run.receive({ kind: 'event', event: 'ready' });

        while (!signal?.aborted) await delay(5);
      },
      {
        verify() {},
        async identify() {
          return 'test marker';
        },
        async confirm() {},
        async close() {},
      },
    ));

    const controller = new AbortController();
    const moving = session.run(nextMove, { signal: controller.signal });
    controller.abort();

    expect(await moving).toMatchObject({ outcome: 'interrupted', dispatch: 'unknown' });
    expect(await session.close()).toMatchObject({ status: 'unverified', voiceover: 'unverified' });
    expect(fs.existsSync(lock)).toBe(true);
  } finally {
    await session?.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
