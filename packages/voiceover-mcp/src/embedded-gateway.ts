import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod/v4';
import { createGatewayHandler } from './gateway-handler.ts';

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
  open: Parameters<typeof createGatewayHandler>[1],
) {
  const publicMcp = 'https://mcp.accesslint.com';
  const gateway = createGatewayHandler(
    {
      resource: settings.resource,
      oauth: {
        issuer: `${publicMcp}/voiceover-gateway`,
        jwksUrl: `${publicMcp}/.well-known/voiceover-gateway-jwks.json`,
      },
      stateDirectory: join(stateDirectory, 'embedded-gateway'),
      testUrl: test_url,
    },
    open,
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
