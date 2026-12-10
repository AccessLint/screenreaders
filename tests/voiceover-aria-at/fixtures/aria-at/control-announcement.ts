import type { CursorSample } from './announcement.js';

const spokenRoles = {
  button: /\b(?:(?<!\b(?:radio|switch)\s+)button|disclosure\s+triangle)\b/i,
  checkbox: /\b(?:check|tick)\s*box\b/i,
  combobox: /\bcombo\s*box\b/i,
  link: /\blink\b/i,
  listbox: /\blist\s*box\b/i,
  menuitem: /\bmenu\s+item\b/i,
  radio: /\bradio\s+button\b/i,
  slider: /\bslider\b/i,
  switch: /\bswitch(?:\s+button)?\b/i,
  tab: /\btab\b(?!\s+(?:list|panel)\b)/i,
  textbox: /\b(?:edit\s+text|text\s*(?:field|box))\b/i,
};

const spokenStates = {
  checked: /\b(?:checked|ticked)\b/i,
  'not checked': /\b(?:not\s+(?:checked|ticked)|unchecked|unticked)\b/i,
  mixed: /\b(?:mixed|partially\s+(?:checked|ticked|pressed))\b/i,
  selected: /\bselected\b/i,
  'not selected': /\b(?:not\s+selected|unselected|deselected)\b/i,
  pressed: /\bpressed\b/i,
  'not pressed': /\b(?:not\s+pressed|unpressed)\b/i,
  on: /(?:^|[,.;])\s*on\s*(?=$|[,.;])/i,
  off: /(?:^|[,.;])\s*off\s*(?=$|[,.;])/i,
  expanded: /\bexpanded\b/i,
  collapsed: /\bcollapsed\b/i,
  disabled: /\b(?:disabled|dimmed)\b/i,
  enabled: /\benabled\b/i,
  required: /\brequired\b/i,
  optional: /\b(?:optional|not\s+required)\b/i,
  'read only': /\bread[\s-]+only\b/i,
  invalid: /\binvalid\b/i,
};

export type ControlRole = keyof typeof spokenRoles;
export type ControlState = keyof typeof spokenStates;

type Control = {
  name: string;
  role: ControlRole;
};

const conflictingStates: Partial<Record<ControlState, readonly ControlState[]>> = {
  checked: ['not checked', 'mixed'],
  'not checked': ['mixed'],
  pressed: ['not pressed', 'mixed'],
  'not pressed': ['mixed'],
  selected: ['not selected'],
  on: ['off'],
  off: ['on'],
  required: ['optional'],
};

export function announcesControl(
  { phrase }: CursorSample,
  { name, role, states = [] }: Control & { states?: readonly ControlState[] },
) {
  if (!name || !phrase.includes(name)) {
    return false;
  }

  const details = phrase.replace(name, ' ');
  const spokenRole = spokenRoles[role];

  if (!spokenRole.test(details)) {
    return false;
  }

  const stateDetails = details.replace(spokenRole, ' ');

  return states.every((state) => announcesState(stateDetails, state));
}

export function announcesControlStateChange(
  { phrase, voiceOverCursor }: CursorSample,
  baseline: CursorSample | undefined,
  { name, role, state }: Control & { state: ControlState },
) {
  if (!name || !voiceOverCursor.includes(name) || phrase === baseline?.phrase) {
    return false;
  }

  const spokenRole = spokenRoles[role];
  const details = spokenRole.test(phrase)
    ? phrase.replace(name, ' ').replace(spokenRole, ' ')
    : phrase;

  return announcesState(details, state);
}

function announcesState(phrase: string, state: ControlState) {
  return (
    spokenStates[state].test(phrase) &&
    !conflictingStates[state]?.some((conflict) => spokenStates[conflict].test(phrase))
  );
}
