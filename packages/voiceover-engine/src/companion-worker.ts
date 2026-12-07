import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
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
  const connectedWorkerPath = join(appBundle, 'Contents', 'Resources', 'connected-worker.cjs');
  const requireWorker = createRequire(connectedWorkerPath);
  let connected:
    | {
        load(): Promise<void>;
        pair(): Promise<void>;
        disconnect(): Promise<void>;
        shutdown(): Promise<void>;
      }
    | undefined;
  try {
    const { createConnectedWorker, embeddedSettings } = requireWorker(connectedWorkerPath);
    const settings = embeddedSettings(process.env);
    if (settings) {
      connected = createConnectedWorker({
        stateFile: join(
          homedir(),
          'Library',
          'Application Support',
          'AccessLint',
          'VoiceOver',
          'connected-mac.json',
        ),
        open: host.openHosted,
        report: describe,
        settings,
      });
      describe({ connectionAvailable: true });
      void connected?.load();
    } else {
      describe({ connectedStatus: 'Hosted MCP is not configured for this Mac.' });
    }
  } catch {
    describe({ connectedStatus: 'Hosted MCP configuration is unavailable.' });
  }
  describe({ ready: true });
  const input = createInterface({ input: process.stdin });
  let shutdown: Promise<void> | undefined;

  function quit() {
    shutdown ??= Promise.resolve(connected?.shutdown())
      .finally(host.shutdown)
      .finally(() => {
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
    } else if (line === 'stop') {
      void host.stop().catch(() => describe({ status: 'Cleanup unverified', active: false }));
    } else if (line === 'revoke' || line === 'disconnect-mac') {
      void Promise.all([
        connected?.disconnect(),
        line === 'revoke' ? host.revoke() : host.revokeHosted(),
      ]).catch(() => describe({ status: 'Cleanup unverified', active: false }));
    } else if (line === 'connect-mac') {
      void connected?.pair();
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
  describe({ status: 'Companion failed to start', active: false });
  process.stdin.destroy();
  process.exitCode = 1;
});
