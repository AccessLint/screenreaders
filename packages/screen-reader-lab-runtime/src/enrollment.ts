import { randomBytes } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod/v4';
import { configSchema } from './config.js';
import { deviceGrant, enrollmentClient, grantRejection, PairingError } from './device-grant.js';

const accessLintOrigin = 'https://app.accesslint.com';
export const origin = z
  .url({ protocol: /^https$/ })
  .refine((value) => new URL(value).origin === value);
const enrollment = z.strictObject({
  railsUrl: origin,
  pending: deviceGrant.optional(),
  registered: z.boolean().optional(),
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const defaultFile = join(
  homedir(),
  'Library/Application Support/AccessLint/ScreenReaderLab/enrollment.json',
);

export function readEnrollment(path: string) {
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o077) !== 0) {
    throw new Error('Enrollment must be a private file owned by the desktop user.');
  }

  const data = readFileSync(path, 'utf8');
  try {
    return enrollment.parse(JSON.parse(data));
  } catch {
    throw new Error('Check the enrollment file or restore a valid copy for this Mac.');
  }
}

type Enrollment = z.infer<typeof enrollment>;
type EnrollmentOptions = { railsUrl?: string; renew?: boolean; hosted?: boolean };
type PairingOutput = (
  line: `code ${string} ${number}` | 'approved' | 'ready' | 'failed' | PairingError['reason'],
) => void;

