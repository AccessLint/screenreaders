import { execFile } from 'node:child_process';
import { rm, stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { promisify } from 'node:util';

const run = promisify(execFile);
const recorderTimeout = 15_000;

export async function withScreenRecording(movie: string, use: () => Promise<void>) {
  await rm(movie, { force: true });
  const recording = run('/bin/bash', [
    '-c',
    'exec /usr/bin/script -q /dev/null "$@" < <(/bin/cat)',
    'record-screen',
    '/usr/sbin/screencapture',
    '-x',
    '-v',
    '-D1',
    movie,
  ]);
  const { child } = recording;
  const finished = recording.then(
    () => undefined,
    (error: Error) => error,
  );
  child.stdin?.on('error', () => child.kill('SIGKILL'));

  if (!child.stdout || !(await waitForRecording(child.stdout))) {
    child.kill('SIGKILL');
    child.stdin?.end();
    const error = await finished;
    await rm(movie, { force: true });
    throw new Error('macOS did not start the screen recording.', { cause: error });
  }

  let recordingFailure: Error | undefined;
  try {
    await use();
  } finally {
    const stopTimer = setTimeout(() => child.kill('SIGKILL'), recorderTimeout);
    child.stdin?.end('\n');
    const error = await finished;
    clearTimeout(stopTimer);

    if (error || !(await stat(movie).catch(() => undefined))?.size) {
      await rm(movie, { force: true });
      recordingFailure = new Error('macOS did not save the Playwright screen recording.', {
        cause: error,
      });
    }
  }

  if (recordingFailure) {
    throw recordingFailure;
  }
}

async function waitForRecording(output: Readable) {
  const lines = createInterface({ input: output, signal: AbortSignal.timeout(recorderTimeout) });

  for await (const line of lines) {
    if (line.includes('to stop screen recording')) {
      return true;
    }
  }

  return false;
}
