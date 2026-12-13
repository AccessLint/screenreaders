import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { release: { type: 'boolean' } } });
const native = fileURLToPath(new URL('../native/', import.meta.url));
const destination = join(native, 'darwin-arm64');
const appName = 'AccessLint VoiceOver Observer.app';
const signingIdentity = process.env.VOICEOVER_SIGNING_IDENTITY;
const keychain = process.env.VOICEOVER_SIGNING_KEYCHAIN;
const keychainArgs = keychain ? ['--keychain', keychain] : [];

function developerIdentity() {
  const output = execFileSync(
    '/usr/bin/security',
    ['find-identity', '-v', '-p', 'codesigning', ...(keychain ? [keychain] : [])],
    { encoding: 'utf8' },
  );
  const identities = [...output.matchAll(/([A-F0-9]{40}) "(Developer ID Application: [^"]+)"/gi)];
  const matching = identities.filter(
    ([, fingerprint, name]) =>
      !signingIdentity ||
      signingIdentity === name ||
      signingIdentity.toUpperCase() === fingerprint.toUpperCase(),
  );
  if (matching.length !== 1) {
    throw new Error(
      'Select one valid Developer ID Application certificate with VOICEOVER_SIGNING_IDENTITY (full name or SHA-1 fingerprint).',
    );
  }

  return matching[0][1];
}

function notarize(app, directory) {
  const archive = join(directory, 'observer.zip');
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, archive]);
  const profile = process.env.VOICEOVER_NOTARY_PROFILE || 'accesslint-voiceover';
  const submission = execFileSync(
    '/usr/bin/xcrun',
    [
      'notarytool', 'submit', archive,
      '--keychain-profile', profile, ...keychainArgs,
      '--wait', '--output-format', 'json',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const { status, id } = JSON.parse(submission);
  if (status !== 'Accepted') {
    throw new Error(
      `Apple notarization ${id} returned ${status}. Inspect the submission with xcrun notarytool log.`,
    );
  }

  execFileSync('/usr/bin/xcrun', ['stapler', 'staple', app], { stdio: 'inherit' });
  execFileSync('/usr/bin/xcrun', ['stapler', 'validate', app], { stdio: 'inherit' });
}

const identity = values.release ? developerIdentity() : signingIdentity || '-';
mkdirSync(destination, { recursive: true });
const staging = mkdtempSync(join(destination, 'build-'));
try {
  const app = join(staging, appName);
  const executable = join(app, 'Contents', 'MacOS');
  mkdirSync(executable, { recursive: true });
  execFileSync(
    '/usr/bin/xcrun',
    [
      '--sdk', 'macosx', 'swiftc',
      '-target', 'arm64-apple-macos27.0',
      '-swift-version', '6',
      '-parse-as-library', '-Osize', '-whole-module-optimization',
      ...['VoiceOverAppleEvents.swift', 'VoiceOverDesktop.swift', 'VoiceOverRotor.swift', 'ObserveVoiceOver.swift'].map(
        (file) => join(native, file),
      ),
      '-o', join(executable, 'voiceover-observer'),
    ],
    { stdio: 'inherit' },
  );

  copyFileSync(join(native, 'VoiceOverObserverInfo.plist'), join(app, 'Contents', 'Info.plist'));
  execFileSync(
    '/usr/bin/codesign',
    [
      '--force', '--sign', identity, ...keychainArgs,
      '--options', 'runtime',
      ...(values.release ? ['--timestamp'] : []),
      '--entitlements', join(native, 'VoiceOverObserver.entitlements'),
      app,
    ],
    { stdio: 'inherit' },
  );
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', app], { stdio: 'inherit' });
  if (values.release) {
    notarize(app, staging);
  }

  const installed = join(destination, appName);
  rmSync(installed, { recursive: true, force: true });
  renameSync(app, installed);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
