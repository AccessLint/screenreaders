import { createInterface } from 'node:readline';
import { startCompanion } from './companion-server';

function describe(message: unknown) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function main() {
  const appBundle = process.argv[2];
  if (!appBundle) {
    throw new Error('The VoiceOver companion worker requires the app bundle path.');
  }

  const host = await startCompanion(appBundle, describe);
  const input = createInterface({ input: process.stdin });
  let shutdown: Promise<void> | undefined;

  function quit() {
    shutdown ??= host.shutdown().finally(() => {
      input.close();
      process.stdin.destroy();
    });
    void shutdown.catch(() => {
      process.exitCode = 1;
    });
  }

  input.on('close', quit);
  process.once('SIGTERM', quit);
  process.stdout.on('error', quit);

  input.on('line', (line) => {
    if (line === 'authorize') {
      describe({ access: host.authorize() });
    } else if (line === 'revoke' || line === 'stop') {
      void host[line]().catch(() => describe({ status: 'Cleanup unverified', active: false }));
    } else if (line === 'quit') {
      quit();
    } else {
      const approval = /^(allow-mcp|decline-mcp) ([a-f0-9]{24})$/.exec(line);
      if (approval?.[2]) {
        host.decideMcp(approval[2], approval[1] === 'allow-mcp');
      }
    }
  });
}

void main().catch(() => {
  describe({ status: 'Companion worker failed to start', active: false });
  process.stdin.destroy();
  process.exitCode = 1;
});
