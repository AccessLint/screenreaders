#!/usr/bin/env node
import { errorMessage } from './session';
import { getVoiceOverLockStatus, recoverVoiceOverLock } from './desktop-lock';

const [command, runId, ...args] = process.argv.slice(2);

try {
  if (!args.length && command === 'status' && runId === undefined) {
    console.log(JSON.stringify(getVoiceOverLockStatus(), null, 2));
  } else if (!args.length && command === 'recover' && runId) {
    console.log(JSON.stringify(recoverVoiceOverLock(runId), null, 2));
  } else {
    throw new Error('Usage: voiceover-diagnostics status | recover RUN_ID');
  }
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
