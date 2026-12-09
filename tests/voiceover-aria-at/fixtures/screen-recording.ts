import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import type { TestInfo } from '@playwright/test';

export async function withScreenRecording(testInfo: TestInfo, use: () => Promise<void>) {
  const executable = process.env.ARIA_AT_SCREEN_RECORDER;
  if (!executable) {
    await use();

    return;
  }

  console.log('Safari and VoiceOver ready for screen recording');
  const movie = testInfo.outputPath('safari-voiceover.mov');
  const recorder = spawn(executable, [movie], { stdio: ['pipe', 'pipe', 'inherit'] });
  const completion = once(recorder, 'close').then(
    ([code, signal]) => (code === 0 ? undefined : `Screen recorder exited (${signal ?? code}).`),
    (error: Error) => error.message,
  );
  const lines = createInterface({ input: recorder.stdout });
  const ready = new Promise<void>((resolve) => {
    lines.on('line', (line) => {
      console.log(line);
      if (line === 'ScreenCaptureKit recording ready') {
        resolve();
      }
    });
  });

  try {
    const startupError = await Promise.race([
      ready,
      completion.then((error) => error ?? 'Screen recorder exited before recording was ready.'),
      delay(15_000, 'Timed out starting screen recording.', { ref: false }),
    ]);

    if (startupError) {
      throw new Error(startupError);
    }

    const [testResult] = await Promise.allSettled([use()]);
    recorder.stdin.end();
    const stopError = await Promise.race([
      completion,
      delay(15_000, 'Timed out finalizing screen recording.', { ref: false }),
    ]);

    if (!stopError) {
      await testInfo.attach('Safari and VoiceOver recording', {
        path: movie,
        contentType: 'video/quicktime',
      });
    }

    if (testResult.status === 'rejected') {
      throw testResult.reason;
    }

    if (stopError) {
      throw new Error(stopError);
    }
  } finally {
    lines.close();
    if (recorder.exitCode === null && recorder.signalCode === null) {
      recorder.kill();
    }
  }
}
