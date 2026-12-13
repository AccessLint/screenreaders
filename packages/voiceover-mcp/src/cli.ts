#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import {
  authorizePreview,
  checkAppleEvents,
  openVoiceOver,
  verifyVoiceOverCursor,
} from '@accesslint/voiceover';
import { checkIn, defaultFile, enroll, readEnrollment, serviceConfig } from './enrollment.js';
import { metadataPath } from './gateway-oauth.js';
import { testUrlSchema } from './config.js';
import { createGatewayLeases } from './gateway-leases.js';
import { runStdio } from './stdio.js';
import { runTunnel } from './tunnel.js';
import { createGatewayHandler } from './gateway-handler.js';

async function serve(path: string) {
  const saved = readEnrollment(path);
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  try {
    try {
      await checkAppleEvents({ signal: stop.signal });
    } catch (error) {
      if (stop.signal.aborted) {
        return;
      }
      throw error;
    }
    if (stop.signal.aborted) {
      return;
    }
    const reply = await checkIn(saved, { include_token: true }, stop.signal);
    if (reply.status !== 200 || !reply.assignment.tunnel_token) {
      throw new Error('Finish enrollment before starting the service.');
    }
    const config = serviceConfig(path, reply.assignment);
    const gateway = createGatewayHandler(config, (target, { signal, navigation }) =>
      openVoiceOver(target, { signal, navigation, backend: 'apple-events' }),
    );
    const server = createServer((request, response) => {
      void gateway.request(request, response).catch(() => {
        if (!response.headersSent) {
          response.writeHead(500);
        }
        response.end();
      });
    });

    let tasks: Promise<void>[] = [];
    try {
      await once(server.listen(config.port, '127.0.0.1'), 'listening');
      if (!stop.signal.aborted) {
        console.log(`VoiceOver MCP listening at 127.0.0.1:${config.port}`);
        const heartbeat = async () => {
          let assignment = reply.assignment;
          while (!stop.signal.aborted) {
            const report = gateway.idleReport(assignment.reservation, assignment.can_release_idle);
            const next = await checkIn(saved, report, stop.signal);
            if (next.status !== 200 || next.assignment.resource !== config.resource) {
              throw new Error('Rails no longer authorizes this worker.');
            }
            gateway.updateTargets(serviceConfig(path, next.assignment));
            assignment = next.assignment;
            await delay(3000, undefined, { signal: stop.signal });
          }
        };
        tasks = [runTunnel(reply.assignment.tunnel_token, stop.signal), heartbeat()];
        try {
          await Promise.race(tasks);
        } catch (error) {
          if (!stop.signal.aborted) {
            throw error;
          }
        }
      }
    } finally {
      stop.abort();
      server.close();
      try {
        await Promise.all([gateway.shutdown(), Promise.allSettled(tasks)]);
      } finally {
        server.closeAllConnections();
      }
    }
  } finally {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
  }
}

async function waitForTunnel(path: string) {
  const timeout = AbortSignal.timeout(180_000);
  const saved = readEnrollment(path);
  const reply = await checkIn(saved, {}, timeout);
  if (reply.status !== 200) {
    throw new Error('Finish enrollment before checking the tunnel.');
  }
  const config = serviceConfig(path, reply.assignment);
  const url = new URL(metadataPath, config.resource);
  while (!timeout.aborted) {
    try {
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.any([timeout, AbortSignal.timeout(5000)]),
      });
      if (response.ok && (await response.json()).resource === config.resource) {
        console.log(`VoiceOver MCP is reachable through ${config.resource}`);

        return;
      }
      await response.body?.cancel();
    } catch {
      if (timeout.aborted) {
        break;
      }
    }
    await delay(2000, undefined, { signal: timeout }).catch(() => {});
  }
  throw new Error(
    'The tunnel did not become reachable. Check the guest desktop permissions and the VoiceOver MCP service log.',
  );
}

