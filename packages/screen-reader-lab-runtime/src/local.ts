import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  authorizePreview,
  checkAppleEvents,
  openVoiceOver,
  verifyVoiceOverCursor,
} from '@accesslint/voiceover';
import { createGatewayLeases } from './gateway-leases.js';
import { runStdio } from './stdio.js';

export async function verifyObserver(interactive: boolean, preview: boolean) {
  const signal = AbortSignal.timeout(300_000);

  async function check(
    probe: (options: { prompt: boolean; signal: AbortSignal }) => Promise<unknown>,
    instructions: string,
    openSettings?: () => void,
  ) {
    let prompt = interactive;
    for (;;) {
      try {
        await probe({ prompt, signal });

        return;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 1)) {
          throw error;
        }

        if (!interactive) {
          throw new Error(`${error.message} ${instructions}`);
        }

        if (prompt) {
          console.error(instructions);
          openSettings?.();
          prompt = false;
        }
        await delay(2000, undefined, { signal });
      }
    }
  }

  await check(
    checkAppleEvents,
    'In Privacy & Security, allow AccessLint VoiceOver Observer to control VoiceOver under Automation and grant it Accessibility (Device Control and Data Access).',
  );
  await check(
    verifyVoiceOverCursor,
    'In VoiceOver Utility → General, enable Allow VoiceOver to be controlled with AppleScript.',
    () => execFileSync('/usr/bin/open', ['-b', 'com.apple.VoiceOverUtility']),
  );
  console.log('The observer can read the VoiceOver cursor.');

  if (preview) {
    await check(
      authorizePreview,
      'For live preview, grant AccessLint VoiceOver Observer Screen & System Audio Recording access in Privacy & Security.',
    );
    console.log('The observer has Screen Recording access.');
  }
}

export async function serveLocal(testUrl?: string) {
  const leases = createGatewayLeases(
    join(homedir(), 'Library/Application Support/AccessLint/ScreenReaderLab/desktop'),
    testUrl === undefined ? 'per-session' : new URL(testUrl),
    async (target, { signal }) => {
      try {
        return await openVoiceOver(target, {
          signal,
          navigation: testUrl === undefined ? 'same-site' : 'exact-url',
        });
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        throw error;
      }
    },
  );
  await runStdio(leases);
}
