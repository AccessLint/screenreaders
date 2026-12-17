import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { checkAppleEvents, openVoiceOver } from '@accesslint/voiceover';
import { PairingError } from './device-grant.js';
import { checkIn, readEnrollment, serviceConfig } from './enrollment.js';
import { probeTunnel, runTunnel } from './tunnel.js';
import { createGatewayHandler } from './gateway-handler.js';

export async function serve(path: string) {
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
      openVoiceOver(target, { signal, navigation }),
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
        console.error(`Screen Reader Lab MCP listening at 127.0.0.1:${config.port}`);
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

export class TunnelDnsError extends Error {}

export async function waitForTunnel(path: string) {
  const timeout = AbortSignal.timeout(180_000);
  const saved = readEnrollment(path);
  const reply = await checkIn(saved, {}, timeout);
  if (reply.status === 401) {
    throw new PairingError('revoked', 'AccessLint no longer authorizes this Mac.');
  }

  if (reply.status !== 200) {
    throw new Error('Finish enrollment before checking the tunnel.');
  }
  const { resource } = serviceConfig(path, reply.assignment);
  let dnsFailureSince: number | undefined;
  while (!timeout.aborted) {
    const started = performance.now();
    const result = await probeTunnel(
      resource,
      AbortSignal.any([timeout, AbortSignal.timeout(5000)]),
    );
    if (result === 'ready') {
      console.log(`Screen Reader Lab MCP is reachable through ${resource}`);

      return;
    }

    if (result === 'dns') {
      dnsFailureSince ??= started;
      if (performance.now() - dnsFailureSince >= 8000) {
        throw new TunnelDnsError(
          'DNS could not resolve this Mac’s tunnel hostname. Keep the virtual Mac running and check the connection again in a few minutes.',
        );
      }
    } else {
      dnsFailureSince = undefined;
    }
    await delay(2000, undefined, { signal: timeout }).catch(() => {});
  }
  throw new Error(
    'The tunnel did not become reachable. Check the guest desktop permissions and the Screen Reader Lab MCP service log.',
  );
}
