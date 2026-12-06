export type { VoiceOverDesktopCommand } from './desktop-actions';
export {
  getVoiceOverLockStatus,
  recoverVoiceOverLock,
  type VoiceOverCleanup,
  type VoiceOverLockStatus,
} from './desktop-lock';
export {
  openVoiceOver,
  withVoiceOver,
  VoiceOverCommandError,
  VoiceOverStartupError,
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
} from './voiceover';
