import { lstatSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { checkVoiceOverPermissions, createVoiceOverReservation } from '@accesslint/voiceover';
import { checkIn, checkRegistration, readEnrollment, startEnrollment } from './enrollment.js';
import { pauseWorker, switchWorker } from './worker-service.js';

type SyncOptions = {
  build: number;
  resume: boolean;
  request?: NonNullable<Parameters<typeof checkVoiceOverPermissions>[0]>['request'];
};

async function checkAssignment(path: string) {
  const enrollment = readEnrollment(path);
  if (!enrollment.registered) {
    return 'worker_unknown';
  }
  const signal = AbortSignal.timeout(15_000);
  let reply = await checkIn(enrollment, {}, signal).catch(() => undefined);
  if (reply?.status === 200 && reply.assignment.reservation && reply.assignment.can_release_idle) {
    const idle = { reservation: reply.assignment.reservation, idle: true };
    reply = await checkIn(enrollment, idle, signal).catch(() => undefined);
  }

  if (reply?.status === 401) {
    return 'pairing_revoked';
  }

  if (reply?.status !== 200) {
    return 'connection_unconfirmed';
  }

  if (reply.assignment.reservation) {
    return 'busy';
  }

  return 'ready';
}

async function withWorkerDesktop<T>(
  path: string,
  root: string,
  reserve: typeof createVoiceOverReservation,
  recover: boolean,
  run: (worker: { digest: string; directory: string }) => Promise<T>,
) {
  const directory = dirname(path);
  const digest = basename(root);
  if (!/^[0-9a-f]{64}$/.test(digest) || root !== join(directory, 'workers', digest)) {
    return 'worker_unknown';
  }
  const desktop = reserve(join(directory, 'desktop'));
  if (recover && !desktop.idle({ recoverLock: true })) {
    return 'busy';
  }

  try {
    desktop.acquire('worker-update');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'VOICEOVER_DESKTOP_BUSY') {
      return 'busy';
    }

    return 'recovery_required';
  }

  try {
    if (
      lstatSync(join(directory, '../VoiceOverMCP/desktop/desktop.lease'), {
        throwIfNoEntry: false,
      }) ||
      lstatSync(join(directory, '../../../Caches/com.accesslint.voiceover/desktop.lock'), {
        throwIfNoEntry: false,
      })
    ) {
      return 'busy';
    }

    return await run({ digest, directory });
  } finally {
    desktop.release();
  }
}

export async function renewWorker(
  path: string,
  root: string,
  build: number,
  operations = { reserve: createVoiceOverReservation, pause: pauseWorker },
) {
  const registration = await checkRegistration(path);
  if (registration.state !== 'pairing_revoked') {
    return registration.state === 'paired' ? 'connection_unconfirmed' : registration.state;
  }
  const { saved } = registration;
  try {
    return await withWorkerDesktop(path, root, operations.reserve, true, async (worker) => {
      const current = readEnrollment(path);
      if (
        !current.registered ||
        current.secret !== saved.secret ||
        current.railsUrl !== saved.railsUrl
      ) {
        return 'worker_unknown';
      }
      const result = await operations.pause({ ...worker, build });
      if (result !== 'paused') {
        return result;
      }
      startEnrollment(path, saved.railsUrl, saved.secret);

      return 'unpaired';
    });
  } catch {
    return 'recovery_required';
  }
}

export async function syncWorker(
  path: string,
  root: string,
  { build, resume, request }: SyncOptions,
  operations = {
    reserve: createVoiceOverReservation,
    permissions: checkVoiceOverPermissions,
    activate: switchWorker,
  },
) {
  return withWorkerDesktop(path, root, operations.reserve, false, async (worker) => {
    const assignment = await checkAssignment(path);
    if (assignment !== 'ready') {
      return assignment;
    }
    const permission = await operations
      .permissions({ preview: true, request })
      .catch(() => undefined);
    if (!permission) {
      return 'permission_check_failed';
    }

    if (permission !== 'verified') {
      return permission;
    }

    return operations.activate({ ...worker, build, resume });
  });
}
