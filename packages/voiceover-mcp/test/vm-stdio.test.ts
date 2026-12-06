import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { readHandshakeLine } from '../src/vm-stdio.ts';

test('bootstrap reads only its own line when MCP bytes already arrived', async () => {
  const stream = new PassThrough();
  const line = readHandshakeLine(stream, AbortSignal.timeout(1000));
  stream.write('pro');
  stream.end('of\n{"jsonrpc":"2.0"}\n');
  assert.equal(await line, 'proof');
  const remaining: Buffer[] = [];
  for await (const chunk of stream) {
    remaining.push(chunk);
  }
  assert.equal(Buffer.concat(remaining).toString(), '{"jsonrpc":"2.0"}\n');
});

test('bootstrap rejects an oversized or truncated authentication line', async () => {
  const oversized = new PassThrough();
  const first = readHandshakeLine(oversized, AbortSignal.timeout(1000));
  oversized.end('a'.repeat(257));
  await assert.rejects(first, /size limit/);

  const truncated = new PassThrough();
  const second = readHandshakeLine(truncated, AbortSignal.timeout(1000));
  truncated.end('unterminated');
  await assert.rejects(second, /closed during authentication/);
});
