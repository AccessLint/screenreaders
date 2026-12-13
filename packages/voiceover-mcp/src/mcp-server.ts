import { appleEventsCommandSchema } from '@accesslint/voiceover';
import { type CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod/v4';
import manifest from '../package.json' with { type: 'json' };
import type { createGatewayLeases } from './gateway-leases.js';

const sessionId = z.uuid();
const commandInput = z.strictObject({
  sessionId,
  commandId: z.string().regex(/\S/).max(256),
  command: appleEventsCommandSchema,
});

export function result(output: Record<string, unknown>) {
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
  return createSessionServer({
    open: async ({ url }, signal) => result(await open(url, signal)),
    command: async (args, signal) => result(await leases.command(principal, args, signal)),
    status: ({ sessionId }) => result(leases.status(principal, sessionId)),
    close: ({ sessionId }) => result(leases.close(principal, sessionId)),
  });
}

type Handler<Input> = (
  input: Input,
  signal: AbortSignal,
) => CallToolResult | Promise<CallToolResult>;

export function createSessionServer(handlers: {
  open: Handler<{ url: string }>;
  command: Handler<z.infer<typeof commandInput>>;
  status: Handler<{ sessionId: string }>;
  close: Handler<{ sessionId: string }>;
}) {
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
    (args, { mcpReq: { signal } }) => handlers.open(args, signal),
  );
  server.registerTool(
    'voiceover_session_command',
    {
      description:
        'Read or move the VoiceOver cursor. When capabilities include act, use vo-activate on the current web item or type-test-text to enter printable ASCII test data in the focused field. Never enter secrets. Activation can submit forms or navigate away, which ends the session. cursorText identifies the item. lastPhrase may be null. Retry only with the same command ID and payload.',
      inputSchema: commandInput,
    },
    (args, { mcpReq: { signal } }) => handlers.command(args, signal),
  );
  server.registerTool(
    'voiceover_session_status',
    {
      description: 'Read your VoiceOver session state or its cleanup receipt.',
      inputSchema: z.strictObject({ sessionId }),
      annotations: { readOnlyHint: true },
    },
    (args, { mcpReq: { signal } }) => handlers.status(args, signal),
  );
  server.registerTool(
    'voiceover_session_close',
    {
      description: 'Close your VoiceOver session. Poll status until cleanup is reported.',
      inputSchema: z.strictObject({ sessionId }),
    },
    (args, { mcpReq: { signal } }) => handlers.close(args, signal),
  );

  return server;
}
