import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  acquireDesktopLock,
  inspectDesktopLock,
  recoverDesktopLock,
  writeDesktopRecord,
  type DesktopRecord,
} from '../src/desktop-lock';
import { createDesktopRun } from '../src/desktop-runner';

function fixture() {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'accesslint-lock-test-'));

  return { cache, directory: path.join(cache, 'desktop.lock') };
}

async function exitedPid() {
  const child = spawn(process.execPath, ['-e', '']);
  const [code] = await once(child, 'exit');
  if (code !== 0 || !child.pid) {
    throw new Error('Could not create a test owner.');
  }

  return child.pid;
}

test.each([
  ['missing', undefined],
  ['malformed', '{'],
  ['incomplete', '{"version":1}'],
  [
    'from the retired browser runner',
    JSON.stringify({
      version: 1,
      runId: 'run-old',
      ownerPid: process.pid,
      xcodebuild: null,
      browser: process.pid,
      voiceover: { state: 'restored' },
    }),
  ],
])('reports cleanup-unverified when the desktop record is %s', (_description, contents) => {
  const { cache, directory } = fixture();

  try {
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'pid'), String(process.pid));
    fs.writeFileSync(path.join(directory, 'session'), path.join(cache, 'run-old'));
    if (contents !== undefined) {
      fs.writeFileSync(path.join(directory, 'state.json'), contents);
    }

    expect(inspectDesktopLock(cache)).toEqual({
      state: 'cleanup-unverified',
      detail: 'The lock has no complete cleanup record.',
    });
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== 'darwin')(
  'keeps the live writer and a successor protected',
  async () => {
    const { cache, directory } = fixture();
    try {
      const lease = acquireDesktopLock(cache);
      const run = createDesktopRun(lease);
      const active = inspectDesktopLock(cache);
      expect(active.state).toBe('active');
      const { runId } = active;
      if (!runId) {
        throw new Error('Missing test run ID.');
      }

      try {
        expect(() => acquireDesktopLock(cache)).toThrow(/locked/);
        expect(() => recoverDesktopLock(cache, runId)).toThrow(/locked/);
      } finally {
        run.finish('Finished test capture.');
      }

      fs.mkdirSync(directory);
      writeDesktopRecord(directory, {
        version: 1,
        runId: 'run-successor',
        ownerPid: await exitedPid(),
        xcodebuild: null,
        browser: 'closed',
        voiceover: { state: 'restored' },
      });
      expect(() => recoverDesktopLock(cache, runId)).toThrow(/run-successor/);
      expect(recoverDesktopLock(cache, 'run-successor').state).toBe('recovered');
      expect(inspectDesktopLock(cache)).toEqual({ state: 'free' });
      expect(
        fs.existsSync(path.join(cache, 'recovered-desktop-lock-run-successor', 'state.json')),
      ).toBe(true);
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== 'darwin')(
  'checks surviving processes and the original graphical state before recovery',
  async () => {
    const { cache, directory } = fixture();
    try {
      const ownerPid = await exitedPid();
      const record = {
        version: 1,
        runId: 'run-aborted',
        ownerPid,
        xcodebuild: null,
        browser: 'closed',
        voiceover: { state: 'settled', initiallyEnabled: true, session: 42 },
      } satisfies DesktopRecord;
      const originalDesktop = () => ({
        session: 42,
        voiceOverEnabled: true,
        voiceOverRunning: true,
      });
      fs.mkdirSync(directory);

      writeDesktopRecord(directory, { ...record, runnerPid: process.pid });
      expect(() => recoverDesktopLock(cache, record.runId, originalDesktop)).toThrow(/XCTest/);
      writeDesktopRecord(directory, { ...record, browser: 'safari-pending' });
      expect(() => recoverDesktopLock(cache, record.runId, originalDesktop)).toThrow(
        /WebDriver session did not report verified teardown/,
      );
      writeDesktopRecord(directory, {
        ...record,
        voiceover: { ...record.voiceover, state: 'pending' },
      });
      expect(() => recoverDesktopLock(cache, record.runId, originalDesktop)).toThrow(
        /startup did not report/,
      );

      writeDesktopRecord(directory, record);
      expect(() =>
        recoverDesktopLock(cache, record.runId, () => ({ ...originalDesktop(), session: 41 })),
      ).toThrow(/graphical session/);
      expect(() =>
        recoverDesktopLock(cache, record.runId, () => ({
          ...originalDesktop(),
          voiceOverEnabled: false,
        })),
      ).toThrow(/initial enabled state/);
      expect(fs.existsSync(directory)).toBe(true);
      expect(recoverDesktopLock(cache, record.runId, originalDesktop).state).toBe('recovered');
      expect(fs.existsSync(directory)).toBe(false);
    } finally {
      fs.rmSync(cache, { recursive: true, force: true });
    }
  },
);
