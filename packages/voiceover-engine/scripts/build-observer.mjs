import { execFileSync } from 'node:child_process';

if (process.platform === 'darwin' && process.arch === 'arm64') {
  execFileSync(
    '/usr/bin/xcrun',
    [
      'swiftc',
      '-target',
      'arm64-apple-macos27',
      '-swift-version',
      '6',
      '-parse-as-library',
      'native/VoiceOverAppleEvents.swift',
      'native/ObserveVoiceOver.swift',
      '-o',
      'lib/voiceover-observer',
    ],
    { stdio: 'inherit' },
  );
}
