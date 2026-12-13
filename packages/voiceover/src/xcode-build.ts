import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';

export const scheme = 'VoiceOverRunner';
export const configuration = 'Debug';
export const destination = 'platform=macOS,arch=arm64';

const testProduct = 'AccessLint Test';
const testBundle = 'AccessLint Test Runner.xctest';
const runner = `${testProduct}-Runner`;
const runnerContents = `Build/Products/${configuration}/${runner}.app/Contents`;
const testContents = `${runnerContents}/PlugIns/${testBundle}/Contents`;
const completeFile = 'complete.json';
const observer = 'Build/Products/voiceover-observer';
const productFiles = [
  observer,
  `${runnerContents}/Info.plist`,
  `${runnerContents}/MacOS/${runner}`,
  `${runnerContents}/_CodeSignature/CodeResources`,
  `${testContents}/Info.plist`,
  `${testContents}/MacOS/${testProduct}`,
  `${testContents}/Resources/VoiceOverBundleIdentifier.plist`,
  `${testContents}/_CodeSignature/CodeResources`,
];

export interface XcodeBuildIdentity {
  developerDir: string;
  version: string;
  macOS: string;
  toolchain: readonly string[];
  sdk: readonly string[];
  destination: string;
}

export function xcodeBuildKey(native: string, identity: XcodeBuildIdentity): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(['build-for-testing', observer, scheme, configuration, identity]));

  const inputs = fs
    .readdirSync(native, { recursive: true, encoding: 'utf8' })
    .filter(
      (file) =>
        /\.(swift|pbxproj|xcscheme|xctestplan|plist|entitlements|xcconfig)$/.test(file) &&
        !file.split(path.sep).includes('xcuserdata'),
    )
    .sort();

  for (const file of inputs) {
    const digest = createHash('sha256')
      .update(fs.readFileSync(path.join(native, file)))
      .digest('hex');
    hash.update(JSON.stringify([file, digest]));
  }

  return hash.digest('hex');
}

function artifacts(derivedData: string) {
  const productDirectory = path.join(derivedData, 'Build', 'Products');
  if (!fs.statSync(productDirectory, { throwIfNoEntry: false })?.isDirectory()) {
    return;
  }

  const manifests = fs
    .readdirSync(productDirectory)
    .filter((file) => file.startsWith(`${scheme}_`) && path.extname(file) === '.xctestrun');
  const [manifest] = manifests;
  if (manifest === undefined || manifests.length !== 1) {
    return;
  }

  const xctestrun = path.join('Build', 'Products', manifest);
  const fingerprint = createHash('sha256');

  for (const file of [xctestrun, ...productFiles]) {
    const absolute = path.join(derivedData, file);
    const stat = fs.statSync(absolute, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size) {
      return;
    }
    const digest = createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
    fingerprint.update(JSON.stringify([file, stat.mode, digest]));
  }

  return { xctestrun, fingerprint: fingerprint.digest('hex') };
}

export function observerPath(derivedData: string) {
  return path.join(derivedData, observer);
}

async function buildObserver(derivedData: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const native = path.join(__dirname, '..', 'native');
  const compilation = promisify(execFile)(
    '/usr/bin/xcrun',
    [
      'swiftc',
      '-target',
      'arm64-apple-macos27',
      '-swift-version',
      '6',
      '-parse-as-library',
      path.join(native, 'VoiceOverAppleEvents.swift'),
      path.join(native, 'VoiceOverDesktop.swift'),
      path.join(native, 'VoiceOverRotor.swift'),
      path.join(native, 'ObserveVoiceOver.swift'),
      '-o',
      observerPath(derivedData),
    ],
    { env, signal, timeout: 60_000 },
  );
  const exited = new Promise<void>((resolve) => {
    compilation.child.once('close', resolve);
  });
  try {
    await compilation;
  } finally {
    await exited;
  }
}

// Sessions hold the desktop lease across both the build and test processes.
export async function ensureXCTestProducts(
  {
    derivedData,
    env,
    signal,
  }: { derivedData: string; env: NodeJS.ProcessEnv; signal?: AbortSignal },
  build: () => Promise<void>,
) {
  const complete = path.join(derivedData, completeFile);
  if (fs.statSync(complete, { throwIfNoEntry: false })?.isFile()) {
    const existing = artifacts(derivedData);
    if (existing && fs.readFileSync(complete, 'utf8') === JSON.stringify(existing)) {
      return path.join(derivedData, existing.xctestrun);
    }
  }

  fs.rmSync(derivedData, { recursive: true, force: true });
  fs.mkdirSync(derivedData, { recursive: true, mode: 0o700 });
  await build();
  await buildObserver(derivedData, env, signal);

  const built = artifacts(derivedData);
  if (!built) {
    throw new Error('Xcode did not produce a complete VoiceOver runner and .xctestrun.');
  }

  const temporary = complete + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(built), { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, complete);

  return path.join(derivedData, built.xctestrun);
}
