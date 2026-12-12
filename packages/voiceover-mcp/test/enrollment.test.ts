import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readEnrollment, serviceConfig, startEnrollment } from '../src/enrollment.ts';

test('enrollment resumes on the same VM and keeps each VM credential private', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'voiceover-enroll-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'first', 'enrollment.json');
  const { saved, link } = startEnrollment(path, 'https://rails.test');
  assert.equal(link.origin, saved.railsUrl);
  assert.equal(
    link.searchParams.get('pairing_token'),
    createHash('sha256').update(saved.secret).digest('base64url'),
  );
  assert.ok(!link.href.includes(saved.secret));
  assert.deepEqual(startEnrollment(path).saved, saved);
  assert.throws(() => startEnrollment(path, 'https://other.test'));
  assert.notEqual(
    startEnrollment(join(dir, 'second', 'enrollment.json')).saved.secret,
    saved.secret,
  );
  const renewed = startEnrollment(path, saved.railsUrl, saved.secret);
  assert.notEqual(renewed.link.href, link.href);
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
