import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const native = new URL('../native/', import.meta.url);
const app = new URL('darwin-arm64/AccessLint VoiceOver Observer.app/', native);
const output = new URL('Contents/MacOS/voiceover-observer', app);
mkdirSync(new URL('./', output), { recursive: true });
execFileSync(
  '/usr/bin/xcrun',
  [
    '--sdk', 'macosx', 'swiftc',
    '-target', 'arm64-apple-macos27.0',
    '-swift-version', '6',
    '-parse-as-library', '-Osize', '-whole-module-optimization',
    ...['VoiceOverAppleEvents.swift', 'VoiceOverDesktop.swift', 'ObserveVoiceOver.swift'].map(
      (file) => fileURLToPath(new URL(file, native)),
    ),
    '-o', fileURLToPath(output),
  ],
  { stdio: 'inherit' },
);

copyFileSync(new URL('VoiceOverObserverInfo.plist', native), new URL('Contents/Info.plist', app));
execFileSync(
  '/usr/bin/codesign',
  [
    '--force', '--sign', process.env.VOICEOVER_SIGNING_IDENTITY || '-',
    '--options', 'runtime',
    '--entitlements', fileURLToPath(new URL('VoiceOverObserver.entitlements', native)),
    fileURLToPath(app),
  ],
  { stdio: 'inherit' },
);
