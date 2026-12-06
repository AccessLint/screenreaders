#!/usr/bin/env node
import { openVoiceOver } from '@accesslint/voiceover';
import {
  getVoiceOverPermissions,
  getVoiceOverRunning,
  pairVoiceOverCompanion,
} from '@accesslint/voiceover/macos';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod/v4';
import manifest from '../package.json' with { type: 'json' };
import {
  createVoiceOverSessions,
  identity,
  registerSessionTools,
  result,
} from './voiceover-sessions.ts';

const bundleArgument = process.argv.indexOf('--companion', 2);
const bundled = bundleArgument !== -1;
let pairing: Awaited<ReturnType<typeof pairVoiceOverCompanion>> | undefined;
const sessions = createVoiceOverSessions(async (target, options) => {
  if (bundled && (!pairing || pairing.signal.aborted)) {
    const appBundle = process.argv[bundleArgument + 1];
    if (!appBundle) {
      throw new Error('Start the bundled MCP using the launcher inside the VoiceOver companion.');
    }

    pairing = await pairVoiceOverCompanion(appBundle, options);
    process.env.ACCESSLINT_VOICEOVER_COMPANION = pairing.configuration;
  }

  return openVoiceOver(target, options);
});

const stdio = serveStdio(() => {
  const server = new McpServer(
    {
      name: bundled ? 'voiceover_companion' : 'voiceover-testing',
      ...(bundled && { title: 'VoiceOver Companion' }),
      version: manifest.version,
    },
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

      if (bundled && (!pairing || pairing.signal.aborted)) {
        return result({
          outcome: 'blocked',
          platform,
          message:
            'Open the VoiceOver companion and start an MCP session to request access from its menu.',
        });
      }

      const voiceOverRunning = await getVoiceOverRunning({ signal }).catch(() => undefined);
      if (voiceOverRunning === undefined) {
        return result({
          outcome: 'blocked',
          platform,
          message: 'VoiceOver status is unavailable.',
        });
      }
      const status = { platform, voiceOverRunning };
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
      try {
        await cleanup;
      } finally {
        pairing?.close();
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
