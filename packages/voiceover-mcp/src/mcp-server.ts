import { appleEventsCommandSchema } from '@accesslint/voiceover';
import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import manifest from '../package.json' with { type: 'json' };
import type { createGatewayLeases } from './gateway-leases.js';

const sessionId = z.uuid();
const commandInput = z.strictObject({
  sessionId,
  commandId: z.string().regex(/\S/).max(256),
  command: appleEventsCommandSchema,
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
        'Read or move the VoiceOver cursor. When capabilities include act, use vo-activate on the current web item or type-test-text to enter printable ASCII test data in the focused field. Never enter secrets. Activation can submit forms or navigate away, which ends the session. cursorText identifies the item. lastPhrase may be null. Retry only with the same command ID and payload.',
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
