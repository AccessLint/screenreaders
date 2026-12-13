import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import manifest from '../package.json' with { type: 'json' };
import type { createGatewayLeases } from './gateway-leases.js';

const sessionId = z.uuid();
const hostedCommand = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('read') }),
  z.strictObject({
    kind: z.literal('move'),
    direction: z.enum(['forward', 'backward', 'in', 'out']),
  }),
]);
const commandInput = z.strictObject({
  sessionId,
  commandId: z.string().regex(/\S/).max(256),
  command: hostedCommand,
});

function result(output: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(output) }],
    structuredContent: output,
  };
}

export function createVoiceOverServer(
  leases: ReturnType<typeof createGatewayLeases>,
  principal: string,
  open: (url: string, signal: AbortSignal) => Promise<Record<string, unknown>>,
) {
  const server = new McpServer({
    name: 'accesslint_voiceover',
    title: 'AccessLint VoiceOver',
    version: manifest.version,
  });
  server.registerTool(
    'voiceover_session_open',
    {
      description:
        'Open an HTTP or HTTPS URL in Safari. Hosted sessions require the exact approved URL.',
      inputSchema: z.strictObject({ url: z.string().min(1).max(8192) }),
    },
    async ({ url }, { mcpReq: { signal } }) => result(await open(url, signal)),
  );
  server.registerTool(
    'voiceover_session_command',
    {
      description:
        'Read or move the native VoiceOver cursor. cursorText identifies the item. lastPhrase is a matching VoiceOver phrase or null. Only moves require a fresh phrase. Retry the same command with its original command ID.',
      inputSchema: commandInput,
    },
    async (args, { mcpReq: { signal } }) => result(await leases.command(principal, args, signal)),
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
}
