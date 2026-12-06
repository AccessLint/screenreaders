import { createInterface } from 'node:readline';
import { startCompanion } from './companion-server';

function describe(message: unknown) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function main() {
  const host = await startCompanion(describe);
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
    }
  });
}

void main().catch(() => {
  describe({ status: 'Companion worker failed to start', active: false });
  process.stdin.destroy();
  process.exitCode = 1;
});