function saveEnrollment(path: string, value: Enrollment, previousSecret?: string) {
  const directory = dirname(resolve(path));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(directory, '.enrollment-'));
  try {
    const file = join(temporary, 'credential');
    writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
    if (previousSecret) {
      const current = readEnrollment(path);
      if (current.secret !== previousSecret || current.railsUrl !== value.railsUrl) {
        throw new Error('The saved enrollment changed. Run enrollment again.');
      }
      renameSync(file, path);
    } else {
      try {
        linkSync(file, path);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
          throw error;
        }
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function startEnrollment(path: string, requestedOrigin?: string, previousSecret?: string) {
  const railsUrl = origin.parse(requestedOrigin ?? accessLintOrigin);
  saveEnrollment(path, { railsUrl, secret: randomBytes(32).toString('base64url') }, previousSecret);
  const saved = readEnrollment(path);
  if (requestedOrigin && saved.railsUrl !== railsUrl) {
    throw new Error('This enrollment already belongs to a different Rails origin.');
  }
  const link = new URL('/settings/voiceover_workers', saved.railsUrl);

  return { saved, link };
}

function markRegistered(path: string, { railsUrl, secret }: Enrollment) {
  saveEnrollment(path, { railsUrl, secret, registered: true }, secret);
}

async function pair(
  path: string,
  saved: Enrollment,
  link: URL,
  renewal: string,
  report?: PairingOutput,
) {
  if (saved.registered) {
    throw new PairingError('revoked', `AccessLint no longer authorizes this Mac. ${renewal}`);
  }
  const { railsUrl, secret } = saved;
  const client = enrollmentClient(railsUrl);
  const pending =
    saved.pending && saved.pending.expiresAt > Date.now() ? saved.pending : await client.request();
  if (pending.verification_uri !== link.href) {
    throw new Error('Unexpected Mac approval URL from AccessLint.');
  }

  if (pending !== saved.pending) {
    saveEnrollment(path, { railsUrl, secret, pending }, secret);
  }

  if (report) {
    report(`code ${pending.user_code} ${pending.expiresAt}`);
  } else {
    console.error(`Enter ${pending.user_code} at ${link.href} to approve this Mac.`);
  }
  const accessToken = await client.authorize(pending).catch((error: unknown) => {
    const rejection = grantRejection(error);
    if (!rejection && Date.now() < pending.expiresAt) {
      throw error;
    }

    saveEnrollment(path, { railsUrl, secret }, secret);
    throw (
      rejection ??
      new PairingError('expired', 'The verification code expired. Run enrollment again.')
    );
  });
  saveEnrollment(path, { railsUrl, secret }, secret);
  if (!(await client.register(accessToken, secret))) {
    throw new PairingError('revoked', `This Mac has a previous registration. ${renewal}`);
  }
  markRegistered(path, saved);
}

const assigned = z.object({
  worker_id: z.string(),
  account_id: z.string(),
  user_id: z.string(),
  resource: z.string(),
  test_url: z.string().optional(),
  test_targets: z.array(z.string()).optional(),
  connector_url: origin,
  tunnel_token: z.string().min(1).optional(),
  reservation: z.uuid().nullable(),
  can_release_idle: z.boolean(),
});

export async function checkIn(
  saved: Enrollment,
  body: Record<string, unknown>,
  signal: AbortSignal,
) {
  const reply = await fetch(new URL('/api/v1/voiceover_worker/tunnel', saved.railsUrl), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: { Authorization: `Bearer ${saved.secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (reply.status === 401 || reply.status === 202) {
    return { status: reply.status } as const;
  }

  if (reply.status === 503) {
    throw new Error(
      'Tunnel unavailable. Check Settings → Connect a Mac and retry provisioning if it failed.',
    );
  }

  if (reply.status !== 200) {
    throw new Error(`Rails tunnel enrollment returned HTTP ${reply.status}.`);
  }

  return { status: 200, assignment: assigned.parse(await reply.json()) } as const;
}

export async function checkRegistration(path: string) {
  let saved: Enrollment;
  try {
    saved = readEnrollment(path);
  } catch {
    return { state: 'worker_unknown' } as const;
  }
  if (!saved.registered || saved.railsUrl !== accessLintOrigin) {
    return { state: 'worker_unknown' } as const;
  }
  const reply = await checkIn(saved, {}, AbortSignal.timeout(10_000)).catch(() => undefined);
  if (reply?.status === 401) {
    return { state: 'pairing_revoked', saved } as const;
  }

  return { state: reply?.status === 200 ? 'paired' : 'connection_unconfirmed' } as const;
}

async function registerMac(
  path: string,
  { railsUrl, renew, hosted }: EnrollmentOptions,
  report?: PairingOutput,
) {
  const command = hosted ? './scripts/screen-reader-lab hosted connect' : 'voiceover-worker enroll';
  const file = path === defaultFile ? '' : ' --enrollment PATH with the same enrollment path';
  const renewal = `Disconnect this Mac in AccessLint first, then run ${command} --renew${file}.`;
  let { saved, link } = startEnrollment(path, railsUrl);
  let reply = await checkIn(saved, {}, AbortSignal.timeout(10_000));
  if (!report && reply.status === 401 && (renew || !saved.registered) && !process.stderr.isTTY) {
    throw new Error(`Run ${command} in an interactive terminal to see the verification code.`);
  }

  if (renew) {
    if (reply.status !== 401) {
      throw new Error(renewal);
    }
    ({ saved, link } = startEnrollment(path, saved.railsUrl, saved.secret));
  }

  if (reply.status === 401) {
    await pair(path, saved, link, renewal, report);
  } else if (!saved.registered) {
    markRegistered(path, saved);
  }
  report?.('approved');
  if (reply.status === 401) {
    reply = await checkIn(saved, {}, AbortSignal.timeout(10_000));
  }

  if (!report && reply.status === 202) {
    console.error('Mac approved. Provisioning its tunnel.');
  }
  const signal = AbortSignal.timeout(10 * 60_000);
  while (reply.status === 202) {
    await delay(2000, undefined, { signal });
    reply = await checkIn(saved, {}, signal);
  }

  if (reply.status !== 200) {
    throw new PairingError('revoked', 'Rails no longer authorizes this worker.');
  }

  return reply.assignment.resource;
}

export async function enroll(path: string, options: EnrollmentOptions = {}) {
  const resource = await registerMac(path, options);
  console.log(`Tunnel provisioned: ${resource}`);
}

export async function pairHosted(path: string, report: PairingOutput) {
  try {
    await registerMac(path, { railsUrl: accessLintOrigin, hosted: true }, report);
    report('ready');

    return true;
  } catch (error) {
    report(error instanceof PairingError ? error.reason : 'failed');

    return false;
  }
}

export function serviceConfig(path: string, assignment: z.infer<typeof assigned>) {
  const { worker_id, user_id, account_id, resource, connector_url, test_url } = assignment;

  return configSchema.parse({
    resource,
    binding: { worker_id, user_id, account_id },
    ...(assignment.test_targets ? { testTargets: assignment.test_targets } : { testUrl: test_url }),
    stateDirectory: join(dirname(resolve(path)), 'desktop'),
    oauth: {
      issuer: new URL('/voiceover-gateway', connector_url).href,
      jwksUrl: new URL('/.well-known/voiceover-gateway-jwks.json', connector_url).href,
    },
  });
}
