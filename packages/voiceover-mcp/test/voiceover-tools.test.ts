/// <reference lib="es2024.promise" />

import assert from 'node:assert/strict';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { createVoiceOverTools } from '../src/voiceover-tools.ts';

const target = { bundleId: 'com.apple.Safari', windowTitle: 'VoiceOver QA' };
const action = { target, action: 'vo-next', observationMs: 100 } as const;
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
  const tools = createVoiceOverTools({
    platform: 'darwin',
    async startVoiceOver() {
      throw new Error('This test does not launch VoiceOver');
    },
    async runScript(script: string, args: string[]) {
      const [operation] = args;
      calls.push({ script, args: args.map(String) });
      if (script === 'observe.applescript') {
        if (operation === 'status') {
          return 'on';
        }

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
    },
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

  const result = await tools.voiceover_act.run(action, options);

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

  const result = await tools.voiceover_act.run({ target, action: 'vo-next' }, options);

  assert.equal(result.outcome, 'observed');
  assert.equal(result.after?.voiceOverCursor, after.voiceOverCursor);
  assert.equal(calls.filter(({ args }) => args[0] === 'sample').length, 2);
});

test('an expected live announcement ignores a stale match and returns on its fresh occurrence', async () => {
  const observations = [after, after, before, after];
  let reads = 0;
  const { tools } = mockTools({ sample: () => observations[reads++] ?? after });

  const result = await tools.voiceover_act.run(
    {
      target,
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

  const result = await tools.voiceover_act.run(action, options);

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

  const result = await tools.voiceover_act.run(action, options);

  assert.equal(result.outcome, 'interrupted');
  assert.equal(result.actionStatus, 'sent');
  assert.deepEqual(result.samples, []);
});

test('typing sends test text as a distinct argument before the verified PID', async () => {
  const { tools, calls } = mockTools();
  const text = 'Test "Recipient" $name';

  const result = await tools.voiceover_act.run(
    { ...action, action: 'type-test-text', text },
    options,
  );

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

  const result = await tools.voiceover_act.run(action, options);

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

  const result = await tools.voiceover_act.run(action, options);

  assert.equal(result.outcome, 'blocked');
  assert.equal(result.actionStatus, 'not-sent');
});

test('failure during key delivery leaves delivery uncertain and sends no retry', async () => {
  const { tools, calls } = mockTools({
    send: () => {
      throw new Error('System Events stopped responding');
    },
  });

  const result = await tools.voiceover_act.run(action, options);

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

  const result = await tools.voiceover_act.run(action, options);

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

  const result = await tools.voiceover_observe.run({ target }, options);

  const observationIndex = calls.findIndex(({ args }) => args[0] === 'sample');
  assert.ok(observationIndex >= 0);
  assert.ok(calls.slice(observationIndex + 1).some(({ args }) => args[0] === 'target'));
  assert.equal('observation' in result, false);
  assert.equal(JSON.stringify(result).includes('Output from a different window'), false);
});

test('an action cannot reach the desktop while another observation is in progress', {
  timeout: 5000,
}, async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { tools, calls } = mockTools({
    sample: async () => {
      entered.resolve();
      await release.promise;

      return before;
    },
  });

  const observing = tools.voiceover_observe.run({ target }, options);
  await entered.promise;
  const firstCallCount = calls.length;
  let concurrentOutcome: string | undefined;
  const acting = Promise.resolve(tools.voiceover_act.run(action, options)).then((result) => {
    concurrentOutcome = result.outcome;
  });
  try {
    await setImmediate();
    assert.equal(concurrentOutcome, 'blocked');
    assert.equal(calls.length, firstCallCount);
  } finally {
    release.resolve();
    await Promise.all([observing, acting]);
  }
});

const startedInstance = '123:original';
const replacementInstance = '124:replacement';
const owningTurn = { sessionId: 'session-1', turnId: 'turn-1' };

function mockLifecycle(initialInstance = '') {
  const desktop: {
    instance: string;
    starts: number;
    quitTokens: string[];
    start: () => void | Promise<void>;
    beforeQuit: () => void;
  } = {
    instance: initialInstance,
    starts: 0,
    quitTokens: [],
    start() {
      desktop.instance = startedInstance;
    },
    beforeQuit() {},
  };
  const tools = createVoiceOverTools({
    platform: 'darwin',
    async startVoiceOver() {
      desktop.starts++;
      await desktop.start();
    },
    async runScript(script, args) {
      if (script === 'observe.applescript') {
        const [operation, expectedInstance] = args;
        if (operation === 'instance') {
          return desktop.instance;
        }

        if (operation === 'status') {
          return desktop.instance ? 'on' : 'off';
        }

        if (operation === 'quit' && expectedInstance) {
          desktop.quitTokens.push(expectedInstance);
          desktop.beforeQuit();
          if (desktop.instance !== expectedInstance) {
            return 'changed';
          }
          desktop.instance = '';

          return 'stopped';
        }
      }
      throw new Error(`Unexpected lifecycle script call: ${script} ${args.join(' ')}`);
    },
  });

  return { desktop, tools };
}

test('start reuses pre-existing VoiceOver and stop and cleanup leave it running', async () => {
  const { desktop, tools } = mockLifecycle(replacementInstance);

  const started = await tools.voiceover_start.run({}, options);
  assert.equal(started.outcome, 'already-running');
  assert.equal(started.voiceOverRunning, true);
  const stopped = await tools.voiceover_stop.run({}, options);
  assert.equal(stopped.outcome, 'not-owned');
  assert.equal(stopped.voiceOverRunning, true);
  assert.equal((await tools.voiceover_stop.run({}, options)).outcome, 'not-owned');
  await tools.cleanup();

  assert.equal(desktop.instance, replacementInstance);
  assert.equal(desktop.starts, 0);
  assert.deepEqual(desktop.quitTokens, []);
});

test('repeated start retains ownership and stop restores the original off state once', async () => {
  const { desktop, tools } = mockLifecycle();

  const started = await tools.voiceover_start.run({}, options);
  assert.equal(started.outcome, 'started');
  assert.equal(started.voiceOverRunning, true);
  assert.equal((await tools.voiceover_start.run({}, options)).outcome, 'already-running');
  const stopped = await tools.voiceover_stop.run({}, options);
  assert.equal(stopped.outcome, 'stopped');
  assert.equal(stopped.voiceOverRunning, false);
  assert.equal((await tools.voiceover_stop.run({}, options)).outcome, 'not-owned');

  assert.equal(desktop.starts, 1);
  assert.equal(desktop.instance, '');
  assert.deepEqual(desktop.quitTokens, [startedInstance]);
});

test('stop releases ownership when VoiceOver has been replaced since start', async () => {
  const { desktop, tools } = mockLifecycle();
  assert.equal((await tools.voiceover_start.run({}, options)).outcome, 'started');
  desktop.instance = replacementInstance;

  const stopped = await tools.voiceover_stop.run({}, options);

  assert.equal(stopped.outcome, 'not-owned');
  assert.equal(stopped.voiceOverRunning, true);
  await tools.cleanup();
  assert.equal(desktop.instance, replacementInstance);
  assert.deepEqual(desktop.quitTokens, []);
});

test('a replacement during guarded quit is preserved and never retried', async () => {
  const { desktop, tools } = mockLifecycle();
  assert.equal((await tools.voiceover_start.run({}, options)).outcome, 'started');
  desktop.beforeQuit = () => {
    desktop.instance = replacementInstance;
  };

  assert.equal((await tools.voiceover_stop.run({}, options)).outcome, 'not-owned');
  assert.equal((await tools.voiceover_stop.run({}, options)).outcome, 'not-owned');
  await tools.cleanup();

  assert.equal(desktop.instance, replacementInstance);
  assert.deepEqual(desktop.quitTokens, [startedInstance]);
});

test('a failed start grants no ownership over a later VoiceOver process', async () => {
  const { desktop, tools } = mockLifecycle();
  desktop.start = () => {
    throw new Error('VoiceOver did not start');
  };

  assert.equal((await tools.voiceover_start.run({}, options)).outcome, 'blocked');
  desktop.instance = replacementInstance;
  assert.equal((await tools.voiceover_stop.run({}, options)).outcome, 'not-owned');
  await tools.cleanup();

  assert.equal(desktop.instance, replacementInstance);
  assert.deepEqual(desktop.quitTokens, []);
});

test('cleanup restores off for an owned instance and can run twice', async () => {
  const { desktop, tools } = mockLifecycle();
  assert.equal((await tools.voiceover_start.run({}, options)).outcome, 'started');

  await tools.cleanup();
  await tools.cleanup();

  assert.equal(desktop.instance, '');
  assert.deepEqual(desktop.quitTokens, [startedInstance]);
});

test('cleanup waits for a launch in progress and restores the original off state', {
  timeout: 5000,
}, async () => {
  const { desktop, tools } = mockLifecycle();
  const launchEntered = Promise.withResolvers<void>();
  const completeLaunch = Promise.withResolvers<void>();
  desktop.start = async () => {
    launchEntered.resolve();
    await completeLaunch.promise;
    desktop.instance = startedInstance;
  };

  const starting = tools.voiceover_start.run({}, options);
  await launchEntered.promise;
  const cleaning = tools.cleanup();
  completeLaunch.resolve();

  assert.equal((await starting).outcome, 'started');
  await cleaning;
  assert.equal(desktop.instance, '');
  assert.deepEqual(desktop.quitTokens, [startedInstance]);
});

test('Interrupt checks both turn IDs and allows a later run on the same connection', async () => {
  const { desktop, tools } = mockLifecycle();
  await tools.voiceover_start.run({}, { ...options, turn: owningTurn });
  assert.equal(tools.interrupt({ ...owningTurn, sessionId: 'session-2' }), undefined);
  assert.equal(tools.interrupt({ ...owningTurn, turnId: 'turn-2' }), undefined);
  assert.equal(desktop.instance, startedInstance);
  const cleaning = tools.interrupt(owningTurn);
  assert.ok(cleaning);
  assert.equal(tools.interrupt(owningTurn), undefined);
  assert.equal((await cleaning).outcome, 'stopped');
  assert.deepEqual(desktop.quitTokens, [startedInstance]);
  assert.equal(
    (await tools.voiceover_start.run({}, { ...options, turn: { ...owningTurn, turnId: 'turn-2' } }))
      .outcome,
    'started',
  );
  await tools.cleanup();
});

test('Interrupt preserves pre-existing and replacement VoiceOver instances', async () => {
  const existing = mockLifecycle(replacementInstance);
  await existing.tools.voiceover_start.run({}, { ...options, turn: owningTurn });
  assert.equal(existing.tools.interrupt(owningTurn), undefined);
  assert.equal(existing.desktop.instance, replacementInstance);

  const replaced = mockLifecycle();
  await replaced.tools.voiceover_start.run({}, { ...options, turn: owningTurn });
  replaced.desktop.instance = replacementInstance;
  assert.equal((await replaced.tools.interrupt(owningTurn))?.outcome, 'not-owned');
  assert.equal(replaced.desktop.instance, replacementInstance);
  assert.deepEqual(replaced.desktop.quitTokens, []);
});

test('Interrupt queues cleanup during a cancelled launch and shares it with transport cleanup', async () => {
  const { desktop, tools } = mockLifecycle();
  const launchEntered = Promise.withResolvers<void>();
  const completeLaunch = Promise.withResolvers<void>();
  const controller = new AbortController();
  desktop.start = async () => {
    launchEntered.resolve();
    await completeLaunch.promise;
    desktop.instance = startedInstance;
  };

  const starting = tools.voiceover_start.run({}, { signal: controller.signal, turn: owningTurn });
  await launchEntered.promise;
  controller.abort();
  const cleaning = tools.interrupt(owningTurn);
  assert.ok(cleaning);
  assert.deepEqual(desktop.quitTokens, []);
  const disconnecting = tools.cleanup();
  completeLaunch.resolve();
  assert.equal((await starting).outcome, 'started');
  assert.equal((await cleaning).outcome, 'stopped');
  await disconnecting;
  assert.deepEqual(desktop.quitTokens, [startedInstance]);
});
