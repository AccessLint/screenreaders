import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
