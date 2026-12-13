import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesktopJournal } from '../src/desktop-lock';
import { createAppleEventsRunner } from '../src/apple-events-runner';
import { NavigationBlocked } from '../src/safari-navigation';

test('the Apple Events runner returns a changed announcement without replaying a stale phrase', async () => {
  const stop = new AbortController();
  let windowTitle = 'marker';
  let phrase = 'Stale announcement';
  let cursor = 'Heading';
  const moves: string[] = [];
  const runner = createAppleEventsRunner(
    'observer',
    { recordInputPending() {}, recordInputComplete() {} },
    () => stop.abort(),
    async (_, [command, ...args]) => {
      if (command === 'window') {
        return JSON.stringify({ bundleId: 'com.apple.Safari', processId: 123, windowTitle });
      }

      if (command === 'sample') {
        expect(args).toEqual(['123', 'marker']);

        return JSON.stringify({ phrase, voiceOverCursor: cursor, keyboardCursor: '' });
      }

      expect(command).toBe('move');
      moves.push(args.join(' '));
      cursor = moves.length === 1 ? 'Next button' : 'Another button';
      if (moves.length === 1) {
        phrase = 'Next button';
      }

      return '';
    },
  );
  const running = runner.start({
    signal: stop.signal,
    sessionDeadline: performance.now() + 10_000,
    target: { kind: 'safari', titleMarker: 'marker' },
  });
  try {
    await runner.waitForTargetMatch(stop.signal);
    await runner.waitUntilReady(stop.signal);

    expect(await runner.request('read', stop.signal)).toMatchObject({
      speech: 'Heading',
      observation: { cursorText: 'Heading', lastPhrase: null },
    });
    expect(await runner.request('forward', stop.signal)).toMatchObject({
      speech: 'Next button',
      observation: { cursorText: 'Next button', lastPhrase: 'Next button' },
      cursorProgress: 'changed',
    });
    const stale = await runner.request('forward', stop.signal);
    expect(stale.speech).toBeUndefined();
    expect(stale.observation).toEqual({ cursorText: 'Another button', lastPhrase: null });
    expect(moves).toEqual(['forward 123 marker', 'forward 123 marker']);

    windowTitle = 'Another window';
    await expect(runner.request('forward', stop.signal)).rejects.toMatchObject({
      dispatch: 'not-sent',
    });
    expect(moves).toHaveLength(2);
    expect(stop.signal.aborted).toBe(true);
  } finally {
    stop.abort();
    await running;
  }
});

async function moveAndRead(voiceOverCursor: string, phrase: string, beforePhrase = 'banner') {
  const stop = new AbortController();
  let moved = false;
  const runner = createAppleEventsRunner(
    'observer',
    { recordInputPending() {}, recordInputComplete() {} },
    () => stop.abort(),
    async (_, [command]) => {
      if (command === 'window') {
        return JSON.stringify({
          bundleId: 'com.apple.Safari',
          processId: 123,
          windowTitle: 'marker',
        });
      }

      if (command === 'move') {
        moved = true;

        return '';
      }

      const item = moved
        ? { voiceOverCursor, phrase }
        : { voiceOverCursor: 'banner', phrase: beforePhrase };

      return JSON.stringify({ ...item, keyboardCursor: '' });
    },
  );
  const running = runner.start({
    signal: stop.signal,
    sessionDeadline: performance.now() + 10_000,
    target: { kind: 'safari', titleMarker: 'marker' },
  });
  try {
    await runner.waitForTargetMatch(stop.signal);
    await runner.waitUntilReady(stop.signal);

    const move = await runner.request('forward', stop.signal);
    const read = await runner.request('read', stop.signal);

    return { move, read };
  } finally {
    stop.abort();
    await running;
  }
}

test.each([
  ['Reviews link', 'link Reviews'],
  ['Sign in link', 'link Sign in'],
  ['AccessLint visited link', 'visited link AccessLint'],
  ['Apple heading level 1', 'heading level 1 Apple'],
])('preserves both VoiceOver sources for %s', async (cursorText, lastPhrase) => {
  const { move, read } = await moveAndRead(cursorText, lastPhrase);
  const observation = { cursorText, lastPhrase };
  expect(move).toMatchObject({
    speech: lastPhrase,
    observation,
    cursorProgress: 'changed',
    cursorProgressSource: 'cursor-sample',
  });
  expect(read).toMatchObject({ speech: cursorText, observation });
});

