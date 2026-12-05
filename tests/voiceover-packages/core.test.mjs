import { captureVoiceOver } from '@accesslint/voiceover';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';

test('the packed library supports both Node module loaders and includes its XCTest project', async () => {
  const require = createRequire(import.meta.url);
  assert.equal(require('@accesslint/voiceover').captureVoiceOver, captureVoiceOver);
  const entry = import.meta.resolve('@accesslint/voiceover');
  await access(new URL('../native/VoiceOverRunner.xcodeproj/project.pbxproj', entry));
  await assert.rejects(captureVoiceOver('relative-url'), /Provide an absolute HTTP or HTTPS URL/);
});

test('unsupported hosts fail before starting a capture', { skip: process.platform === 'darwin' }, async () => {
  await assert.rejects(captureVoiceOver('https://example.com'), /VoiceOver requires an Apple silicon Mac/);
});
