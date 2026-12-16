import { parseArgs } from 'node:util';
import { errorMessage } from './session';
import { getVoiceOverLockStatus, recoverVoiceOverLock, runIdSchema } from './desktop-lock';

const usage = 'Usage: voiceover-diagnostics status | recover RUN_ID';
const help = {
  status: `Inspect the desktop lock and print its state as JSON.
Example: voiceover-diagnostics status`,
  recover: `Once the test has stopped, use the run ID from status to archive a recoverable lock.
Example: voiceover-diagnostics recover run-Abc123`,
};

type Request =
  | { kind: 'status' }
  | { kind: 'recover'; runId: string }
  | { kind: 'help'; command?: keyof typeof help }
  | { kind: 'version' }
  | { kind: 'usage'; message?: string };

function parseRequest(args: string[]): Request {
  const command = args[0];
  const operation = command === 'status' || command === 'recover' ? command : undefined;
  try {
    const { values, tokens, positionals } = parseArgs({
      args: operation ? args.slice(1) : args,
      options: { help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' } },
      strict: true,
      allowPositionals: true,
      tokens: true,
    });
    if (values.help && tokens.length === 1) {
      return { kind: 'help', command: operation };
    }

    if (!operation && values.version && tokens.length === 1) {
      return { kind: 'version' };
    }

    if (operation === 'status' && !tokens.length) {
      return { kind: 'status' };
    }

    if (operation === 'recover') {
      const runId = runIdSchema.safeParse(positionals[0]);
      if (tokens.length === 1 && runId.success) {
        return { kind: 'recover', runId: runId.data };
      }

      return {
        kind: 'usage',
        message: 'recover requires one run ID from voiceover-diagnostics status.',
      };
    }
  } catch (error) {
    return {
      kind: 'usage',
      message: `${operation ?? 'voiceover-diagnostics'}: ${errorMessage(error)}`,
    };
  }

  return { kind: 'usage' };
}

export function diagnostics(args: string[]) {
  const request = parseRequest(args);
  switch (request.kind) {
    case 'usage':
      console.error(request.message ? `${request.message}\n${usage}` : usage);

      return 2;
    case 'help':
      console.log(usage);
      console.log('Run on the same Mac and user account as the VoiceOver test.\n');
      console.log(request.command ? help[request.command] : Object.values(help).join('\n\n'));
      if (!request.command) {
        console.log('\n  -h, --help   Show help\n  --version    Print the SDK version');
      }

      return 0;
    case 'version':
      console.log(`voiceover-diagnostics ${require('../package.json').version}`);

      return 0;
  }

  try {
    const result =
      request.kind === 'status' ? getVoiceOverLockStatus() : recoverVoiceOverLock(request.runId);
    console.log(JSON.stringify(result, null, 2));

    return 0;
  } catch (error) {
    console.error(`voiceover-diagnostics ${request.kind}: ${errorMessage(error)}`);

    return 1;
  }
}
