import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { hostedPolicy, targetsSchema } from '../src/hosted-policy.ts';

function claims(url: string, rules: string[]) {
  return {
    targetHash: createHash('sha256').update(url).digest('hex'),
    policyHash: createHash('sha256').update(rules.join('\n')).digest('hex'),
  };
}

test('a single page stays literal during upgrades and verifies any supplied hashes', () => {
  const page = 'http://localhost:3000/fixture?demo=1';
  const authorize = hostedPolicy({ testUrl: page });
  assert.equal(authorize(page), 'exact-url');
  assert.equal(authorize(page + '2'), undefined);
  assert.equal(authorize(page, claims(page, [page])), 'exact-url');
  assert.equal(authorize(page, claims(page, ['*'])), undefined);
  assert.equal(authorize(page, { targetHash: claims(page, [page]).targetHash }), undefined);
});

test('expanded rules require the reserved URL and current policy, and keep literal pages pinned', () => {
  const page = 'http://localhost:3000/fixture';
  const domains = ['Example.com', '*.example.org'];
  const rules = [...domains, page];
  const authorize = hostedPolicy({ testTargets: rules });
  const url = 'https://a.b.example.org/demo';
  assert.equal(authorize(url), undefined);
  assert.equal(authorize(url, claims(page, rules)), undefined);
  assert.equal(authorize(url, claims(url, domains)), undefined);
  assert.deepEqual(authorize(url, claims(url, rules)), { domains });
  assert.equal(authorize(page, claims(page, rules)), 'exact-url');
  for (const blocked of [
    'https://example.org/',
    'https://badexample.org/',
    'https://example.com:8443/',
    'http://example.com/',
    'https://www.example.com/',
    page + '/other',
  ]) {
    assert.equal(authorize(blocked, claims(blocked, rules)), undefined);
  }
});

test('unrestricted access is explicit and still requires web URLs without credentials', () => {
  const rules = ['*'];
  const authorize = hostedPolicy({ testTargets: rules });
  const local = 'http://[::1]:3000/';
  assert.deepEqual(authorize(local, claims(local, rules)), { domains: rules });
  for (const url of ['file:///fixture', 'https://@example.com', 'https://user:pass@example.com']) {
    assert.equal(authorize(url, claims(url, rules)), undefined);
  }

  for (const invalid of [[], ['*', 'example.com'], ['*.co.uk'], ['*.github.io'], ['127.0.0.1']]) {
    assert.equal(targetsSchema.safeParse(invalid).success, false);
  }
});
