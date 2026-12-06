import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import manifest from '../package.json' with { type: 'json' };
import type { GatewayConfig, GatewayGuest } from './gateway-config.ts';
import { createGatewayLeases, type GuestConnection } from './gateway-leases.ts';
import { gatewayOAuth, metadataPath } from './gateway-oauth.ts';

const wrapper = fileURLToPath(new URL('./voiceover-mcp-ssh.cjs', import.meta.url));
const toolOutput = z.record(z.string(), z.unknown());
const sessionId = z.uuid();
const commandInput = z.strictObject({
  sessionId,
  commandId: z.string().regex(/\S/).max(256),
  command: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('read') }),
    z.strictObject({
      kind: z.literal('move'),
      direction: z.enum(['forward', 'backward', 'in', 'out']),
    }),
  ]),
});

async function connectGuest(guest: GatewayGuest): Promise<GuestConnection> {
  const client = new Client({ name: 'accesslint-voiceover-gateway', version: manifest.version });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [wrapper, guest.sshHost, guest.keyFile, guest.sshConfig],
        stderr: 'inherit',
      }),
      { timeout: 40_000 },
    );
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }

  return {
    async call(name, args, options) {
      const reply = await client.callTool(
        { name, arguments: args },
        { timeout: 30_000, ...options },
      );
      const output = toolOutput.safeParse(reply.structuredContent);
      if (reply.isError || !output.success) {
        throw new Error('The guest did not return a structured tool receipt.');
      }

      return output.data;
    },
    disconnect: () => client.close(),
  };
}

function result(output: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(output) }],
    structuredContent: output,
  };
}

export function createVoiceOverGateway(
  config: GatewayConfig,
  connect: (guest: GatewayGuest) => Promise<GuestConnection> = connectGuest,
) {
  const oauth = gatewayOAuth(config);
  const leases = createGatewayLeases(config, connect);
  const host = new URL(config.resource).host;
  const allowedOrigins = new Set(config.allowedOrigins);
  const handler = createMcpHandler(
    ({ authInfo }) => {
      const principal = authInfo?.extra?.principal;
      if (typeof principal !== 'string') {
        throw new Error('The HTTP request has no authenticated principal.');
      }

      const server = new McpServer({
        name: 'accesslint_voiceover',
        title: 'AccessLint VoiceOver',
        version: manifest.version,
      });
      server.registerTool(
        'voiceover_session_open',
        {
          description: 'Lease a macOS test desktop and open a configured Safari test URL.',
          inputSchema: z.strictObject({ url: z.string().min(1).max(8192) }),
        },
        async ({ url }, { mcpReq: { signal } }) =>
          result(await leases.open(principal, url, signal)),
      );
      server.registerTool(
        'voiceover_session_command',
        {
          description:
            'Read or move the native VoiceOver cursor. Retry the same command with its original command ID.',
          inputSchema: commandInput,
        },
        async ({ sessionId: id, ...args }, { mcpReq: { signal } }) =>
          result(await leases.command(principal, id, args, signal)),
      );
      server.registerTool(
        'voiceover_session_status',
        {
          description: 'Read your VoiceOver session state or its cleanup receipt.',
          inputSchema: z.strictObject({ sessionId }),
          annotations: { readOnlyHint: true },
        },
        ({ sessionId: id }) => result(leases.status(principal, id)),
      );
      server.registerTool(
        'voiceover_session_close',
        {
          description: 'Close your VoiceOver session. Poll status until cleanup is reported.',
          inputSchema: z.strictObject({ sessionId }),
        },
        ({ sessionId: id }) => result(leases.close(principal, id)),
      );

      return server;
    },
    { legacy: 'stateless' },
  );
  const serve = toNodeHandler(handler, { maxRequestBodySize: 64 * 1024 });

  return {
    async request(req: IncomingMessage, res: ServerResponse) {
      if (req.headers.host?.toLowerCase() !== host) {
        res.writeHead(403).end();

        return;
      }
      const origin = req.headers.origin;
      if (origin !== undefined) {
        if (!allowedOrigins.has(origin)) {
          res.writeHead(403).end();

          return;
        }
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, MCP-Protocol-Version');
        res.setHeader('Vary', 'Origin');
      }
      res.setHeader('Cache-Control', 'no-store');

      if (req.url !== '/mcp' && req.url !== metadataPath) {
        res.writeHead(404).end();

        return;
      }

      if (req.method === 'OPTIONS' && origin) {
        res
          .writeHead(204, {
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers':
              'Authorization, Content-Type, MCP-Protocol-Version, MCP-Method, MCP-Name',
          })
          .end();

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
