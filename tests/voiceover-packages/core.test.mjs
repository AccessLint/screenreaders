import { openVoiceOver, withVoiceOver } from '@accesslint/voiceover';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('the packed SDK loads its session APIs from ESM and CommonJS', () => {
  const sdk = require('@accesslint/voiceover');
  assert.equal(typeof openVoiceOver, 'function');
  assert.equal(typeof withVoiceOver, 'function');
  assert.equal(sdk.openVoiceOver, openVoiceOver);
  assert.equal(sdk.withVoiceOver, withVoiceOver);
});
