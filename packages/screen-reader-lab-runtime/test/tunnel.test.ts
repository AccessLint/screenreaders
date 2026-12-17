import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { startEnrollment } from '../src/enrollment.ts';
import { metadataPath } from '../src/gateway-oauth.ts';
import { TunnelDnsError, waitForTunnel } from '../src/hosted-service.ts';
import { probeTunnel } from '../src/tunnel.ts';

const resource = 'https://vo-0123456789abcdef01234567.accesslint.com/mcp';
const metadata = new URL(metadataPath, resource);
const signal = new AbortController().signal;

function mockFetch(t: TestContext, fetch: typeof globalThis.fetch) {
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
}

test('a stale guest DNS answer can recover through the same HTTPS metadata endpoint', async (t) => {
  const requests: Request[] = [];
  mockFetch(t, async (input, init) => {
    requests.push(new Request(input, init));
    throw Object.assign(new TypeError('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
  });
  const calls: string[][] = [];
  const result = await probeTunnel(resource, signal, async (args) => {
    calls.push(args);

    return `${JSON.stringify({ resource })}\n200`;
  });
  assert.equal(result, 'ready');
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, metadata.href);
  assert.equal(requests[0]?.redirect, 'error');
  assert.equal(requests[0]?.headers.has('authorization'), false);
  assert.deepEqual(calls, [
    [
      '--disable',
      '--silent',
      '--max-time',
      '5',
      '--doh-url',
      'https://cloudflare-dns.com/dns-query',
      '--write-out',
      '\\n%{http_code}',
      metadata.href,
    ],
  ]);
});

test('the alternative lookup requires a successful response for the assigned resource', async (t) => {
  mockFetch(t, async () => {
    throw new TypeError('fetch failed', {
      cause: Object.assign(new Error(), { code: 'EAI_AGAIN' }),
    });
  });
  for (const response of [
    `${JSON.stringify({ resource })}\n302`,
    `${JSON.stringify({ resource })}\n503`,
    '{"resource":"https://other.test/mcp"}\n200',
    'invalid\n200',
  ]) {
    assert.equal(await probeTunnel(resource, signal, async () => response), 'pending');
  }
  for (const code of [6, 7, 28, 60]) {
    const result = await probeTunnel(resource, signal, async () => {
      throw Object.assign(new Error(), { code });
    });
    assert.equal(result, code === 6 ? 'dns' : 'pending');
  }
});

test('only a managed tunnel lookup failure triggers DNS over HTTPS', async (t) => {
  const calls: string[][] = [];
  const curl = async (args: string[]) => {
    calls.push(args);

    return '';
  };
  mockFetch(t, async () => {
    throw Object.assign(new Error(), { code: 'ENOTFOUND' });
  });
  for (const host of ['vo-123.accesslint.com', `${metadata.host}.test`, `${metadata.host}:8443`]) {
    assert.equal(await probeTunnel(`https://${host}/mcp`, signal, curl), 'dns');
  }
  globalThis.fetch = async () => {
    throw Object.assign(new Error(), { code: 'ECONNREFUSED' });
  };
  assert.equal(await probeTunnel(resource, signal, curl), 'pending');
  globalThis.fetch = async () => Response.json({ resource }, { status: 503 });
  assert.equal(await probeTunnel(resource, signal, curl), 'pending');
  globalThis.fetch = async () => Response.json({ resource: 'https://other.test/mcp' });
  assert.equal(await probeTunnel(resource, signal, curl), 'pending');
  globalThis.fetch = async () => Response.json({ resource });
  assert.equal(await probeTunnel(resource, signal, curl), 'ready');
  assert.deepEqual(calls, []);
});

test('persistent DNS failure ends the wait before the full tunnel timeout', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voiceover-dns-test-'));
  const path = join(dir, 'enrollment.json');
  const now = performance.now;
  t.after(() => {
    performance.now = now;

    return rm(dir, { recursive: true, force: true });
  });
  startEnrollment(path, 'https://rails.test');
  let elapsed = 0;
  let attempts = 0;
  performance.now = () => elapsed;
  mockFetch(t, async (input) => {
    if (String(input) === 'https://rails.test/api/v1/voiceover_worker/tunnel') {
      return Response.json({
        worker_id: '1',
        account_id: '2',
        user_id: '3',
        resource: 'https://vm.test/mcp',
        connector_url: 'https://connector.test',
        test_targets: ['*'],
        reservation: null,
        can_release_idle: false,
      });
    }
    attempts++;
    elapsed += 4500;
    throw Object.assign(new Error(), { code: 'ENOTFOUND' });
  });
  await assert.rejects(waitForTunnel(path), TunnelDnsError);
  assert.equal(attempts, 2);
});
