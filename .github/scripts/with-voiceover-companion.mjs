import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { startCompanion } from '../../packages/voiceover-engine/lib/companion-server.js';

const [command, ...args] = process.argv.slice(2);
if (!command) {
  throw new Error('Pass the example command to run with VoiceOver.');
}

// The hosted runner owns this companion and its short-lived SDK grant.
const companion = await startCompanion((event) => {
  if ('status' in event) {
    console.log(event.status);
  }
});

try {
  const child = spawn(command, args, {
    env: { ...process.env, ACCESSLINT_VOICEOVER_COMPANION: companion.authorize() },
    stdio: 'inherit',
  });
  const [code, signal] = await once(child, 'exit');
  if (signal) {
    throw new Error(`The VoiceOver example was interrupted by ${signal}.`);
  }

  process.exitCode = code;
} finally {
  await companion.shutdown();
}
