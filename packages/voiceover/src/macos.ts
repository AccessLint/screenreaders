import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { runScript } from './apple-script';
import { companionAccess, companionDiagnostic } from './companion-client';

export { voiceOverActionInput } from './desktop-actions';
export { pairVoiceOverCompanion } from './companion-client';

const run = promisify(execFile);
const helperTimeout = 5_000;

const permissionsSchema = z.object({
  accessibilityTrusted: z.boolean(),
  systemEvents: z.int(),
  voiceOver: z.int(),
});
const automationResults: Partial<Record<number, string>> = {
  0: 'allowed',
  [-1743]: 'denied',
  [-1744]: 'consent required',
  [-600]: 'target not running',
};

function describeAutomation(status: number) {
  return { status, result: automationResults[status] ?? 'unknown' };
}

function requireMacOS() {
  if (process.platform !== 'darwin') {
    throw new Error('Use an interactive macOS desktop.');
  }
}

export async function checkVoiceOverRunning({ signal }: { signal?: AbortSignal } = {}) {
  requireMacOS();
  const status = await runScript('observe.applescript', ['status'], { signal });
  if (status !== 'on' && status !== 'off') {
    throw new Error('VoiceOver status is unavailable.');
  }

  return status === 'on';
}

export async function checkVoiceOverPermissions({ signal }: { signal?: AbortSignal } = {}) {
  requireMacOS();
  const helper = join(__dirname, '..', 'native', 'CheckPermissions.js');
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', helper], {
    timeout: helperTimeout,
    signal,
  });
  const { accessibilityTrusted, systemEvents, voiceOver } = permissionsSchema.parse(
    JSON.parse(stdout),
  );

  return {
    accessibilityTrusted,
    systemEvents: describeAutomation(systemEvents),
    voiceOver: describeAutomation(voiceOver),
  };
}

export type VoiceOverPermissions = Awaited<ReturnType<typeof checkVoiceOverPermissions>>;

export async function getVoiceOverRunning({ signal }: { signal?: AbortSignal } = {}) {
  const access = companionAccess();

  return access
    ? companionDiagnostic<boolean>(access, 'running', signal)
    : checkVoiceOverRunning({ signal });
}

export async function getVoiceOverPermissions({ signal }: { signal?: AbortSignal } = {}) {
  const access = companionAccess();

  return access
    ? companionDiagnostic<VoiceOverPermissions>(access, 'permissions', signal)
    : checkVoiceOverPermissions({ signal });
}
