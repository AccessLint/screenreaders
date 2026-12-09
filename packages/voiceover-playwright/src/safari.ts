import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { withVoiceOver, type VoiceOverApplicationSession } from '@accesslint/voiceover';
import { expect } from '@playwright/test';

const run = promisify(execFile);
const safariBundleId = 'com.apple.Safari';

export async function withSafariApp(
  url: URL,
  windowTitle: string | undefined,
  use: (session: VoiceOverApplicationSession) => Promise<void>,
) {
  expect(await safariProcesses(), 'Quit Safari before using the safariApp fixture.').toEqual([]);
  let safariPid: number | undefined;

  try {
    await run('/usr/bin/open', ['-F', '-b', safariBundleId, url.href]);
    await expect
      .poll(async () => {
        const pids = await safariProcesses();

        if (pids.length === 1) {
          [safariPid] = pids;
        }

        return pids;
      })
      .toHaveLength(1);

    await withVoiceOver({ applicationId: safariBundleId }, async (voiceover) => {
      await expect
        .poll(() => voiceover.window())
        .toMatchObject({
          processId: safariPid,
          ...(windowTitle !== undefined && { windowTitle: expect.stringContaining(windowTitle) }),
        });
      await use(voiceover);
    });
  } finally {
    if (safariPid !== undefined) {
      await closeSafari(safariPid);
    }
  }
}

async function safariProcesses() {
  try {
    const { stdout } = await run('/usr/bin/pgrep', ['-x', 'Safari']);

    return stdout.trim().split(/\s+/).map(Number);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
      return [];
    }

    throw error;
  }
}

async function closeSafari(pid: number) {
  if (!(await safariProcesses()).includes(pid)) {
    return;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error;
    }
  }

  await expect.poll(safariProcesses).not.toContain(pid);
}
