/// <reference lib="es2024.promise" />

import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { createVoiceOverActions } from '../src/voiceover-tools.ts';

const target = { bundleId: 'com.apple.Safari', windowTitle: 'VoiceOver QA', processId: 123 };
const action = { action: 'vo-next', observationMs: 100 } as const;
const options = { signal: new AbortController().signal };
const before = {
  phrase: 'Before the action\nHeading',
  voiceOverCursor: 'Heading',
  keyboardCursor: 'Save',
};
const after = { phrase: 'Delivery saved', voiceOverCursor: 'Save', keyboardCursor: 'Save' };
type ScriptResult<T> = T | Promise<T>;
type VoiceOverSample = typeof before;
type MockOptions = {
  checkTarget?: (args: string[]) => ScriptResult<string>;
  sample?: () => ScriptResult<VoiceOverSample>;
  send?: (args: string[]) => ScriptResult<string>;
};

function mockTools({
  checkTarget = () => '123',
  sample = () => before,
  send = () => '',
}: MockOptions = {}) {
  const calls: { script: string; args: string[] }[] = [];
  const tools = createVoiceOverActions(async (script, args) => {
    const [operation] = args;
    calls.push({ script, args: args.map(String) });
    if (script === 'observe.applescript') {
      if (operation === 'sample') {
        return JSON.stringify(await sample());
      }
    }

    if (script === 'send-key.applescript') {
      if (operation === 'target') {
        return checkTarget(args);
      }

      if (
        operation === 'vo-next' ||
        operation === 'vo-activate' ||
        operation === 'type-test-text'
      ) {
        return send(args);
      }
    }
    throw new Error(`Unexpected script call: ${script} ${operation}`);
  });

  return { tools, calls };
}

test('act captures the baseline and a new phrase around one PID-guarded key', async () => {
  let sent = false;
  const { tools, calls } = mockTools({
    sample: () => (sent ? after : before),
    send: () => {
      sent = true;

      return '';
    },
  });

  const result = await tools.act(target, action, options);

  assert.equal(result.outcome, 'observed');
  assert.equal(result.actionStatus, 'sent');
  const pressIndex = calls.findIndex(({ args }) => args[0] === 'vo-next');
  assert.deepEqual(
    calls.filter(({ args }) => args[0] === 'vo-next'),
    [
      {
        script: 'send-key.applescript',
        args: ['vo-next', target.bundleId, target.windowTitle, '123'],
      },
    ],
  );
  assert.ok(calls.slice(0, pressIndex).some(({ args }) => args[0] === 'sample'));
  assert.equal(calls.slice(0, pressIndex).filter(({ args }) => args[0] === 'target').length, 2);
  assert.ok(calls.slice(pressIndex + 1).some(({ args }) => args[0] === 'sample'));
  assert.ok(
    calls.slice(pressIndex + 1).some(({ args }) => args[0] === 'target' && args[3] === '123'),
  );
  assert.ok('baseline' in result && result.baseline);
  assert.equal(result.baseline.phrase, before.phrase);
  assert.ok('samples' in result && result.samples);
  assert.ok(result.samples.some(({ phrase }) => phrase === after.phrase));
  assert.ok('after' in result && result.after);
  assert.equal(result.after.phrase, after.phrase);
});

test('default sequential navigation stops at a fresh cursor after delivery', async () => {
  let sent = false;
  const { tools, calls } = mockTools({
    sample: () => (sent ? after : before),
    send: () => {
      sent = true;

      return '';
    },
  });

  const result = await tools.act(target, { action: 'vo-next' }, options);

  assert.equal(result.outcome, 'observed');
  assert.equal(result.after?.voiceOverCursor, after.voiceOverCursor);
  assert.equal(calls.filter(({ args }) => args[0] === 'sample').length, 2);
});

test('an expected live announcement ignores a stale match and returns on its fresh occurrence', async () => {
  const observations = [after, after, before, after];
  let reads = 0;
  const { tools } = mockTools({ sample: () => observations[reads++] ?? after });

  const result = await tools.act(
    target,
    {
      action: 'vo-activate',
      expectedPhrase: after.phrase,
      observationMs: 3000,
    },
    options,
  );

  assert.equal(result.outcome, 'observed');
  assert.deepEqual(
    result.samples?.map(({ phrase }) => phrase),
    [after.phrase, before.phrase, after.phrase],
  );
  assert.equal(reads, observations.length);
});

