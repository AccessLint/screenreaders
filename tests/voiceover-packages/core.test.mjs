import {
  getVoiceOverLockStatus,
  openVoiceOver,
  recoverVoiceOverLock,
  withVoiceOver,
} from '@accesslint/voiceover';
import { getVoiceOverRunning, voiceOverActionInput } from '@accesslint/voiceover/macos';
import assert from 'node:assert/strict';
import { access, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('the packed library supports both Node module loaders and includes its XCTest project', async () => {
  assert.equal('captureVoiceOver' in require('@accesslint/voiceover'), false);
  assert.equal(require('@accesslint/voiceover').getVoiceOverLockStatus, getVoiceOverLockStatus);
  assert.equal(require('@accesslint/voiceover').openVoiceOver, openVoiceOver);
  assert.equal(require('@accesslint/voiceover').recoverVoiceOverLock, recoverVoiceOverLock);
  assert.equal(require('@accesslint/voiceover').withVoiceOver, withVoiceOver);
  const entry = import.meta.resolve('@accesslint/voiceover');
  const files = await readdir(new URL('.', entry));
  assert.ok(files.includes('voiceover.js'));
  assert.ok(files.includes('safari-target.js'));
  assert.ok(!files.includes('webkit-attachment.js'));
  assert.ok(!files.includes('VoiceOver.js'));
  assert.ok(!files.includes('Commands.js'));
  assert.ok(!files.includes('fixture.js'));
  assert.equal(typeof getVoiceOverRunning, 'function');
  assert.deepEqual(voiceOverActionInput.parse({ action: 'vo-rotor' }), { action: 'vo-rotor' });
  await access(new URL('../native/send-key.applescript', entry));
  await access(new URL('../native/observe.applescript', entry));
  const project = new URL('../native/VoiceOverRunner.xcodeproj/', entry);
  await access(new URL('project.pbxproj', project));
  await access(new URL('xcshareddata/xcschemes/VoiceOverRunner.xcscheme', project));
  await access(new URL('../RunnerProtocol.swift', project));
  await access(new URL('../RunnerSocket.swift', project));
  await access(new URL('../VoiceOverUITests.swift', project));
});
