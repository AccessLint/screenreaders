import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { VoiceOverSession } from '@accesslint/voiceover';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createGatewayLeases } from '../src/gateway-leases.ts';
import { runStdio } from '../src/stdio.ts';

test('stdio reserves the desktop until cleanup on client EOF', { timeout: 8000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voiceover-stdio-'));
  const target = 'https://fixture.test/';
  const cleanup = {
    status: 'verified',
    browser: 'closed',
    voiceover: 'unchanged',
    reason: 'Closed',
  } as const;
  let closes = 0;
  const open = async (): Promise<VoiceOverSession> => ({
    url: target,
    signal: new AbortController().signal,
    capabilities: ['read', 'move'],
    async currentSpeech() {
      return 'Fixture';
    },
    async move() {
      throw new Error('Use the command interface');
    },
    async window() {
      throw new Error('No desktop required');
    },
    receipt() {},
    async run() {
      return { outcome: 'completed', dispatch: 'sent', speech: 'Fixture', source: 'cursor-text' };
    },
    status() {
      return { phase: 'ready', expiresAt: Date.now() + 60_000 };
    },
    async close() {
      closes++;

      return cleanup;
    },
  });
  const connections: Array<() => Promise<void>> = [];
  t.after(async () => {
    await Promise.all(connections.map((close) => close()));
    await rm(dir, { recursive: true, force: true });
  });

  async function connect() {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines = createInterface({ input: output })[Symbol.asyncIterator]();
    const done = runStdio(
      createGatewayLeases(dir, target, open),
      new StdioServerTransport(input, output),
    );
    const close = async () => {
      input.end();
      await done;
      output.end();
    };
    connections.push(close);
    let id = 0;
    async function request(method: string, params: object) {
      id++;
      input.write(JSON.stringify({ jsonrpc: '2.0', method, id, params }) + '\n');
      const line = await lines.next();
      assert.ok(!line.done);
      const reply = JSON.parse(line.value);
      assert.equal(reply.id, id);
      assert.ok(!reply.error, JSON.stringify(reply.error));

      return reply.result;
    }
    await request('initialize', {
      protocolVersion: '2025-11-25',
      clientInfo: { name: 'test', version: '1' },
      capabilities: {},
    });
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');

    return {
      close,
      async call(tool: string, args: object) {
        return (await request('tools/call', { name: 'voiceover_session_' + tool, arguments: args }))
          .structuredContent;
      },
    };
  }
  const first = await connect();
  const second = await connect();
  assert.equal((await first.call('open', { url: target + 'outside' })).outcome, 'blocked');
  const opened = await first.call('open', { url: target });
  assert.equal(opened.outcome, 'opened');
  const session = { sessionId: opened.sessionId };
  assert.equal((await second.call('status', session)).outcome, 'missing');
  assert.equal((await second.call('open', { url: target })).outcome, 'busy');
  const read = await first.call('command', {
    ...session,
    commandId: 'read',
    command: { kind: 'read' },
  });
  assert.equal(read.speech, 'Fixture');
  await first.close();
  assert.equal(closes, 1);
  assert.deepEqual(await readdir(dir), []);
  assert.equal((await second.call('open', { url: target })).outcome, 'opened');
  await second.close();
  assert.equal(closes, 2);
});
