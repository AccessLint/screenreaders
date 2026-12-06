#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createVoiceOverTools } from './voiceover-tools.ts';
import { runScript, startVoiceOver, withStartupLock } from './voiceover-macos.ts';
import { getTurn, loadVoiceover, registerSessionTools, result } from './voiceover-sessions.ts';
import { z } from 'zod/v4';
import manifest from '../package.json' with { type: 'json' };

const tools = createVoiceOverTools({ runScript, startVoiceOver });
const { voiceover_status, voiceover_start, voiceover_stop, voiceover_observe, voiceover_act } =
  tools;
const identity = z.string().min(1).max(256);
const packagePath = process.env.ACCESSLINT_VOICEOVER_PACKAGE || undefined;
const openVoiceover =
  packagePath || process.argv.includes('--safari-preview') ? loadVoiceover(packagePath) : undefined;
let sessionTools: ReturnType<typeof registerSessionTools> | undefined;

const stdio = serveStdio(() => {
  const server = new McpServer(
    { name: 'voiceover-testing', version: manifest.version },
    {
      instructions: openVoiceover
        ? 'Open only a developer-authorized test URL. Use the session ID for successive Voiceover commands and close the session when finished. If a command reply is lost, get its receipt by command ID.'
        : 'Use a developer-selected foreground macOS test window. Use voiceover_start for authorized QA and select the VoiceOver QA Activity by default. Restore the prior Activity and temporary settings before calling voiceover_stop on the same connection. Confirm the current VoiceOver item before activating or typing.',
      supportedProtocolVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2024-11-05'],
    },
  );
  const sessions = openVoiceover && registerSessionTools(server, openVoiceover);
  sessionTools = sessions;
  if (sessions) {
    server.server.onclose = () => {
      void sessions.shutdown();
    };
  }
  server.registerTool(
    'voiceover_interrupt_cleanup',
    {
      description:
        'Codex Interrupt hook. Queue cleanup for VoiceOver started by the interrupted turn.',
      inputSchema: z.strictObject({ session_id: identity, turn_id: identity }),
      annotations: { idempotentHint: true, openWorldHint: false },
    },
    async ({ session_id, turn_id }) => {
      const turn = { sessionId: session_id, turnId: turn_id };
      if (sessions) {
        sessions.interrupt(turn);
      } else {
        void tools.interrupt(turn)?.then((cleanup) => {
          if (cleanup.outcome === 'blocked') {
            console.error(`VoiceOver interrupt cleanup was blocked. ${cleanup.message}`);
          }
        });
      }

      return { content: [] };
    },
  );
  if (sessions) {
    return server;
  }

  server.registerTool('voiceover_status', voiceover_status, async (args, ctx) =>
    result(await voiceover_status.run(args, { signal: ctx.mcpReq.signal })),
  );
  server.registerTool('voiceover_start', voiceover_start, async (args, ctx) => {
    const { signal, _meta } = ctx.mcpReq;
    try {
      return result(
        await withStartupLock(
          () => voiceover_start.run(args, { signal, turn: getTurn(_meta) }),
          signal,
        ),
      );
    } catch (error) {
      const busy = error instanceof Error && 'code' in error && error.code === 75;
      const message = busy
        ? 'Another VoiceOver MCP connection is starting VoiceOver.'
        : error instanceof Error
          ? error.message
          : 'Could not acquire the VoiceOver startup lock.';

      return result({ outcome: 'blocked', message });
    }
  });
  server.registerTool('voiceover_stop', voiceover_stop, async (args, ctx) =>
    result(await voiceover_stop.run(args, { signal: ctx.mcpReq.signal })),
  );
  server.registerTool('voiceover_observe', voiceover_observe, async (args, ctx) =>
    result(await voiceover_observe.run(args, { signal: ctx.mcpReq.signal })),
  );
  server.registerTool('voiceover_act', voiceover_act, async (args, ctx) =>
    result(await voiceover_act.run(args, { signal: ctx.mcpReq.signal })),
  );

  return server;
});

let shutdownTask: Promise<void> | undefined;

function shutdown() {
  shutdownTask ??= (async () => {
    const closeSession = sessionTools?.shutdown();
    try {
      await stdio.close();
    } finally {
      if (closeSession) {
        await closeSession;
      } else {
        const cleanup = await tools.cleanup();
        if (cleanup.outcome === 'blocked') {
          console.error(`VoiceOver cleanup was blocked. ${cleanup.message}`);
        }
      }
    }
  })().catch((error) => {
    console.error('The VoiceOver MCP could not shut down cleanly.', error);
    process.exitCode = 1;
  });

  return shutdownTask;
}

process.stdin.once('end', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
