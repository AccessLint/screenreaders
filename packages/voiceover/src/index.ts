export {
  captureVoiceOver,
  type CaptureVoiceOverOptions,
  type VoiceOverTranscript,
} from './voiceover';
export type { VoiceOverCleanup } from './desktop-runner';
export {
  getVoiceOverLockStatus,
  recoverVoiceOverLock,
  type VoiceOverLockStatus,
} from './desktop-lock';
export {
  attachVoiceOverToWebKit,
  openVoiceOver,
  withWebKitVoiceOver,
  withVoiceOver,
  VoiceOverStartupError,
  type VoiceOverCommand,
  type VoiceOverCommandReceipt,
  type VoiceOverDirection,
  type VoiceOverSession,
  type VoiceOverSessionStatus,
} from './session';
export type { PlaywrightWebKitPage } from './webkit-attachment';
