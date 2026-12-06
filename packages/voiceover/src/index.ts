export {
  getVoiceOverLockStatus,
  recoverVoiceOverLock,
  type VoiceOverCleanup,
  type VoiceOverLockStatus,
} from './desktop-lock';
export {
  captureVoiceOver,
  openVoiceOver,
  withVoiceOver,
  VoiceOverCommandError,
  VoiceOverStartupError,
  type CaptureVoiceOverOptions,
  type VoiceOverCommand,
  type VoiceOverCommandReceipt,
  type VoiceOverCursorProgress,
  type VoiceOverCursorProgressSource,
  type VoiceOverDirection,
  type VoiceOverSession,
  type VoiceOverSessionStatus,
  type VoiceOverTranscript,
} from './voiceover';
