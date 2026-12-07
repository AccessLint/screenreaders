import { openVoiceOver, withVoiceOver } from '@accesslint/voiceover';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('the packed SDK supports both Node module loaders and contains only the companion client', async () => {
  const sdk = require('@accesslint/voiceover');
  assert.equal(sdk.openVoiceOver, openVoiceOver);
  assert.equal(sdk.withVoiceOver, withVoiceOver);
  assert.deepEqual(Object.keys(sdk).sort(), [
    'VoiceOverCommandError',
    'VoiceOverStartupError',
    'openVoiceOver',
    'withVoiceOver',
  ]);
  assert.throws(() => require.resolve('@accesslint/voiceover/macos'), {
    code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  });

  const entry = import.meta.resolve('@accesslint/voiceover');
  const files = await readdir(new URL('../../../', entry));
  assert.ok(files.includes('lib'));
  assert.ok(!files.includes('native'));
  assert.ok(!files.includes('companion'));
});