test('act can observe a transient phrase before the input helper returns', {
  timeout: 5000,
}, async () => {
  const finishInput = Promise.withResolvers<string>();
  let dispatched = false;
  let sawTransientPhrase = false;
  const { tools } = mockTools({
    sample: () => {
      if (!dispatched || sawTransientPhrase) {
        return before;
      }
      sawTransientPhrase = true;
      finishInput.resolve('');

      return after;
    },
    send: () => {
      dispatched = true;

      return finishInput.promise;
    },
  });

  const result = await tools.act(target, action, options);

  assert.equal(result.actionStatus, 'sent');
  assert.ok(result.samples?.some(({ phrase }) => phrase === after.phrase));
});

test('an observation completed after the capture window is excluded', async () => {
  let sent = false;
  const { tools } = mockTools({
    sample: async () => {
      if (!sent) {
        return before;
      }
      await setTimeout(200);

      return after;
    },
    send: () => {
      sent = true;

      return '';
    },
  });

  const result = await tools.act(target, action, options);

  assert.equal(result.outcome, 'interrupted');
  assert.equal(result.actionStatus, 'sent');
  assert.deepEqual(result.samples, []);
});

test('typing sends test text as a distinct argument before the verified PID', async () => {
  const { tools, calls } = mockTools();
  const text = 'Test "Recipient" $name';

  const result = await tools.act(target, { ...action, action: 'type-test-text', text }, options);

  assert.equal(result.actionStatus, 'sent');
  assert.deepEqual(
    calls.filter(({ args }) => args[0] === 'type-test-text'),
    [
      {
        script: 'send-key.applescript',
        args: ['type-test-text', target.bundleId, target.windowTitle, text, '123'],
      },
    ],
  );
});

test('a target failure blocks an action before dispatch', async () => {
  const { tools, calls } = mockTools({
    checkTarget: () => {
      throw new Error('Foreground window changed');
    },
  });

  const result = await tools.act(target, action, options);

  assert.equal(result.outcome, 'blocked');
  assert.equal(result.actionStatus, 'not-sent');
  assert.ok(calls.some(({ args }) => args[0] === 'target'));
  assert.equal(
    calls.some(({ args }) => args[0] === 'vo-next' || args[0] === 'sample'),
    false,
  );
});

test('a target rejection inside the input helper establishes that no key was sent', async () => {
  const message = 'Execution error: The foreground window changed. (-27001)';
  const { tools } = mockTools({
    send: () => {
      throw Object.assign(new Error(message), { stderr: message });
    },
  });

  const result = await tools.act(target, action, options);

  assert.equal(result.outcome, 'blocked');
  assert.equal(result.actionStatus, 'not-sent');
});

test('failure during key delivery leaves delivery uncertain and sends no retry', async () => {
  const { tools, calls } = mockTools({
    send: () => {
      throw new Error('System Events stopped responding');
    },
  });

  const result = await tools.act(target, action, options);

  assert.equal(result.outcome, 'interrupted');
  assert.equal(result.actionStatus, 'unknown');
  assert.equal(calls.filter(({ args }) => args[0] === 'vo-next').length, 1);
});

test('a target change after dispatch interrupts observation and preserves delivery status', async () => {
  let sent = false;
  const { tools, calls } = mockTools({
    checkTarget: () => {
      if (sent) {
        throw new Error('Foreground window changed');
      }

      return '123';
    },
    send: () => {
      sent = true;

      return '';
    },
  });

  const result = await tools.act(target, action, options);

  assert.equal(result.outcome, 'interrupted');
  assert.equal(result.actionStatus, 'sent');
  assert.ok('samples' in result);
  assert.deepEqual(result.samples, []);
  assert.equal(calls.filter(({ args }) => args[0] === 'sample').length, 1);
});

test('observe discards a sample if the target changes during its capture', async () => {
  let sampled = false;
  const { tools, calls } = mockTools({
    checkTarget: () => {
      if (sampled) {
        throw new Error('Foreground window changed');
      }

      return '123';
    },
    sample: () => {
      sampled = true;

      return { ...after, phrase: 'Output from a different window' };
    },
  });

  const result = await tools.observe(target, options);

  const observationIndex = calls.findIndex(({ args }) => args[0] === 'sample');
  assert.ok(observationIndex >= 0);
  assert.ok(calls.slice(observationIndex + 1).some(({ args }) => args[0] === 'target'));
  assert.equal('observation' in result, false);
  assert.equal(JSON.stringify(result).includes('Output from a different window'), false);
});
