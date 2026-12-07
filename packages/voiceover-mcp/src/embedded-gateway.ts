import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { createGatewayHandler, hostedCommand } from './gateway-handler.ts';
import { createVoiceOverSessions } from './voiceover-sessions.ts';

const id = z.string().regex(/^[0-9]+$/);
export const embeddedRegistration = z.strictObject({
  worker_id: id,
  account_id: id,
  user_id: id,
  test_url: z.url({ protocol: /^https?$/ }).refine((value) => {
    const url = new URL(value);

    return !url.username && !url.password;
  }),
});

const endpoint = z.url().refine((input) => {
  const url = URL.parse(input);

  return url?.protocol === 'https:' && input === `${url.origin}/mcp`;
});

export function embeddedSettings(env: NodeJS.ProcessEnv) {
  if (env.ACCESSLINT_VOICEOVER_EMBEDDED_MCP_URL === undefined) {
    return undefined;
  }

  return {
    resource: endpoint.parse(env.ACCESSLINT_VOICEOVER_EMBEDDED_MCP_URL),
    port: z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .parse(env.ACCESSLINT_VOICEOVER_EMBEDDED_MCP_PORT ?? '18443'),
  };
}

export async function startEmbeddedGateway(
  settings: NonNullable<ReturnType<typeof embeddedSettings>>,
  { test_url, ...binding }: z.infer<typeof embeddedRegistration>,
  stateDirectory: string,
  open: Parameters<typeof createVoiceOverSessions>[0],
) {
  const publicMcp = 'https://mcp.accesslint.com';
  const gateway = createGatewayHandler(
    {
      resource: settings.resource,
      oauth: {
        issuer: `${publicMcp}/voiceover-gateway`,
        jwksUrl: `${publicMcp}/.well-known/voiceover-gateway-jwks.json`,
      },
      allowedOrigins: [],
      stateDirectory: join(stateDirectory, 'embedded-gateway'),
      testUrls: [new URL(test_url).href],
      guests: [{ id: 'desktop' }],
    },
    async () => {
      const sessions = createVoiceOverSessions(open);

      return {
        async call(tool, args, { signal, timeout } = {}) {
          switch (tool) {
            case 'voiceover_session_open':
              return sessions.open(
                { url: String(args.url) },
                {
                  signal: AbortSignal.timeout(timeout ?? 120_000),
                },
              );
            case 'voiceover_session_command': {
              return sessions.command(
                {
                  sessionId: String(args.sessionId),
                  commandId: String(args.commandId),
                  command: hostedCommand.parse(args.command),
                },
                { signal },
              );
            }
            case 'voiceover_session_status':
              return sessions.status(String(args.sessionId));
            case 'voiceover_session_close':
              return sessions.close(String(args.sessionId), signal);
            default:
              throw new Error('The embedded gateway only accepts VoiceOver session tools.');
          }
        },
        disconnect: () => sessions.shutdown(),
      };
    },
    binding,
  );
  const server = createServer((request, response) => {
    void gateway.request(request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(500);
      }
      response.end();
    });
  });
  try {
    await once(server.listen(settings.port, '127.0.0.1'), 'listening');
  } catch (error) {
    await gateway.shutdown();
    throw error;
  }

  return async () => {
    server.close();
    try {
      await gateway.shutdown();
    } finally {
      server.closeAllConnections();
    }
  };
}
