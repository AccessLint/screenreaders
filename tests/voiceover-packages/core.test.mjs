import { openVoiceOver, voiceOverActions, withVoiceOver } from '@accesslint/voiceover';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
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

test('the packed SDK exports the labelled actions from ESM and CommonJS', () => {
  const sdk = require('@accesslint/voiceover');
  assert.equal(sdk.voiceOverActions, voiceOverActions);
  assert.deepEqual(voiceOverActions, {
    Tab: 'tab',
    'Shift+Tab': 'shift-tab',
    'Left Arrow': 'left',
    'Right Arrow': 'right',
    'Up Arrow': 'up',
    'Down Arrow': 'down',
    Return: 'return',
    Escape: 'escape',
    'VO+Space': 'vo-activate',
    'VO+Left Arrow': 'vo-previous',
    'VO+Right Arrow': 'vo-next',
    'VO+Shift+Down Arrow': 'vo-interact',
    'VO+Shift+Up Arrow': 'vo-stop-interacting',
    'VO+Shift+F4': 'vo-to-keyboard',
    'VO+U': 'vo-rotor',
    'Type test text': 'type-test-text',
  });
});

test('the packed SDK includes the native runner, observation and recovery sources', () => {
  const native = join(dirname(require.resolve('@accesslint/voiceover')), '..', 'native');
  for (const file of [
    'VoiceOverRunner.xcodeproj/project.pbxproj',
    'VoiceOverRunner.xcodeproj/xcshareddata/xcschemes/VoiceOverRunner.xcscheme',
    'VoiceOverUITests.swift',
    'VoiceOverCursor.swift',
    'RunnerProtocol.swift',
    'RunnerSocket.swift',
    'VoiceOverBundleIdentifier.plist',
    'VoiceOverAppleEvents.swift',
    'ObserveVoiceOver.swift',
    'CheckDesktop.swift',
    'send-key.applescript',
  ]) {
    assert.ok(existsSync(join(native, file)), file);
  }
});
