import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import {
  type VoiceOverCleanup,
  type VoiceOverSession,
  VoiceOverStartupError,
} from '@accesslint/voiceover-protocol';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createGatewayHandler } from '../src/gateway-handler.ts';
import { createGatewayLeases } from '../src/gateway-leases.ts';
import { gatewayOAuth, metadataPath } from '../src/gateway-oauth.ts';

test('Streamable HTTP validates OAuth and assigns each hosted desktop session to its caller', async (t) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'voiceover-gateway-test-'));
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keys = { keys: [{ ...(await exportJWK(publicKey)), kid: 'test' }] };
  let gateway: ReturnType<typeof createGatewayHandler>;
  let verified = true;
  let localSessionActive = false;
  const calls: string[] = [];
  const binding = { worker_id: '11', account_id: '12', user_id: '13' };
  const open: Parameters<typeof createGatewayHandler>[1] = async (url) => {
    assert.ok(url instanceof URL);
    if (localSessionActive) {
      throw Object.assign(new Error('A local session owns the desktop.'), {
        code: 'VOICEOVER_DESKTOP_BUSY',
      });
    }
    calls.push('open');
    const lifecycle = new AbortController();
    let cleanup: VoiceOverCleanup | undefined;

    const session: VoiceOverSession = {
      url: url.href,
      signal: lifecycle.signal,
      capabilities: ['read', 'move'],
      async currentSpeech() {
        throw new Error('Use a command receipt.');
      },
      async move() {
        throw new Error('Use a command receipt.');
      },
      async window() {
        throw new Error('Window verification belongs to the engine.');
      },
      receipt() {},
      async run({ command }) {
        calls.push(command.kind);

        return {
          outcome: 'completed',
          dispatch: 'sent',
          source: 'current-speech',
          speech: 'heading level 1 Example',
        };
      },
      status() {
        return { phase: cleanup ? 'closed' : 'ready', expiresAt: Date.now() + 10_000, cleanup };
      },
      async close() {
        calls.push('close');
        cleanup = {
          status: verified ? 'verified' : 'unverified',
          browser: 'closed',
          voiceover: 'restored',
          reason: 'Closed by the test.',
        };
        lifecycle.abort();

        return cleanup;
      },
    };

    return session;
  };
  const server = createServer((req, res) => {
    if (req.url === '/jwks') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(keys));
    } else {
      void gateway.request(req, res);
    }
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const resource = `https://127.0.0.1:${address.port}/mcp`;
  const issuer = 'https://issuer.example.test';
  const target = 'https://tests.example.test/fixture';
  gateway = createGatewayHandler(
    { resource, oauth: { issuer, jwksUrl: `${base}/jwks` }, testUrl: target, stateDirectory },
    open,
    binding,
  );
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await gateway.shutdown();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await rm(stateDirectory, { recursive: true, force: true });
  });

  async function token({
    subject = 'alice',
    audience = resource,
    scope = 'voiceover:run',
    expiration = '1m',
  } = {}) {
    return await new SignJWT({ ...binding, scope, client_id: 'accesslint-connector' })
      .setProtectedHeader({ typ: 'at+jwt', alg: 'RS256', kid: 'test' })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(subject)
      .setIssuedAt()
      .setJti('test-token')
      .setExpirationTime(
        expiration.charAt(0) === '-' ? Math.floor(Date.now() / 1000) - 60 : expiration,
      )
      .sign(privateKey);
  }

  const anonymous = await fetch(`${base}/mcp`, { method: 'POST' });
  assert.equal(anonymous.status, 401);
  assert.match(
    anonymous.headers.get('www-authenticate') ?? '',
    /resource_metadata=.*oauth-protected-resource\/mcp/,
  );
  const metadata = (await (await fetch(base + metadataPath)).json()) as {
    resource: string;
    authorization_servers: string[];
  };
  assert.equal(metadata.resource, resource);
  assert.deepEqual(metadata.authorization_servers, [issuer]);

  for (const [jwt, expected] of [
    [await token({ audience: 'https://elsewhere.example.test/mcp' }), 401],
    [await token({ expiration: '-1m' }), 401],
    [await token({ scope: 'unrelated' }), 403],
  ] as const) {
    const rejected = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${jwt}` },
    });
    assert.equal(rejected.status, expected);
  }
  const foreignOrigin = await fetch(`${base}/mcp`, {
    headers: { Origin: 'https://untrusted.example.test' },
  });
  assert.equal(foreignOrigin.status, 403);

  async function client(subject: string, mode: 'auto' | 'legacy') {
    const client = new Client(
      { name: 'gateway-test', version: '1' },
      { versionNegotiation: { mode } },
    );
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${await token({ subject })}` } },
      }),
    );
    assert.equal(client.getProtocolEra(), mode === 'auto' ? 'modern' : 'legacy');

    return async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, undefined, JSON.stringify(result));

      return result.structuredContent as Record<string, unknown>;
    };
  }

  const alice = await client('alice', 'auto');
  const bob = await client('bob', 'legacy');
  const denied = await alice('voiceover_session_open', { url: 'https://elsewhere.example.test/' });
  assert.equal(denied.outcome, 'blocked');
  assert.deepEqual(calls, []);

  localSessionActive = true;
  assert.equal((await alice('voiceover_session_open', { url: target })).outcome, 'busy');
  assert.deepEqual(await readdir(stateDirectory), []);
  localSessionActive = false;
  const opened = await alice('voiceover_session_open', { url: target });
  assert.equal(opened.outcome, 'opened');
  const requested = { sessionId: opened.sessionId };
  assert.equal((await bob('voiceover_session_open', { url: target })).outcome, 'busy');
  assert.deepEqual(await bob('voiceover_session_status', requested), { outcome: 'missing' });
  assert.deepEqual(await bob('voiceover_session_close', requested), { outcome: 'missing' });
  const command = { ...requested, commandId: 'read', command: { kind: 'read' } };
  assert.equal((await bob('voiceover_session_command', command)).outcome, 'missing');
  assert.equal(
    (await alice('voiceover_session_command', command)).speech,
    'heading level 1 Example',
  );
  assert.equal(
    (await alice('voiceover_session_command', command)).speech,
    'heading level 1 Example',
  );
  assert.deepEqual(calls, ['open', 'read']);

  async function checkedClose(tool: typeof bob, args: typeof requested) {
    await tool('voiceover_session_close', args);
    for (let attempt = 0; attempt < 50; attempt++) {
      const receipt = await tool('voiceover_session_status', args);
      if (receipt.phase === 'closed') {
        return receipt.cleanup;
      }
      await delay(10);
    }
    assert.fail('No closed receipt');
  }

  assert.deepEqual(await checkedClose(alice, requested), {
    status: 'verified',
    browser: 'closed',
    voiceover: 'restored',
  });
  assert.deepEqual(await readdir(stateDirectory), []);

  verified = false;
  const next = await bob('voiceover_session_open', { url: target });
  assert.equal(next.outcome, 'opened');
  assert.deepEqual(await checkedClose(bob, { sessionId: next.sessionId }), {
    status: 'unverified',
    browser: 'closed',
    voiceover: 'restored',
  });
  assert.deepEqual(await readdir(stateDirectory), ['desktop.lease']);
  assert.equal((await alice('voiceover_session_open', { url: target })).outcome, 'busy');
});

