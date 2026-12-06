#!/usr/bin/env node
import { openVoiceOver } from '@accesslint/voiceover';
import { getVoiceOverPermissions } from '@accesslint/voiceover/macos';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod/v4';
import manifest from '../package.json' with { type: 'json' };
import { runScript } from './voiceover-macos.ts';
import {
  createVoiceOverSessions,
  identity,
  registerSessionTools,
  result,
} from './voiceover-sessions.ts';
import { createVoiceOverActions } from './voiceover-tools.ts';

const sessions = createVoiceOverSessions(openVoiceOver, createVoiceOverActions(runScript));

const stdio = serveStdio(() => {
  const server = new McpServer(
    { name: 'voiceover-testing', version: manifest.version },
    {
      instructions:
        'Open a developer-authorized test URL or select an application foreground window and open a VoiceOver session. Use its session ID for successive commands. Prefer native read and move commands for navigation. Use scoped AppleScript actions for the rotor and keyboard input. Close the session when finished and verify cleanup.',
      supportedProtocolVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2024-11-05'],
    },
  );
  server.server.onclose = () => {
    void sessions.shutdown();
  };
  registerSessionTools(server, sessions);
  server.registerTool(
    'voiceover_status',
    {
      description:
        'Check whether VoiceOver is running. Set checkPermissions to include macOS Accessibility and Automation diagnostics without prompting.',
      inputSchema: z.strictObject({ checkPermissions: z.boolean().optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ checkPermissions }, { mcpReq: { signal } }) => {
      const platform = process.platform;
      if (platform !== 'darwin') {
        return result({
          outcome: 'blocked',
          platform,
          message: 'Use an interactive macOS desktop.',
        });
      }

      const output = await runScript('observe.applescript', ['status'], { signal }).catch(
        () => undefined,
      );
      if (output !== 'on' && output !== 'off') {
        return result({
          outcome: 'blocked',
          platform,
          message: 'VoiceOver status is unavailable.',
        });
      }
      const status = { platform, voiceOverRunning: output === 'on' };
      if (!checkPermissions) {
        return result(status);
      }
      try {
        return result({ ...status, permissions: await getVoiceOverPermissions({ signal }) });
      } catch (error) {
        return result({
          ...status,
          permissionCheckError: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );
  server.registerTool(
    'voiceover_interrupt_cleanup',
    {
      description: 'Codex Interrupt hook. Queue cleanup for the interrupted VoiceOver session.',
      inputSchema: z.strictObject({ session_id: identity, turn_id: identity }),
      annotations: { idempotentHint: true, openWorldHint: false },
    },
    ({ session_id, turn_id }) => {
      sessions.interrupt({ sessionId: session_id, turnId: turn_id });

      return { content: [] };
    },
  );

  return server;
});

let shutdownTask: Promise<void> | undefined;

function shutdown() {
  shutdownTask ??= (async () => {
    const cleanup = sessions.shutdown();
    try {
      await stdio.close();
    } finally {
      await cleanup;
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
