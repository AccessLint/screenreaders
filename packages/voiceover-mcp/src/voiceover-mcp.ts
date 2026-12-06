import { isAbsolute } from 'node:path';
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
import { vmMcpSignaturePattern } from '../../voiceover/src/vm-mcp-challenge.ts';
import {
  createVoiceOverSessions,
  identity,
  registerSessionTools,
  result,
} from './voiceover-sessions.ts';
import { readHandshakeLine, vmMcpReady } from './vm-stdio.ts';

const appBundle = process.argv[2];
if (!appBundle || !isAbsolute(appBundle)) {
  console.error('Start the MCP using the launcher inside VoiceOver Companion.');
  process.exit(1);
}
const vmPairing = process.argv[3] === '--vm-pair';

let pairing: Awaited<ReturnType<typeof pairVoiceOverCompanion>> | undefined;
const sessions = createVoiceOverSessions(async (target, options) => {
  if (!pairing || pairing.signal.aborted) {
    if (vmPairing) {
      throw new Error('VM MCP access ended. Reconnect the VM MCP client to request fresh access.');
    }

    pairing = await pairVoiceOverCompanion(appBundle, options);
    process.env.ACCESSLINT_VOICEOVER_COMPANION = pairing.configuration;
  }

  return openVoiceOver(target, options);
});

const serveMcp = () =>
  serveStdio(() => {
    const server = new McpServer(
      {
        name: 'voiceover_companion',
        title: 'VoiceOver Companion',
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
        if (!pairing || pairing.signal.aborted) {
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

let stdio: ReturnType<typeof serveMcp> | undefined;
let shutdownTask: Promise<void> | undefined;

function shutdown() {
  shutdownTask ??= (async () => {
    const cleanup = sessions.shutdown();
    try {
      await stdio?.close();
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

async function main(bundle: string) {
  if (vmPairing) {
    pairing = await pairVoiceOverCompanion(bundle, {
      proveVmKey: async (challenge, signal) => {
        process.stdout.write(`${challenge}\n`);
        const signature = await readHandshakeLine(process.stdin, signal);
        if (!vmMcpSignaturePattern.test(signature)) {
          throw new Error('Invalid VM MCP key proof.');
        }

        return signature;
      },
    });
    process.env.ACCESSLINT_VOICEOVER_COMPANION = pairing.configuration;
    pairing.signal.throwIfAborted();
    process.stdout.write(`${vmMcpReady}\n`);
    pairing.signal.addEventListener(
      'abort',
      () => {
        process.stdin.destroy();
        void shutdown();
      },
      { once: true },
    );
  }

  stdio = serveMcp();
  process.stdin.once('end', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main(appBundle).catch((error: Error) => {
  console.error(error.message);
  process.stdin.destroy();
  pairing?.close();
  process.exitCode = 1;
});
