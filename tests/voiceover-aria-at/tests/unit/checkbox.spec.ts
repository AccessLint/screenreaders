import { expect, test } from '@playwright/test';
import type { CursorSample } from '../../fixtures/aria-at/announcement.js';
import {
  announcesCheckbox,
  announcesCheckboxStateChange,
  type CheckboxState,
} from '../../fixtures/aria-at/checkbox.js';
import {
  createSafariScenario,
  type SafariSession,
} from '../../fixtures/aria-at/safari-announcement.js';

function sample(phrase: string, control = phrase): CursorSample {
  return { timeMs: 0, phrase, voiceOverCursor: control, keyboardCursor: control };
}

const announcements: { name: string; spokenState: string; state: CheckboxState }[] = [
  { name: 'Lettuce', spokenState: 'checked', state: 'checked' },
  { name: 'Tomato', spokenState: 'unchecked', state: 'not checked' },
  { name: 'Mustard', spokenState: 'not checked', state: 'not checked' },
  { name: 'Sprouts', spokenState: 'mixed', state: 'mixed' },
  { name: 'All condiments', spokenState: 'partially checked', state: 'mixed' },
];

for (const { name, spokenState, state } of announcements) {
  test(`matches ${name} announced as ${spokenState}`, () => {
    const focus = sample(`${name}, ${spokenState}, check box`);
    const change = sample(spokenState, name);

    expect(announcesCheckbox(name, state)(focus)).toBe(true);
    expect(announcesCheckboxStateChange(name, state)(change)).toBe(true);
  });
}

test('distinguishes checked from unchecked and partially checked', () => {
  const checked = announcesCheckbox('Lettuce', 'checked');

  expect(checked(sample('Lettuce, not checked, checkbox'))).toBe(false);
  expect(checked(sample('Lettuce, partially checked, checkbox'))).toBe(false);
});

test('reads the role and state separately from the control name', () => {
  const name = 'Mixed vegetables checkbox';
  const announcement = sample(`${name}, checked, checkbox`, name);

  expect(announcesCheckbox(name, 'checked')(announcement)).toBe(true);
  expect(announcesCheckbox(name, 'checked')(sample(`${name}, checked`))).toBe(false);
  expect(announcesCheckbox(name, 'mixed')(sample(`${name}, checkbox`))).toBe(false);
  expect(announcesCheckboxStateChange(name, 'checked')(announcement)).toBe(true);
});

test('requires a changed phrase and the expected cursor for a state change', () => {
  const change = sample('checked', 'Tomato, checkbox');

  expect(announcesCheckboxStateChange('Lettuce', 'checked')(change)).toBe(false);
  expect(announcesCheckboxStateChange('Tomato', 'checked')(change, change)).toBe(false);
});

test('reopens the page and replays the checkbox cycle after a later action is interrupted', async () => {
  const events = await runCheckboxCycle({ interruptSecondActivation: true });

  expect(events).toEqual([
    'open',
    'observe',
    'tab',
    'vo-activate',
    'vo-activate',
    'close',
    'open',
    'observe',
    'tab',
    'vo-activate',
    'vo-activate',
    'vo-activate',
    'close',
  ]);
});

test('runs all three activation assertions in one session', async () => {
  const events = await runCheckboxCycle({ interruptSecondActivation: false });

  expect(events).toEqual([
    'open',
    'observe',
    'tab',
    'vo-activate',
    'vo-activate',
    'vo-activate',
    'close',
  ]);
});

async function runCheckboxCycle({
  interruptSecondActivation,
}: {
  interruptSecondActivation: boolean;
}) {
  const events: string[] = [];
  const name = 'All condiments';
  const cycle = ['checked', 'not checked', 'mixed'] as const;
  let opened = 0;
  const safari = createSafariScenario(async (body) => {
    opened++;
    events.push('open');
    let focused = false;
    let activations = 0;
    let current = sample('Navigate forwards from here');
    const session: SafariSession = {
      async run({ command }) {
        const baseline = current;

        if (command.kind === 'observe') {
          events.push('observe');

          return { outcome: 'observed', dispatch: 'sent', observation: baseline };
        }

        events.push(command.action);

        if (command.action === 'tab') {
          expect(focused).toBe(false);
          focused = true;
          current = sample(`${name}, mixed, checkbox`, name);
        } else {
          expect(command.action).toBe('vo-activate');
          expect(focused).toBe(true);
          const state = cycle[activations++];

          expect(state).toBeDefined();
          current =
            interruptSecondActivation && opened === 1 && activations === 2
              ? sample('Automation Running')
              : sample(state ?? '', name);
        }

        return {
          outcome: 'observed',
          dispatch: 'sent',
          actionStatus: 'sent',
          baseline,
          after: current,
          samples: [current],
        };
      },
    };

    try {
      await body(session);
    } finally {
      events.push('close');
    }
  });

  await safari.context(async ({ tabTo, press }) => {
    await tabTo(name);

    for (const state of cycle) {
      await press('VO+Space', announcesCheckboxStateChange(name, state));
    }
  });

  return events;
}
