import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { z } from 'zod/v4';
import manifest from '../package.json' with { type: 'json' };
import type { GatewayConfig, GatewayGuest } from './gateway-config.ts';
import { createGatewayHandler } from './gateway-handler.ts';
import type { GuestConnection } from './gateway-leases.ts';

const wrapper = fileURLToPath(new URL('./voiceover-mcp-ssh.cjs', import.meta.url));
const toolOutput = z.record(z.string(), z.unknown());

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

export function createVoiceOverGateway(
  config: GatewayConfig,
  connect: (guest: GatewayGuest) => Promise<GuestConnection> = connectGuest,
) {
  return createGatewayHandler(config, connect);
}
