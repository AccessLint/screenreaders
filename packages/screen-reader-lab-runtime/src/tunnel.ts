import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { metadataPath } from './gateway-oauth.js';

const run = promisify(execFile);

async function runCurl(args: string[], signal: AbortSignal) {
  const { stdout } = await run('/usr/bin/curl', args, { env: {}, maxBuffer: 16_384, signal });

  return stdout;
}

function lookupFailed(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOTFOUND' || error.code === 'EAI_AGAIN' || error.code === 'EAI_NONAME')
  );
}

export async function probeTunnel(resource: string, signal: AbortSignal, curl = runCurl) {
  const url = new URL(metadataPath, resource);
  try {
    const response = await fetch(url, { redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();

      return 'pending';
    }

    return (await response.json())?.resource === resource ? 'ready' : 'pending';
  } catch (error) {
    if (!lookupFailed(error) && !(error instanceof Error && lookupFailed(error.cause))) {
      return 'pending';
    }
  }

  if (!/^https:\/\/vo-[a-f0-9]{24}\.accesslint\.com\/mcp$/.test(resource)) {
    return 'dns';
  }

  try {
    const output = await curl(
      [
        '--disable',
        '--silent',
        '--max-time',
        '5',
        '--doh-url',
        'https://cloudflare-dns.com/dns-query',
        '--write-out',
        '\\n%{http_code}',
        url.href,
      ],
      signal,
    );
    const body = output.match(/^(.*)\n2\d\d$/s)?.[1];

    return body && JSON.parse(body)?.resource === resource ? 'ready' : 'pending';
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 6 ? 'dns' : 'pending';
  }
}

export async function runTunnel(token: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const directory = mkdtempSync(join(tmpdir(), 'voiceover-tunnel-'));
  const file = join(directory, 'token');
  try {
    writeFileSync(file, token, { mode: 0o600 });
    const child = spawn(
      process.env.VOICEOVER_CLOUDFLARED ?? 'cloudflared',
      ['tunnel', '--no-autoupdate', 'run', '--token-file', file],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    );
    await new Promise<void>((resolve, reject) => {
      const stop = () => child.kill('SIGTERM');
      signal.addEventListener('abort', stop, { once: true });
      child.once('error', reject);
      child.once('close', () => {
        signal.removeEventListener('abort', stop);
        if (signal.aborted) {
          resolve();
        } else {
          reject(
            new Error('Cloudflare Tunnel stopped. Check its connection and restart the service.'),
          );
        }
      });
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
