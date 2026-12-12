import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import type { createGatewayLeases } from './gateway-leases.js';
import { createVoiceOverServer } from './mcp-server.js';

export async function runStdio(
  leases: ReturnType<typeof createGatewayLeases>,
  transport = new StdioServerTransport(),
) {
  const principal = randomUUID();
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  const handle = serveStdio(
    () =>
      createVoiceOverServer(leases, principal, (url, signal) =>
        leases.open(principal, url, signal, randomUUID()),
      ),
    { transport, onerror: (error) => console.error(error.message) },
  );
  const onclose = transport.onclose;
  transport.onclose = () => {
    shutdown();
    onclose?.();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  try {
    await once(stop.signal, 'abort');
  } finally {
    try {
      await leases.shutdown();
    } finally {
      await handle.close();
      process.removeListener('SIGINT', shutdown);
      process.removeListener('SIGTERM', shutdown);
    }
  }
}
