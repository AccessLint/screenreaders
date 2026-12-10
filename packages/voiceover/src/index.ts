export type { VoiceOverDesktopCommand } from '../../voiceover-protocol/src/commands';
export {
  VoiceOverCommandError,
  VoiceOverStartupError,
  type VoiceOverCleanup,
  type VoiceOverCommand,
  type VoiceOverCommandReceipt,
  type VoiceOverCursorProgress,
  type VoiceOverCursorProgressSource,
  type VoiceOverDesktopCommandReceipt,
  type VoiceOverDirection,
  type VoiceOverApplicationSession,
  type VoiceOverSession,
  type VoiceOverSessionStatus,
  type VoiceOverTarget,
  type VoiceOverWindow,
} from '../../voiceover-protocol/src/session';
export { type VoiceOverActionLabel, voiceOverActions } from './actions';
export { openVoiceOver, withVoiceOver } from './voiceover';
