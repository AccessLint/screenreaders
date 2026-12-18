import { lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  createVoiceOverReservation,
  checkVoiceOverPermissions,
  voiceOverPermissionSchema,
} from '@accesslint/voiceover';
import manifest from '../package.json' with { type: 'json' };
import { PairingError } from './device-grant.js';
import { checkRegistration, defaultFile, enroll, pairHosted } from './enrollment.js';
import { serve, TunnelDnsError, waitForTunnel } from './hosted-service.js';
import { renewWorker, syncWorker } from './worker-sync.js';
import { verifyObserver } from './local.js';
import {
  UsageError,
  findCommand,
  observerCommands,
  preview,
  renew,
  runWorker,
  workerCommand,
} from './worker-arguments.js';

const commands = [
  workerCommand('version', '', {}),
  workerCommand('recover-desktop', '', {}),
  workerCommand('registration', '', {}),
  workerCommand('renew', '--build NUMBER', { build: { type: 'string' } }),
  workerCommand('sync', '--build NUMBER [--resume] [--request NAME]', {
    build: { type: 'string' },
    resume: { type: 'boolean' },
    request: { type: 'string' },
  }),
  workerCommand('permissions', '[--preview] [--request NAME]', {
    preview,
    request: { type: 'string' },
  }),
  workerCommand('enroll', '[--renew]', { renew }),
  workerCommand('pair', '', {}),
  workerCommand('serve', '', {}),
  workerCommand('wait', '', {}),
  ...observerCommands,
];

function parse([name, ...args]: string[]) {
  const command = findCommand(commands, name);
  const request = command.parse(args);
  if (request.name === 'sync' || request.name === 'renew') {
    const { build } = request.values;
    if (!build || !/^[1-9][0-9]{0,14}$/.test(build)) {
      throw new UsageError(`Usage: ${command.usage}`);
    }

    if (request.name === 'renew') {
      return { name: 'renew', build: Number(build) } as const;
    }
    const { resume } = request.values;
    const permission = voiceOverPermissionSchema.optional().safeParse(request.values.request);
    if (!permission.success) {
      throw new UsageError(`Usage: ${command.usage}`);
    }

    return {
      name: 'sync',
      values: { build: Number(build), resume: !!resume, request: permission.data },
    } as const;
  }

  if (request.name !== 'permissions') {
    return request;
  }

  const { preview, request: permission } = request.values;
  const parsed = voiceOverPermissionSchema.optional().safeParse(permission);
  if (!parsed.success) {
    throw new UsageError(
      `Usage: ${command.usage}\nChoose one of ${voiceOverPermissionSchema.options.join(', ')}.`,
    );
  }

  if (parsed.data === 'screen-recording' && !preview) {
    throw new UsageError(`Usage: ${command.usage}\nScreen Recording requires --preview.`);
  }

  return { name: 'permissions', values: { preview, request: parsed.data } } as const;
}

void runWorker(parse, async (command) => {
  switch (command.name) {
    case 'recover-desktop': {
      const directory = dirname(defaultFile);
      if (
        lstatSync(join(directory, '../VoiceOverMCP/desktop/desktop.lease'), {
          throwIfNoEntry: false,
        })
      ) {
        return console.log('busy');
      }

      return console.log(
        createVoiceOverReservation(join(directory, 'desktop')).recoverAfterReboot(),
      );
    }
    case 'registration':
      return console.log((await checkRegistration(defaultFile)).state);
    case 'renew':
      return console.log(await renewWorker(defaultFile, join(__dirname, '../..'), command.build));
    case 'sync':
      return console.log(await syncWorker(defaultFile, join(__dirname, '../..'), command.values));
    case 'permissions':
      return console.log(await checkVoiceOverPermissions(command.values));
    case 'authorize':
    case 'verify':
      return verifyObserver(command.name === 'authorize', !!command.values.preview);
    case 'enroll':
      return enroll(defaultFile, { hosted: true, renew: command.values.renew });
    case 'pair':
      if (!(await pairHosted(defaultFile, (line) => console.log(line)))) {
        process.exitCode = 1;
      }

      return;
    case 'version':
      return console.log(manifest.version);
    case 'serve':
      process.env.VOICEOVER_CLOUDFLARED = join(__dirname, '../bin/cloudflared');

      return serve(defaultFile);
    case 'wait':
      try {
        return await waitForTunnel(defaultFile);
      } catch (error) {
        if (error instanceof TunnelDnsError) {
          process.exitCode = 68;
        } else if (error instanceof PairingError && error.reason === 'revoked') {
          process.exitCode = 77;
        } else {
          throw error;
        }
        console.error(error.message);
      }
  }
});
