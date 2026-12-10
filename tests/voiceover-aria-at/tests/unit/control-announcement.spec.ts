import { expect, test } from '@playwright/test';
import type { CursorSample } from '../../fixtures/aria-at/announcement.js';
import {
  announcesControl,
  announcesControlStateChange,
  type ControlRole,
  type ControlState,
} from '../../fixtures/aria-at/control-announcement.js';

function sample(phrase: string, control = phrase): CursorSample {
  return { timeMs: 0, phrase, voiceOverCursor: control, keyboardCursor: control };
}

const announcements: {
  name: string;
  role: ControlRole;
  states?: ControlState[];
  phrase: string;
}[] = [
  { name: 'Email', role: 'radio', states: ['selected'], phrase: 'Email, selected, radio button' },
  { name: 'Lights', role: 'switch', states: ['on'], phrase: 'Lights switch on' },
  { name: 'Sounds', role: 'switch', states: ['off'], phrase: 'Sounds, off, switch button' },
  { name: 'Mute', role: 'button', states: ['pressed'], phrase: 'Mute, pressed, toggle button' },
  {
    name: 'Italic',
    role: 'button',
    states: ['mixed'],
    phrase: 'Italic, partially pressed, button',
  },
  {
    name: 'Details',
    role: 'button',
    states: ['collapsed'],
    phrase: 'Details, collapsed, disclosure triangle',
  },
  {
    name: 'Country',
    role: 'combobox',
    states: ['expanded', 'required'],
    phrase: 'Country, expanded, required, combo box',
  },
  { name: 'Help', role: 'link', phrase: 'Help, link' },
  { name: 'Cities', role: 'listbox', phrase: 'Cities, list box' },
  { name: 'Copy', role: 'menuitem', states: ['disabled'], phrase: 'Copy, dimmed, menu item' },
  { name: 'Volume', role: 'slider', states: ['enabled'], phrase: 'Volume, enabled, slider' },
  {
    name: 'Activity',
    role: 'tab',
    states: ['not selected'],
    phrase: 'Activity, unselected, tab, 2 of 3',
  },
  {
    name: 'Account number',
    role: 'textbox',
    states: ['read only'],
    phrase: 'Account number, read-only, edit text',
  },
  {
    name: 'Postal code',
    role: 'textbox',
    states: ['optional', 'invalid'],
    phrase: 'Postal code, not required, invalid data, text field',
  },
];

for (const { name, role, states, phrase } of announcements) {
  test(`matches the ${name} ${role} announcement`, () => {
    expect(announcesControl(sample(phrase), { name, role, states })).toBe(true);
  });
}

test('requires the requested name, role, and each state', () => {
  const focus = sample('Email, selected, radio button');

  expect(announcesControl(focus, { name: 'Phone', role: 'radio', states: ['selected'] })).toBe(
    false,
  );
  expect(announcesControl(focus, { name: 'Email', role: 'button' })).toBe(false);
  expect(
    announcesControl(focus, { name: 'Email', role: 'radio', states: ['selected', 'disabled'] }),
  ).toBe(false);
});

test('distinguishes negative and mixed states from affirmative ones', () => {
  const toggle = { name: 'Mute', role: 'button' } as const;
  const notPressed = sample('Mute, not pressed, toggle button');
  const mixed = sample('Mute, partially pressed, toggle button');

  expect(announcesControl(notPressed, { ...toggle, states: ['not pressed'] })).toBe(true);
  expect(announcesControl(notPressed, { ...toggle, states: ['pressed'] })).toBe(false);
  expect(announcesControl(mixed, { ...toggle, states: ['pressed'] })).toBe(false);
  expect(
    announcesControl(sample('Overview, not selected, tab'), {
      name: 'Overview',
      role: 'tab',
      states: ['selected'],
    }),
  ).toBe(false);
});

test('requires the switch state to be spoken', () => {
  const focus = sample('Lights, switch. To turn on the lights, press Space.');

  expect(announcesControl(focus, { name: 'Lights', role: 'switch', states: ['on'] })).toBe(false);
});

test('matches a short state change and rejects stale speech or another cursor', () => {
  const expected = { name: 'Lights', role: 'switch', state: 'on' } as const;
  const before = sample('Lights, off, switch', 'Lights');
  const after = sample('On', 'Lights');

  expect(announcesControlStateChange(after, before, expected)).toBe(true);
  expect(announcesControlStateChange(after, after, expected)).toBe(false);
  expect(announcesControlStateChange(sample('On', 'Sounds'), before, expected)).toBe(false);
});

test('reads states independently of the label in a full state-change announcement', () => {
  const expected = { name: 'Collapsed sections', role: 'button', state: 'expanded' } as const;
  const before = sample('Collapsed sections, collapsed, button', expected.name);
  const after = sample('Collapsed sections, expanded, button', expected.name);

  expect(announcesControlStateChange(after, before, expected)).toBe(true);
  expect(announcesControlStateChange(after, before, { ...expected, state: 'collapsed' })).toBe(
    false,
  );
});
