import { createHash, randomBytes } from 'node:crypto';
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

const origin = z.url({ protocol: /^https$/ }).refine((value) => new URL(value).origin === value);
const enrollment = z.strictObject({
  railsUrl: origin,
  secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export const defaultFile = join(
  homedir(),
  'Library/Application Support/AccessLint/VoiceOverMCP/enrollment.json',
);

export function readEnrollment(path: string) {
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== process.getuid?.() || (file.mode & 0o077) !== 0) {
    throw new Error('Enrollment must be a private file owned by the desktop user.');
  }

  return enrollment.parse(JSON.parse(readFileSync(path, 'utf8')));
}

export function startEnrollment(path: string, requestedOrigin?: string, previousSecret?: string) {
  const railsUrl = origin.parse(requestedOrigin ?? 'https://app.accesslint.com');
  const directory = dirname(resolve(path));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(join(directory, '.enrollment-'));
  try {
    const file = join(temporary, 'credential');
    writeFileSync(
      file,
      JSON.stringify({ railsUrl, secret: randomBytes(32).toString('base64url') }),
      { mode: 0o600 },
    );
    if (previousSecret) {
      const current = readEnrollment(path);
      if (current.secret !== previousSecret || current.railsUrl !== railsUrl) {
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
  const saved = readEnrollment(path);
  if (requestedOrigin && saved.railsUrl !== railsUrl) {
    throw new Error('This enrollment already belongs to a different Rails origin.');
  }
  const link = new URL('/settings/voiceover_workers', saved.railsUrl);
  link.searchParams.set(
    'pairing_token',
    createHash('sha256').update(saved.secret).digest('base64url'),
  );

  return { saved, link };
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
  saved: z.infer<typeof enrollment>,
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

  if (reply.status !== 200) {
    throw new Error(`Rails tunnel enrollment returned HTTP ${reply.status}.`);
  }

  return { status: 200, assignment: assigned.parse(await reply.json()) } as const;
}

export async function enroll(
  path: string,
  {
    railsUrl,
    approvalUrlOnly,
    renew,
  }: { railsUrl?: string; approvalUrlOnly?: boolean; renew?: boolean } = {},
) {
  let { saved, link } = startEnrollment(path, railsUrl);
  const signal = AbortSignal.timeout(10 * 60_000);
  let reply = await checkIn(saved, {}, signal);
  if (renew) {
    if (reply.status !== 401) {
      throw new Error('Disconnect this Mac in AccessLint before renewing its enrollment.');
    }
    ({ saved, link } = startEnrollment(path, saved.railsUrl, saved.secret));
  }

  if (approvalUrlOnly) {
    if (reply.status === 401) {
      console.log(link.href);
    }

    return;
  }

  if (reply.status === 401) {
    console.log(`Approve this Mac in your browser: ${link.href}`);
  }
  let provisioning = false;
  while (reply.status !== 200) {
    if (reply.status === 202 && !provisioning) {
      console.log('Mac approved. Provisioning its tunnel.');
      provisioning = true;
    }
    await delay(2000, undefined, { signal });
    reply = await checkIn(saved, {}, signal);
  }
  console.log(`Tunnel provisioned: ${reply.assignment.resource}`);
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
