import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { pairHosted, readEnrollment, serviceConfig, startEnrollment } from '../src/enrollment.ts';

test('enrollment resumes on the same VM and keeps each VM credential private', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voiceover-enroll-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'first', 'enrollment.json');
  const { saved, link } = startEnrollment(path, 'https://rails.test');
  assert.equal(link.href, 'https://rails.test/settings/voiceover_workers');
  assert.ok(!link.href.includes(saved.secret));
  assert.deepEqual(startEnrollment(path).saved, saved);
  assert.throws(() => startEnrollment(path, 'https://other.test'));
  assert.notEqual(
    startEnrollment(join(dir, 'second', 'enrollment.json')).saved.secret,
    saved.secret,
  );
  const renewed = startEnrollment(path, saved.railsUrl, saved.secret);
  assert.notEqual(renewed.saved.secret, saved.secret);
  assert.equal(renewed.link.origin, saved.railsUrl);
  assert.deepEqual(startEnrollment(path).saved, renewed.saved);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await chmod(path, 0o644);
  assert.throws(() => readEnrollment(path));
  const config = serviceConfig(path, {
    worker_id: '1',
    account_id: '2',
    user_id: '3',
    test_url: 'https://fixture.test',
    resource: 'https://vm.test/mcp',
    connector_url: 'https://connector.test',
    reservation: null,
    can_release_idle: false,
  });
  assert.equal(config.port, 18443);
  assert.equal(config.oauth.issuer, 'https://connector.test/voiceover-gateway');
  assert.equal(config.binding.worker_id, '1');
});

const approval = 'https://app.accesslint.com/settings/voiceover_workers';

function grant(userCode: string, link = approval) {
  return Response.json({
    device_code: 'private'.repeat(6),
    user_code: userCode,
    verification_uri: link,
    expires_in: 300,
    interval: 1,
  });
}

async function hostedFixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'voiceover-pair-test-'));
  const path = join(dir, 'enrollment.json');
  const original = globalThis.fetch;
  const responses: Response[] = [];
  const requests: Request[] = [];
  globalThis.fetch = async (input, init) => {
    requests.push(new Request(input, init));
    const response = responses.shift();
    assert.ok(response);

    return response;
  };
  t.after(() => {
    globalThis.fetch = original;

    return rm(dir, { recursive: true, force: true });
  });

  async function pair(...replies: Response[]) {
    responses.push(...replies);
    const output: string[] = [];
    const ready = await pairHosted(path, (line) => output.push(line));
    assert.equal(ready, output.at(-1) === 'ready');
    assert.equal(responses.length, 0);

    return output;
  }

  return { path, requests, pair };
}

test('hosted pairing exposes only the user code and progress and resumes without another grant', async (t) => {
  const { path, pair, requests } = await hostedFixture(t);
  const assigned = {
    worker_id: '1',
    user_id: '2',
    account_id: '3',
    resource: 'https://private.test/mcp',
    connector_url: 'https://connector.test',
    tunnel_token: 'private',
    reservation: null,
    can_release_idle: false,
  };
  const output = await pair(
    new Response(null, { status: 401 }),
    grant('ABCD1234'),
    Response.json({ access_token: 'private', token_type: 'Bearer', scope: 'voiceover:enroll' }),
    new Response(null, { status: 201 }),
    Response.json(assigned),
  );
  const authorization = requests.find(({ url }) => url.endsWith('/oauth/authorize_device'));
  assert.ok(authorization);
  const grantParams = new URLSearchParams(await authorization.text());
  assert.equal(grantParams.get('client_id'), 'accesslint-screen-reader-lab');
  assert.match(output[0] ?? '', /^code ABCD1234 \d{13}$/);
  assert.deepEqual(output.slice(1), ['approved', 'ready']);
  assert.equal(readEnrollment(path).registered, true);
  assert.deepEqual(await pair(Response.json(assigned)), ['approved', 'ready']);
  assert.deepEqual(await pair(new Response(null, { status: 401 })), ['revoked']);
});

test('hosted pairing clears denied or expired grants before retry', async (t) => {
  const { path, pair } = await hostedFixture(t);
  for (const [code, error, reason] of [
    ['FIRST123', 'access_denied', 'denied'],
    ['NEXT1234', 'expired_token', 'expired'],
  ] as const) {
    const output = await pair(
      new Response(null, { status: 401 }),
      grant(code),
      Response.json({ error, error_description: 'private' }, { status: 400 }),
    );
    assert.match(output[0] ?? '', new RegExp(`^code ${code} \\d{13}$`));
    assert.deepEqual(output.slice(1), [reason]);
    assert.equal(readEnrollment(path).pending, undefined);
  }
});

test('hosted pairing refuses other issuers and unexpected approval links', async (t) => {
  const { path, pair, requests } = await hostedFixture(t);
  startEnrollment(path, 'https://other.test');
  assert.deepEqual(await pair(), ['failed']);
  assert.equal(requests.length, 0);
  await rm(path);
  assert.deepEqual(
    await pair(new Response(null, { status: 401 }), grant('ABCD1234', `${approval}?private`)),
    ['failed'],
  );
  assert.equal(readEnrollment(path).pending, undefined);
});
