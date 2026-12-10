import type { VoiceOverDesktopCommand } from '../../voiceover-protocol/src/commands';

export const voiceOverActions = {
  Tab: 'tab',
  'Shift+Tab': 'shift-tab',
  'Left Arrow': 'left',
  'Right Arrow': 'right',
  'Up Arrow': 'up',
  'Down Arrow': 'down',
  Return: 'return',
  Escape: 'escape',
  'VO+Space': 'vo-activate',
  'VO+Left Arrow': 'vo-previous',
  'VO+Right Arrow': 'vo-next',
  'VO+Shift+Down Arrow': 'vo-interact',
  'VO+Shift+Up Arrow': 'vo-stop-interacting',
  'VO+Shift+F4': 'vo-to-keyboard',
  'VO+U': 'vo-rotor',
  'Type test text': 'type-test-text',
} as const satisfies Record<string, Extract<VoiceOverDesktopCommand, { kind: 'act' }>['action']>;

export type VoiceOverActionLabel = keyof typeof voiceOverActions;
