import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { gatewayConfig } from './gateway-config.ts';
import { createVoiceOverGateway } from './gateway-server.ts';

async function main() {
  const file = process.argv[2];
  if (!file || process.argv.length !== 3) {
    throw new Error('Usage: node voiceover-mcp-http.mjs <config.json>');
  }

  const config = gatewayConfig.parse(JSON.parse(readFileSync(file, 'utf8')));
  const tls = { cert: readFileSync(config.tls.certFile), key: readFileSync(config.tls.keyFile) };
  const gateway = createVoiceOverGateway(config);
  const server = createServer({ ...tls, minVersion: 'TLSv1.2' }, (req, res) => {
    void gateway.request(req, res).catch(() => {
      console.error('The VoiceOver gateway could not handle an HTTP request.');
      if (!res.headersSent) {
        res.writeHead(500);
      }
      res.end();
    });
  });
  await once(server.listen(config.listenPort, config.listenHost), 'listening');
  console.log(`VoiceOver MCP listening at ${config.resource}`);

  let stopping = false;
  function stop() {
    if (stopping) {
      return;
    }
    stopping = true;
    server.close();
    void gateway
      .shutdown()
      .finally(() => server.closeAllConnections())
      .catch(() => {
        process.exitCode = 1;
      });
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
