import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { ReadVoiceOverSample, RunDesktopInput } from './desktop-actions';

const inputScript = join(__dirname, '../native/send-key.applescript');
const voiceOverObserver = join(__dirname, 'voiceover-observer');
const maxOutput = 256 * 1024;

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

export const runDesktopInput: RunDesktopInput = (args, { signal } = {}) =>
  runNative('/usr/bin/osascript', [inputScript, ...args], signal);

export const readVoiceOverSample: ReadVoiceOverSample = ({ signal } = {}) =>
  runNative(voiceOverObserver, [], signal);
