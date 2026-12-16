import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

export const service = resolve(import.meta.dirname, '..');
export const root = resolve(service, '../..');
export const sdk = join(root, 'packages/voiceover');
export const observerPath = 'native/darwin-arm64/AccessLint VoiceOver Observer.app';

export class UsageError extends Error {}

export function parseOptions<const Options extends ParseArgsOptionsConfig>(
  args: string[],
  options: Options,
) {
  try {
    const parsed = parseArgs({
      args,
      strict: true,
      allowPositionals: true,
      tokens: true,
      options,
    });
    const seen = new Set<string>();
    for (const token of parsed.tokens) {
      if (token.kind === 'option') {
        if (seen.has(token.name)) {
          throw new UsageError(`Specify --${token.name} only once.`);
        }
        seen.add(token.name);
      }
    }

    return parsed;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

export function requireMac() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    throw new Error('Build the Screen Reader Lab runtime on an Apple silicon Mac.');
  }
}

export function reportFailure(error: unknown, usage: string) {
  console.error(error instanceof Error ? error.message : String(error));
  if (error instanceof UsageError) {
    console.error(usage);
    process.exitCode = 2;
  } else {
    process.exitCode = 1;
  }
}

export function sha256(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function verifyObserver(path: string, release: boolean) {
  const executable = join(path, 'Contents/MacOS/voiceover-observer');
  const entry = statSync(executable, { throwIfNoEntry: false });
  if (!entry?.isFile() || !(entry.mode & 0o111)) {
    throw new Error(
      `Missing observer executable in ${path}. Supply a built observer app with --observer.`,
    );
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', path]);
  if (release) {
    execFileSync('/usr/bin/xcrun', ['stapler', 'validate', path], { stdio: ['ignore', 2, 2] });
  }
}

export async function checkArchive(
  name: 'desktop' | 'hosted',
  args: string[],
  check: (archive: string) => void | Promise<void>,
) {
  const usage = `Usage: node check-${name}.ts ARCHIVE.zip`;
  try {
    const { values, positionals } = parseOptions(args, { help: { type: 'boolean', short: 'h' } });
    if (values.help && !positionals.length) {
      console.log(usage);

      return;
    }

    if (!positionals[0] || positionals.length !== 1 || values.help) {
      throw new UsageError('Provide exactly one runtime ZIP.');
    }
    requireMac();
    await check(resolve(positionals[0]));
  } catch (error) {
    reportFailure(error, usage);
  }
}