test.each([
  ['Reviews link', 'link Reviews and ratings'],
  ['Reviews link', 'visited link Reviews'],
  ['Apple heading level 1', 'heading level 2 Apple'],
  ['Sign in link', 'You are currently on a link.'],
])('keeps the cursor text for %s when the phrase is %s', async (cursorText, phrase) => {
  const { move, read } = await moveAndRead(cursorText, phrase);
  expect(move.speech).toBeUndefined();
  expect(move.observation).toEqual({ cursorText, lastPhrase: null });
  expect(read.observation).toEqual(move.observation);
});

test('a matching last phrase on a read is not evidence of a fresh move announcement', async () => {
  const { move, read } = await moveAndRead('Reviews link', 'link Reviews', 'link Reviews');
  expect(move.speech).toBeUndefined();
  expect(move.observation).toEqual({ cursorText: 'Reviews link', lastPhrase: null });
  expect(read.observation).toEqual({ cursorText: 'Reviews link', lastPhrase: 'link Reviews' });
});

test.each(['acknowledged', 'unconfirmed'])(
  'cleanup after cancelling an %s move',
  async (outcome) => {
    const dir = mkdtempSync(join(tmpdir(), 'voiceover-move-'));
    const lock = join(dir, 'desktop.lock');
    mkdirSync(lock);
    const journal = createDesktopJournal({ directory: lock, release() {} });
    const stop = new AbortController();
    const runner = createAppleEventsRunner(
      'observer',
      journal,
      () => stop.abort(),
      async (_, [command], signal) => {
        if (command === 'window') {
          return JSON.stringify({
            bundleId: 'com.apple.Safari',
            processId: 123,
            windowTitle: 'marker',
          });
        }

        if (command === 'sample') {
          return JSON.stringify({ phrase: '', voiceOverCursor: 'Heading', keyboardCursor: '' });
        }

        stop.abort();
        await Promise.resolve();
        signal?.throwIfAborted();
        if (outcome === 'unconfirmed') {
          throw new Error('Observer timed out.');
        }

        return '';
      },
    );
    const running = runner.start({
      signal: stop.signal,
      sessionDeadline: performance.now() + 10_000,
      target: { kind: 'safari', titleMarker: 'marker' },
    });
    try {
      await runner.waitForTargetMatch(stop.signal);
      await runner.waitUntilReady(stop.signal);
      const move = runner.request('forward', stop.signal);
      await expect(move).rejects.toMatchObject({
        dispatch: outcome === 'acknowledged' ? 'sent' : 'unknown',
      });
      await running;
      expect(journal.finish('Cancelled').status).toBe(
        outcome === 'acknowledged' ? 'verified' : 'unverified',
      );
      expect(existsSync(lock)).toBe(outcome === 'unconfirmed');
    } finally {
      stop.abort();
      await running;
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

async function startActionRunner(activationError?: Error) {
  const stop = new AbortController();
  const sent: string[][] = [];
  let windowTitle = 'marker';
  const runner = createAppleEventsRunner(
    'observer',
    { recordInputPending() {}, recordInputComplete() {} },
    () => stop.abort(),
    async (_, [command, ...args]) => {
      if (command === 'window') {
        return JSON.stringify({ bundleId: 'com.apple.Safari', processId: 123, windowTitle });
      }

      if (command === 'sample') {
        return JSON.stringify({
          phrase: sent.length ? 'checked' : 'unchecked',
          voiceOverCursor: 'Subscribe',
          keyboardCursor: '',
        });
      }

      if (activationError) {
        throw activationError;
      }
      sent.push([String(command), ...args]);

      return command === 'preview' ? '/9j/fixture' : '';
    },
  );
  const running = runner.start({
    signal: stop.signal,
    sessionDeadline: performance.now() + 10_000,
    target: { kind: 'safari', titleMarker: 'marker' },
  });
  await runner.waitForTargetMatch(stop.signal);
  await runner.waitUntilReady(stop.signal);

  return {
    runner,
    sent,
    signal: stop.signal,
    loseFocus() {
      windowTitle = 'Different page';
    },
    async close() {
      stop.abort();
      await running;
    },
  };
}

test('preview checks the page around capture and withholds a frame after navigation', async () => {
  const { runner, signal, sent, close } = await startActionRunner();
  let checks = 0;
  const page = {
    async verify() {
      checks++;
      if (checks === 4) {
        throw new Error('Page changed');
      }
    },
  };
  try {
    expect(await runner.preview(page, signal)).toBe('/9j/fixture');
    expect(checks).toBe(2);
    expect(sent).toEqual([['preview', '123', 'marker']]);
    await expect(runner.preview(page, signal)).rejects.toThrow('Page changed');
  } finally {
    await close();
  }
});

test('Apple Events activates only in the marked Safari window and samples the result', async () => {
  const { runner, sent, signal, loseFocus, close } = await startActionRunner();
  try {
    const page = {
      async verify() {},
      async prepareText() {
        return undefined;
      },
    };
    const command = { kind: 'act', action: 'vo-activate' } as const;
    expect(await runner.act(command, signal, page)).toMatchObject({
      outcome: 'observed',
      actionStatus: 'sent',
      baseline: { phrase: 'unchecked' },
      after: { phrase: 'checked' },
    });
    loseFocus();
    expect(await runner.act(command, signal, page)).toMatchObject({
      outcome: 'interrupted',
      actionStatus: 'not-sent',
    });
    expect(sent).toEqual([['activate', '123', 'marker']]);
    expect(signal.aborted).toBe(true);
  } finally {
    await close();
  }
});

test('text goes through Safari only when the page has an editable field', async () => {
  const { runner, sent, signal, close } = await startActionRunner();
  const command = { kind: 'act', action: 'type-test-text', text: 'Ada 123!' } as const;
  let focused = false;
  const entries: string[] = [];
  const page = {
    async verify() {},
    async prepareText(text: string) {
      if (focused) {
        return async () => {
          entries.push(text);
        };
      }
    },
  };
  try {
    expect(await runner.act(command, signal, page)).toMatchObject({
      outcome: 'blocked',
      actionStatus: 'not-sent',
    });
    focused = true;
    expect(await runner.act(command, signal, page)).toMatchObject({
      outcome: 'observed',
      actionStatus: 'sent',
    });
    expect(entries).toEqual(['Ada 123!']);
    expect(sent).toEqual([]);
  } finally {
    await close();
  }
});

test('a blocked navigation withholds the sample and leaves the session ready to read', async () => {
  const { runner, sent, signal, close } = await startActionRunner();
  const page = {
    async verify() {
      if (sent.length) {
        throw new NavigationBlocked();
      }
    },
    async prepareText() {
      return undefined;
    },
  };
  try {
    const reply = await runner.act({ kind: 'act', action: 'vo-activate' }, signal, page);
    expect(reply).toMatchObject({ outcome: 'blocked', actionStatus: 'sent' });
    expect(reply.after).toBeUndefined();
    expect(signal.aborted).toBe(false);
    expect((await runner.request('read', signal)).speech).toBe('Subscribe');
  } finally {
    await close();
  }
});

test('an activation that leaves the test URL reports dispatch without returning another page’s text', async () => {
  const { runner, sent, signal, close } = await startActionRunner();
  const page = {
    async verify() {
      if (sent.length) {
        throw new Error('URL changed');
      }
    },
    async prepareText() {
      return undefined;
    },
  };
  try {
    const reply = await runner.act({ kind: 'act', action: 'vo-activate' }, signal, page);
    expect(reply).toMatchObject({ outcome: 'interrupted', actionStatus: 'sent' });
    expect(reply.after).toBeUndefined();
  } finally {
    await close();
  }
});

test('an observer refusal outside web content is safe to correct, while unknown delivery interrupts', async () => {
  const page = {
    async verify() {},
    async prepareText() {
      return undefined;
    },
  };
  const command = { kind: 'act', action: 'vo-activate' } as const;
  const outside = Object.assign(new Error('Outside the web area'), { code: 3 });
  for (const [error, outcome, actionStatus] of [
    [outside, 'blocked', 'not-sent'],
    [new Error('No reply'), 'interrupted', 'unknown'],
  ] as const) {
    const { runner, signal, close } = await startActionRunner(error);
    try {
      expect(await runner.act(command, signal, page)).toMatchObject({ outcome, actionStatus });
    } finally {
      await close();
    }
  }
});