test('cancelled hosted opens release the desktop only after startup cleanup', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'voiceover-startup-test-'));
  const target = 'https://tests.example.test/fixture';
  const entered = new EventTarget();
  let opens = 0;
  const leases = createGatewayLeases(stateDirectory, target, async (_target, { signal }) => {
    opens += 1;
    const stopped = once(signal, 'abort');
    entered.dispatchEvent(new Event('startup'));
    await stopped;
    throw new VoiceOverStartupError(signal.reason, {
      status: 'verified',
      voiceover: 'unchanged',
      browser: 'not-launched',
      reason: 'Startup cancelled.',
    });
  });
  try {
    const controller = new AbortController();
    const cancelled = leases.open('caller', target, controller.signal);
    controller.abort();
    assert.equal((await cancelled).outcome, 'blocked');
    assert.equal(opens, 0);
    assert.deepEqual(await readdir(stateDirectory), []);

    const startup = once(entered, 'startup');
    const opening = leases.open('caller', target, new AbortController().signal);
    await startup;
    assert.deepEqual(await readdir(stateDirectory), ['desktop.lease']);
    await leases.shutdown();
    assert.equal((await opening).outcome, 'blocked');
    assert.equal(opens, 1);
    assert.deepEqual(await readdir(stateDirectory), []);
  } finally {
    await leases.shutdown();
    await rm(stateDirectory, { recursive: true, force: true });
  }
});

test('the embedded listener admits only short-lived credentials for its enrolled Mac', async (t) => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keys = { keys: [{ ...(await exportJWK(publicKey)), kid: 'test' }] };
  const issuer = 'https://mcp.example.test/voiceover-gateway';
  const resource = 'https://tunnel.example.test/mcp';
  const binding = { worker_id: '11', account_id: '12', user_id: '13' };
  const peer = createServer((_req, res) => res.end(JSON.stringify(keys)));
  await once(peer.listen(0, '127.0.0.1'), 'listening');
  const address = peer.address();
  assert.ok(address && typeof address !== 'string');
  t.after(() => new Promise<void>((resolve) => peer.close(() => resolve())));
  const oauth = gatewayOAuth(
    { resource, oauth: { issuer, jwksUrl: `http://127.0.0.1:${address.port}/jwks` } },
    binding,
  );
  async function authorize(claims: Record<string, string>, lifetime = '1m') {
    const jwt = await new SignJWT({
      scope: 'voiceover:run',
      client_id: 'accesslint-connector',
      ...claims,
    })
      .setProtectedHeader({ typ: 'at+jwt', alg: 'RS256', kid: 'test' })
      .setIssuer(issuer)
      .setAudience(resource)
      .setSubject('caller')
      .setJti('test')
      .setIssuedAt()
      .setExpirationTime(lifetime)
      .sign(privateKey);

    return (await oauth.authorize(`Bearer ${jwt}`)).status;
  }
  assert.equal((await oauth.authorize(undefined)).status, 401);
  assert.equal(await authorize(binding), 200);
  assert.equal(await authorize({ ...binding, worker_id: '99' }), 403);
  assert.equal(await authorize({ ...binding, account_id: '99' }), 403);
  assert.equal(await authorize({ ...binding, user_id: '99' }), 403);
  assert.equal(await authorize({}), 403);
  assert.equal(await authorize(binding, '5m'), 403);
});
