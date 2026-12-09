import { spawn } from 'node:child_process';
import { join } from 'node:path';
import {
  type Observation,
  sampleSchema,
  type voiceOverActionInput,
  type VoiceOverWindow,
} from '@accesslint/voiceover-protocol';
import type { z } from 'zod';

const inputScript = join(__dirname, '../native/send-key.applescript');
const voiceOverObserver = join(__dirname, 'voiceover-observer');
const maxOutput = 256 * 1024;

type Options = { signal?: AbortSignal };
type KeyInput = Pick<z.infer<typeof voiceOverActionInput>, 'action' | 'text'>;

async function runNative(
  executable: string,
  args: string[],
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();

  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      signal,
    });
    let stdout = '';
    let stderr = '';
    let failure: Error | undefined;

    function terminate(message: string) {
      failure ??= new Error(message);
      child.kill('SIGKILL');
    }

    const timeout = setTimeout(() => terminate('The macOS helper timed out.'), 5000);

    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (stdout.length + chunk.length <= maxOutput) {
        stdout += chunk;
      } else {
        terminate('The macOS helper returned too much output.');
      }
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length + chunk.length <= maxOutput) {
        stderr += chunk;
      } else {
        terminate('The macOS helper returned too much error output.');
      }
    });

    child.on('error', (error) => {
      failure ??= error;
    });
    child.once('close', (code) => {
      clearTimeout(timeout);
      if (failure) {
        reject(failure);
      } else if (code !== 0) {
        reject(Object.assign(new Error('The macOS helper failed.'), { code, stderr }));
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

export async function checkTarget(
  { bundleId, windowTitle, processId }: VoiceOverWindow,
  { signal }: Options = {},
): Promise<void> {
  const output = await runNative(
    '/usr/bin/osascript',
    [inputScript, 'target', bundleId, windowTitle, String(processId)],
    signal,
  );
  if (Number(output) !== processId) {
    throw new Error('The foreground application process changed.');
  }
}

export async function sendKey(
  { bundleId, windowTitle, processId }: VoiceOverWindow,
  { action, text }: KeyInput,
  { signal }: Options = {},
): Promise<void> {
  const args = [inputScript, action, bundleId, windowTitle];
  if (action === 'type-test-text' && text !== undefined) {
    args.push(text);
  }
  args.push(String(processId));
  await runNative('/usr/bin/osascript', args, signal);
}

export async function sample({ signal }: Options = {}): Promise<Observation> {
  const output = await runNative(voiceOverObserver, [], signal);
  const timeMs = Date.now();

  return { timeMs, ...sampleSchema.parse(JSON.parse(output)) };
}
