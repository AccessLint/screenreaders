import type { IncomingMessage, ServerResponse } from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import { createVoiceOverServer } from './mcp-server.js';
import { createGatewayLeases } from './gateway-leases.js';
import {
  type GatewayAuthorization,
  type WorkerBinding,
  gatewayOAuth,
  metadataPath,
} from './gateway-oauth.js';

export function createGatewayHandler(
  config: GatewayAuthorization & { stateDirectory: string; testUrl: string },
  open: Parameters<typeof createGatewayLeases>[2],
  binding: WorkerBinding,
) {
  const oauth = gatewayOAuth(config, binding);
  const leases = createGatewayLeases(config.stateDirectory, config.testUrl, open);
  const host = new URL(config.resource).host;
  const handler = createMcpHandler(
    ({ authInfo }) => {
      const principal = authInfo?.extra?.principal;
      if (typeof principal !== 'string') {
        throw new Error('The HTTP request has no authenticated principal.');
      }

      return createVoiceOverServer(leases, principal, async (url, signal) => {
        const id = z.uuid().safeParse(authInfo?.extra?.reservation);
        const until = authInfo?.extra?.openUntil;
        if (!id.success || typeof until !== 'number' || !Number.isSafeInteger(until)) {
          return { outcome: 'blocked', reason: 'A worker reservation is required.' };
        }

        return leases.open(principal, url, signal, id.data, until);
      });
    },
    { legacy: 'stateless' },
  );
  const serve = toNodeHandler(handler, { maxRequestBodySize: 64 * 1024 });

  return {
    idleReport: leases.idleReport,
    async request(req: IncomingMessage, res: ServerResponse) {
      if (req.headers.host?.toLowerCase() !== host) {
        res.writeHead(403).end();

        return;
      }

      if (req.headers.origin !== undefined) {
        res.writeHead(403).end();

        return;
      }
      res.setHeader('Cache-Control', 'no-store');

      if (req.url !== '/mcp' && req.url !== metadataPath) {
        res.writeHead(404).end();

        return;
      }

      if (req.url === metadataPath) {
        if (req.method !== 'GET') {
          res.writeHead(405, { Allow: 'GET' }).end();

          return;
        }
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify(oauth.metadata));

        return;
      }

      const access = await oauth.authorize(req.headers.authorization);
      if (access.status !== 200) {
        res.writeHead(access.status, { 'WWW-Authenticate': access.challenge }).end();

        return;
      }

      await serve(Object.assign(req, { auth: access.auth }), res);
    },
    async shutdown() {
      await leases.shutdown();
      await handler.close();
    },
  };
}
