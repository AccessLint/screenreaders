import {
  attachVoiceOverToWebKit, captureVoiceOver, openVoiceOver, withWebKitVoiceOver, withVoiceOver,
} from '@accesslint/voiceover';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';

test('the packed library supports both Node module loaders and includes its XCTest project', async () => {
  const require = createRequire(import.meta.url);
  assert.equal(require('@accesslint/voiceover').captureVoiceOver, captureVoiceOver);
  assert.equal(require('@accesslint/voiceover').openVoiceOver, openVoiceOver);
  assert.equal(require('@accesslint/voiceover').attachVoiceOverToWebKit, attachVoiceOverToWebKit);
  assert.equal(require('@accesslint/voiceover').withWebKitVoiceOver, withWebKitVoiceOver);
  assert.equal(require('@accesslint/voiceover').withVoiceOver, withVoiceOver);
  const entry = import.meta.resolve('@accesslint/voiceover');
  const project = new URL('../native/VoiceOverRunner.xcodeproj/', entry);
  await access(new URL('project.pbxproj', project));
  await access(new URL('xcshareddata/xcschemes/VoiceOverRunner.xcscheme', project));
  await access(new URL('../RunnerProtocol.swift', project));
  await access(new URL('../RunnerSocket.swift', project));
  await access(new URL('../VoiceOverUITests.swift', project));
});

test('unsupported hosts fail before starting a capture', { skip: process.platform === 'darwin' }, async () => {
  await assert.rejects(captureVoiceOver('https://example.com'), {
    message: '@accesslint/voiceover requires an Apple silicon Mac.',
  });
});
