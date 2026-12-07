import { spawn } from 'node:child_process';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import {
  vmMcpChallengePattern,
  vmMcpKeyFingerprint,
} from '../../voiceover-engine/src/vm-mcp-challenge.ts';
import { readHandshakeLine, vmMcpReady } from './vm-stdio.ts';

async function readPrivateKey(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077 ||
      stat.size > 4096
    ) {
      throw new Error('Use a private VM MCP key file owned and readable only by the local user.');
    }

    const key = createPrivateKey(await file.readFile());
    if (key.asymmetricKeyType !== 'ed25519') {
      throw new Error('The VM MCP private key must be an Ed25519 PEM key.');
    }

    return key;
  } finally {
    await file.close();
  }
}

async function main() {
  const [host, keyPath, config, ...extra] = process.argv.slice(2);
  if (!host || !/^[a-z0-9][a-z0-9._-]*$/i.test(host) || !keyPath || extra.length) {
    throw new Error(
      'Usage: node voiceover-mcp-ssh.cjs <ssh-host-alias> <private-key.pem> [ssh-config]',
    );
  }

  const key = await readPrivateKey(keyPath);
  const fingerprint = vmMcpKeyFingerprint(createPublicKey(key));
  const ssh = spawn(
    '/usr/bin/ssh',
    [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ForwardAgent=no',
      '-o',
      'ClearAllForwardings=yes',
      '-o',
      'ControlPath=none',
      ...(config ? ['-F', config] : []),
      host,
      "exec '/Applications/VoiceOver Companion.app/Contents/MacOS/voiceover-mcp' --vm-pair",
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );

  const closed = new Promise<number>((resolve) => {
    ssh.once('close', (code) => resolve(code ?? 1));
    ssh.once('error', (error) => {
      console.error(error.message);
      resolve(1);
    });
  });

  const stop = () => ssh.kill();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.stdout.on('error', stop);
  ssh.stdin.on('error', stop);
  ssh.stdout.on('error', stop);
  try {
    const deadline = AbortSignal.timeout(30_000);
    const challenge = await readHandshakeLine(ssh.stdout, deadline);
    if (vmMcpChallengePattern.exec(challenge)?.[1] !== fingerprint) {
      throw new Error('The guest does not recognize this VM MCP key.');
    }

    const signature = sign(null, Buffer.from(challenge), key).toString('hex');
    ssh.stdin.write(`${signature}\n`);
    if ((await readHandshakeLine(ssh.stdout, deadline)) !== vmMcpReady) {
      throw new Error('The guest did not confirm VM MCP authentication.');
    }

    process.stdin.pipe(ssh.stdin);
    ssh.stdout.pipe(process.stdout);
    process.exitCode = await closed;
  } finally {
    process.stdin.unpipe(ssh.stdin);
    process.stdin.pause();
    ssh.kill();
  }
}

void main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