async function verifyObserver(interactive: boolean, preview: boolean) {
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

async function setup(path: string, preview: boolean, service: boolean) {
  if (process.platform !== 'darwin' || process.getuid?.() === 0) {
    throw new Error('Run setup as the signed-in desktop user on the test Mac.');
  }

  let plist: string | undefined;
  if (service) {
    const prefix = execFileSync('brew', ['--prefix'], { encoding: 'utf8' }).trim();
    plist = join(prefix, 'etc/voiceover-mcp/homebrew.mxcl.voiceover-mcp.plist');
    if (!existsSync(plist)) {
      throw new Error('Install the Homebrew service definition or run setup without --service.');
    }
  }

  console.log('Enabling Safari WebDriver. macOS may request administrator approval.');
  execFileSync('/usr/bin/safaridriver', ['--enable'], { stdio: 'inherit' });
  console.log(
    'Start VoiceOver on this desktop and approve access for AccessLint VoiceOver Observer.',
  );
  await verifyObserver(true, preview);
  await enroll(path);
  if (plist) {
    execFileSync('brew', ['services', 'start', 'accesslint/tap/voiceover-mcp', '--file=' + plist], {
      stdio: 'inherit',
    });
    await waitForTunnel(path);
  } else {
    console.log('Starting the worker in this terminal. Press Control-C to stop.');
    await serve(path);
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      enrollment: { type: 'string' },
      'rails-url': { type: 'string' },
      renew: { type: 'boolean' },
      preview: { type: 'boolean' },
      service: { type: 'boolean' },
      'test-url': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command] = positionals;
  if (values.help || !command) {
    console.log(
      'Usage: voiceover-mcp serve | setup [--preview] [--service] | stdio [--test-url URL] | enroll [--rails-url HTTPS_ORIGIN] [--renew] | wait | doctor | verify [--preview] | authorize [--preview]. Use --enrollment PATH to choose the credential file.',
    );

    return;
  }

  if (positionals.length !== 1) {
    throw new Error('Provide one command. See voiceover-mcp --help.');
  }

  const path = values.enrollment ?? defaultFile;
  if ((values['rails-url'] || values.renew) && command !== 'enroll') {
    throw new Error('Use enrollment options with the enroll command.');
  }

  if (values['test-url'] !== undefined && command !== 'stdio') {
    throw new Error('--test-url is available with stdio.');
  }

  if (values.service && command !== 'setup') {
    throw new Error('Use --service with setup.');
  }

  if (values.preview && !['setup', 'verify', 'authorize'].includes(command)) {
    throw new Error('Use --preview with setup, verify or authorize.');
  }

  if (command === 'setup') {
    if (values.service && path !== defaultFile) {
      throw new Error('The Homebrew service requires the default enrollment file.');
    }
    await setup(path, !!values.preview, !!values.service);
  } else if (command === 'stdio') {
    const testUrl = testUrlSchema.optional().safeParse(values['test-url']);
    if (!testUrl.success || values.enrollment !== undefined) {
      throw new Error(
        'Use voiceover-mcp stdio [--test-url URL] with an optional HTTP or HTTPS URL and no enrollment.',
      );
    }
    const leases = createGatewayLeases(
      join(dirname(defaultFile), 'desktop'),
      testUrl.data === undefined ? 'per-session' : new URL(testUrl.data),
      async (target, { signal }) => {
        try {
          return await openVoiceOver(target, {
            signal,
            backend: 'apple-events',
            navigation: testUrl.data === undefined ? 'same-site' : 'exact-url',
          });
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          throw error;
        }
      },
    );
    await runStdio(leases);
  } else if (command === 'enroll') {
    await enroll(path, {
      railsUrl: values['rails-url'],
      renew: values.renew,
    });
  } else if (command === 'serve') {
    await serve(path);
  } else if (command === 'wait') {
    await waitForTunnel(path);
  } else if (command === 'doctor') {
    const reply = await checkIn(readEnrollment(path), {}, AbortSignal.timeout(10_000));
    if (reply.status !== 200) {
      throw new Error('Rails has not assigned this Mac a tunnel.');
    }
    serviceConfig(path, reply.assignment);
    await verifyObserver(false, false);
  } else if (command === 'verify' || command === 'authorize') {
    await verifyObserver(command === 'authorize', !!values.preview);
  } else {
    throw new Error('Provide a command and its options. See voiceover-mcp --help.');
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
