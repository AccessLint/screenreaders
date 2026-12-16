import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { testUrlSchema } from '../src/config.js';
import { createSessionServer, result } from '../src/mcp-server.js';
import { serveSession } from '../src/stdio.js';
import manifest from '../package.json' with { type: 'json' };

function parseLauncher(args: string[]) {
  try {
    const { positionals, tokens } = parseArgs({
      args,
      strict: true,
      tokens: true,
      allowPositionals: true,
    });
    if (positionals.length === 1 && tokens.at(-1)?.kind === 'positional') {
      return positionals[0];
    }
  } catch {
    return undefined;
  }
}

let guest: Client | undefined;
let ready: Promise<Client> | undefined;

async function connect(script: string) {
  const client = new Client({ name: 'screen-reader-lab', version: '1' });
  guest = client;
  client.onclose = () => {
    if (guest === client) {
      guest = undefined;
      ready = undefined;
    }
  };
  const transport = new StdioClientTransport({
    command: '/bin/bash',
    args: ['--', script, 'mcp'],
    stderr: 'pipe',
  });
  let startupError = '';
  transport.stderr?.on('data', (chunk) => {
    startupError = (startupError + chunk).slice(-2048);
  });
  try {
    await client.connect(transport, { timeout: 190_000 });

    if (client.getServerVersion()?.version !== manifest.version) {
      throw new Error('The guest worker version changed. Run Screen Reader Lab setup again.');
    }

    return client;
  } catch (error) {
    if (guest === client) {
      guest = undefined;
      ready = undefined;
    }
    await client.close();
    if (startupError.trim()) {
      throw new Error(startupError.trim());
    }
    throw error;
  }
}

async function call(name: string, args: Record<string, unknown>, signal: AbortSignal) {
  if (!ready) {
    if (name === 'view' || name === 'preview') {
      return { content: [], _meta: { phase: 'closed', watching: false } };
    }

    return result(
      name === 'command' ? { outcome: 'missing', dispatch: 'not-sent' } : { outcome: 'missing' },
    );
  }
  const client = await ready;
  signal.throwIfAborted();

  return client.callTool({ name: `voiceover_session_${name}`, arguments: args }, { signal });
}

async function run(args: string[]) {
  const launcher = parseLauncher(args);
  if (!launcher) {
    console.error('Usage: tart-mcp LAUNCHER_PATH');
    process.exitCode = 2;

    return;
  }

  await serveSession(
    () =>
      createSessionServer({
        widget: () => readFileSync(join(dirname(launcher), 'session.html'), 'utf8'),
        open(args, signal) {
          if (!testUrlSchema.safeParse(args.url).success) {
            return result({
              outcome: 'blocked',
              reason: 'Supply an HTTP or HTTPS URL without credentials.',
            });
          }
          ready ??= connect(launcher);

          return call('open', args, signal);
        },
        command: (args, signal) => call('command', args, signal),
        status: (args, signal) => call('status', args, signal),
        close: (args, signal) => call('close', args, signal),
        view: (args, signal) => call('view', args, signal),
        preview: (args, signal) => call('preview', args, signal),
      }),
    async () => {
      await guest?.close();
    },
  );
}

void run(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
