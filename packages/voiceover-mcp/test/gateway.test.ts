import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type {
  VoiceOverCleanup,
  VoiceOverCommandReceipt,
  VoiceOverSession,
} from '@accesslint/voiceover';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createGatewayHandler } from '../src/gateway-handler.ts';
import { metadataPath } from '../src/gateway-oauth.ts';

test('an OAuth caller opens, reads, and closes its hosted VoiceOver session over MCP', async (t) => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'voiceover-gateway-test-'));
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const keys = { keys: [{ ...(await exportJWK(publicKey)), kid: 'test' }] };
  let gateway: ReturnType<typeof createGatewayHandler>;
  let endDesktopSession: (() => void) | undefined;
  const calls: string[] = [];
  const binding = { worker_id: '11', account_id: '12', user_id: '13' };
  const navigations: unknown[] = [];
  const open: Parameters<typeof createGatewayHandler>[1] = async (url, { navigation }) => {
    navigations.push(navigation);
    assert.equal(url.href, target);
    calls.push('open');
    const lifecycle = new AbortController();
    endDesktopSession = () => lifecycle.abort();
    let cleanup: VoiceOverCleanup | undefined;

    const receipts = new Map<string, VoiceOverCommandReceipt>();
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
      async preview() {
        return '/9j/remote';
      },
      async window() {
        throw new Error('Window verification belongs to the engine.');
      },
      receipt(id) {
        return receipts.get(id);
      },
      async run({ id, command }) {
        const prior = receipts.get(id);
        if (prior) {
          return prior;
        }
        calls.push(command.kind);
        const receipt = {
          outcome: 'completed',
          dispatch: 'sent',
          source: command.kind === 'read' ? 'cursor-text' : 'move-announcement',
          speech: command.kind === 'read' ? 'Example heading level 1' : 'visited link Example',
          cursorText: command.kind === 'read' ? 'Example heading level 1' : 'Example visited link',
          lastPhrase: command.kind === 'read' ? 'heading level 1 Example' : 'visited link Example',
        } as const;
        receipts.set(id, receipt);

        return receipt;
      },
      status() {
        return { phase: cleanup ? 'closed' : 'ready', expiresAt: Date.now() + 10_000, cleanup };
      },
      async close() {
        calls.push('close');
        cleanup = {
          status: 'verified',
          browser: 'closed',
          voiceover: 'unchanged',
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
  const config = {
    resource,
    oauth: { issuer, jwksUrl: `${base}/jwks` },
    stateDirectory,
    port: address.port,
    binding,
  };
  gateway = createGatewayHandler({ ...config, testUrl: target }, open);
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

  async function token(subject: string, rules?: string[]) {
    return await new SignJWT({
      ...binding,
      ...(rules && {
        target_hash: createHash('sha256').update(target).digest('hex'),
        policy_hash: createHash('sha256').update(rules.join('\n')).digest('hex'),
      }),
      session_id: randomUUID(),
      open_until: Math.floor(Date.now() / 1000) + 30,
      scope: 'voiceover:run',
      client_id: 'accesslint-connector',
    })
      .setProtectedHeader({ typ: 'at+jwt', alg: 'RS256', kid: 'test' })
      .setIssuer(issuer)
      .setAudience(resource)
      .setSubject(subject)
      .setIssuedAt()
      .setJti('test-token')
      .setExpirationTime('1m')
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

  async function client(subject: string, rules?: string[]) {
    const client = new Client({ name: 'gateway-test', version: '1' });
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${await token(subject, rules)}` } },
      }),
    );

    return async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, undefined, JSON.stringify(result));

      if (name === 'voiceover_session_view' || name === 'voiceover_session_preview') {
        assert.deepEqual(result.content, []);
        assert.equal(result.structuredContent, undefined);
        assert.ok(result._meta);

        return result._meta;
      }

      return result.structuredContent as Record<string, unknown>;
    };
  }

  const owner = await client('alice');
  const other = await client('bob');
  assert.equal(
    (await owner('voiceover_session_open', { url: `${target}?different=1` })).outcome,
    'blocked',
  );
  assert.equal(
    (await owner('voiceover_session_open', { url: 'https://elsewhere.example.test/' })).outcome,
    'blocked',
  );
  const opened = await owner('voiceover_session_open', { url: target });
  assert.equal(opened.outcome, 'opened');
  const session = { sessionId: opened.sessionId };
  const enable = { ...session, enabled: true };
  assert.equal((await other('voiceover_session_preview', enable)).watching, false);
  assert.equal((await owner('voiceover_session_view', session)).frame, undefined);
  assert.equal((await owner('voiceover_session_preview', enable)).frame, '/9j/remote');
  assert.equal((await other('voiceover_session_view', session)).frame, undefined);
  assert.equal((await owner('voiceover_session_view', session)).frame, '/9j/remote');
  await owner('voiceover_session_preview', { ...session, enabled: false });
  const activate = {
    ...session,
    commandId: 'activate',
    command: { kind: 'act', action: 'vo-activate' },
  };
  assert.equal((await other('voiceover_session_command', activate)).outcome, 'missing');
  const unsupported = await owner('voiceover_session_command', activate);
  assert.equal(unsupported.outcome, 'blocked');
  assert.equal(unsupported.dispatch, 'not-sent');
  const rotor = { ...session, commandId: 'rotor', command: { kind: 'rotor', action: 'open' } };
  assert.equal((await owner('voiceover_session_command', rotor)).dispatch, 'not-sent');
  const read = { ...session, commandId: 'read', command: { kind: 'read' } };
  assert.equal((await other('voiceover_session_command', read)).outcome, 'missing');
  const item = await owner('voiceover_session_command', read);
  assert.equal(item.speech, 'Example heading level 1');
  assert.equal(item.cursorText, 'Example heading level 1');
  assert.equal(item.lastPhrase, 'heading level 1 Example');
  const move = { ...session, commandId: 'move', command: { kind: 'move', direction: 'forward' } };
  const moved = await owner('voiceover_session_command', move);
  assert.equal(moved.source, 'move-announcement');
  assert.equal(moved.speech, 'visited link Example');
  assert.equal(moved.cursorText, 'Example visited link');
  assert.equal(moved.lastPhrase, 'visited link Example');
  assert.deepEqual(await owner('voiceover_session_command', move), moved);

  await owner('voiceover_session_close', session);
  for (let attempt = 0; attempt < 50; attempt++) {
    const closed = await owner('voiceover_session_status', session);
    if (closed.phase === 'closed') {
      assert.deepEqual(closed.cleanup, {
        status: 'verified',
        browser: 'closed',
        voiceover: 'unchanged',
      });
      assert.deepEqual(await readdir(stateDirectory), []);
      assert.deepEqual(calls, ['open', 'read', 'move', 'close']);
      assert.equal((await owner('voiceover_session_open', { url: target })).outcome, 'blocked');
      const domains = ['tests.example.test', '*.example.org'];
      const next = await client('alice', domains);
      assert.equal((await next('voiceover_session_open', { url: target })).outcome, 'blocked');
      gateway.updateTargets({ ...config, testTargets: domains });
      const unsigned = await client('alice');
      assert.equal((await unsigned('voiceover_session_open', { url: target })).outcome, 'blocked');
      const reopened = await next('voiceover_session_open', { url: target });
      assert.equal(reopened.outcome, 'opened');
      assert.deepEqual(navigations, ['exact-url', { domains }]);
      endDesktopSession?.();
      for (let retry = 0; retry < 50; retry++) {
        const status = await owner('voiceover_session_status', { sessionId: reopened.sessionId });
        if (status.phase === 'closed') {
          assert.deepEqual(status.cleanup, closed.cleanup);
          assert.deepEqual(await readdir(stateDirectory), []);
          assert.deepEqual(calls, ['open', 'read', 'move', 'close', 'open', 'close']);

          return;
        }
        await delay(10);
      }

      assert.fail('Desktop focus loss did not release the hosted session');
    }
    await delay(10);
  }
  assert.fail('No closed receipt');
});
