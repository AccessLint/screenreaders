#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import manifest from '../package.json' with { type: 'json' };
import {
  checkIn,
  defaultFile,
  enroll,
  origin,
  readEnrollment,
  serviceConfig,
} from './enrollment.js';
import { testUrlSchema } from './config.js';
import { serveLocal, verifyObserver } from './local.js';
import { serve, waitForTunnel } from './hosted-service.js';
import {
  UsageError,
  findCommand,
  observerCommands,
  preview,
  renew,
  runWorker,
  workerCommand,
} from './worker-arguments.js';

const enrollment = { type: 'string' } as const;
const commands = [
  workerCommand('setup', '[--preview] [--enrollment PATH]', { preview, enrollment }),
  workerCommand('enroll', '[--rails-url HTTPS_ORIGIN] [--renew] [--enrollment PATH]', {
    'rails-url': { type: 'string' },
    renew,
    enrollment,
  }),
  workerCommand('serve', '[--enrollment PATH]', { enrollment }),
  workerCommand('wait', '[--enrollment PATH]', { enrollment }),
  workerCommand('doctor', '[--enrollment PATH]', { enrollment }),
  workerCommand('stdio', '[--test-url URL]', { 'test-url': { type: 'string' } }),
  ...observerCommands,
];

const descriptions = {
  setup: 'Enable Safari WebDriver, request permissions, pair this Mac and run the worker.',
  enroll:
    'Pair this Mac in Terminal. Disconnect its registration in AccessLint before using --renew.',
  serve: 'Run the hosted worker using a saved enrollment.',
  wait: 'Wait for the enrolled worker’s tunnel to become reachable.',
  doctor: 'Check the tunnel assignment and VoiceOver cursor without requesting permissions.',
  stdio: 'Serve MCP on standard input and output. Supply --test-url to pin one HTTP or HTTPS URL.',
  verify: 'Check the VoiceOver cursor without prompts. Add --preview to check Screen Recording.',
  authorize: 'Request missing permissions. Add --preview to include Screen Recording.',
};

function help(command?: (typeof commands)[number]) {
  const location = 'Run the workspace worker on the test Mac.';
  if (command) {
    return [
      `Usage: ${command.usage}`,
      location,
      descriptions[command.name],
      `Example: voiceover-worker ${command.name}`,
    ].join('\n');
  }

  return [
    location,
    'Usage: voiceover-worker COMMAND [OPTIONS]',
    ...commands.map(({ usage }) => `  ${usage}`),
    'Use -h or --help after a command for an example. Use --version for the worker version.',
  ].join('\n');
}

function isHelp(value?: string) {
  return value === '--help' || value === '-h';
}

function parse([name, ...args]: string[]) {
  if (name === undefined || (isHelp(name) && !args.length)) {
    return { name: 'help', text: help() } as const;
  }

  if (name === '--version' && !args.length) {
    return { name: 'version' } as const;
  }

  const command = findCommand(commands, name);

  if (args.length === 1 && isHelp(args[0])) {
    return { name: 'help', text: help(command) } as const;
  }

  const request = command.parse(args);
  if (
    request.name === 'stdio' &&
    !testUrlSchema.optional().safeParse(request.values['test-url']).success
  ) {
    throw new UsageError(
      `Usage: ${command.usage}\nSupply an HTTP or HTTPS URL without credentials.`,
    );
  }

  if (
    request.name === 'enroll' &&
    !origin.optional().safeParse(request.values['rails-url']).success
  ) {
    throw new UsageError(`Usage: ${command.usage}\nSupply an HTTPS origin without a path.`);
  }

  return request;
}

async function setup(path: string, preview: boolean) {
  if (process.platform !== 'darwin' || process.getuid?.() === 0) {
    throw new Error('Run setup as the signed-in desktop user on the test Mac.');
  }

  console.error('Enabling Safari WebDriver. macOS may request administrator approval.');
  execFileSync('/usr/bin/safaridriver', ['--enable'], { stdio: ['inherit', 2, 2] });
  console.error(
    'Start VoiceOver on this desktop and approve access for AccessLint VoiceOver Observer.',
  );
  await verifyObserver(true, preview);
  await enroll(path);
  console.error('Starting the worker in this terminal. Press Control-C to stop.');
  await serve(path);
}

async function run(command: ReturnType<typeof parse>) {
  switch (command.name) {
    case 'help':
      return console.log(command.text);
    case 'version':
      return console.log(manifest.version);
    case 'setup':
      return setup(command.values.enrollment ?? defaultFile, !!command.values.preview);
    case 'stdio':
      return serveLocal(command.values['test-url']);
    case 'enroll':
      return enroll(command.values.enrollment ?? defaultFile, {
        railsUrl: command.values['rails-url'],
        renew: command.values.renew,
      });
    case 'serve':
      return serve(command.values.enrollment ?? defaultFile);
    case 'wait':
      return waitForTunnel(command.values.enrollment ?? defaultFile);
    case 'doctor': {
      const path = command.values.enrollment ?? defaultFile;
      const reply = await checkIn(readEnrollment(path), {}, AbortSignal.timeout(10_000));
      if (reply.status !== 200) {
        throw new Error('Rails has not assigned this Mac a tunnel.');
      }
      serviceConfig(path, reply.assignment);

      return verifyObserver(false, false);
    }
    case 'verify':
    case 'authorize':
      return verifyObserver(command.name === 'authorize', !!command.values.preview);
  }
}

void runWorker(parse, run);
