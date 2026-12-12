#!/usr/bin/env node
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { checkAppleEvents, openVoiceOver } from '@accesslint/voiceover';
import { configSchema } from './config.js';
import { createGatewayLeases } from './gateway-leases.js';
import { runStdio } from './stdio.js';

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'test-url': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command] = positionals;
  if (values.help || !command) {
    console.log('Usage: voiceover-mcp stdio --test-url URL | authorize');

    return;
  }

  if (positionals.length !== 1) {
    throw new Error('Provide one command. See voiceover-mcp --help.');
  }

  if (values['test-url'] !== undefined && command !== 'stdio') {
    throw new Error('--test-url is available with stdio.');
  }

  if (command === 'stdio') {
    const testUrl = configSchema.shape.testUrl.safeParse(values['test-url']);
    if (!testUrl.success) {
      throw new Error('Use voiceover-mcp stdio --test-url URL with an HTTP or HTTPS fixture URL.');
    }
    const leases = createGatewayLeases(
      join(homedir(), 'Library/Application Support/AccessLint/VoiceOverMCP/desktop'),
      testUrl.data,
      async (target, { signal }) => {
        try {
          return await openVoiceOver(target, { signal, backend: 'apple-events' });
        } catch (error) {
          console.error(error instanceof Error ? error.message : String(error));
          throw error;
        }
      },
    );
    await runStdio(leases);
  } else if (command === 'authorize') {
    await checkAppleEvents({ prompt: true });
    console.log('The observer has Accessibility and Automation access.');
  } else {
    throw new Error('Provide a command and its options. See voiceover-mcp --help.');
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
