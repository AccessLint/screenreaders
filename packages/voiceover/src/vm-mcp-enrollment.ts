import { createPublicKey, type KeyObject } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { vmMcpKeyFingerprint } from './vm-mcp-challenge';

const enrollmentPath = '/private/etc/accesslint-voiceover-mcp.pub';

export type VmMcpEnrollment = { key: KeyObject; fingerprint: string };

export function readVmMcpEnrollment(): VmMcpEnrollment | undefined {
  try {
    const descriptor = openSync(
      enrollmentPath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const file = fstatSync(descriptor);
      if (!file.isFile() || file.uid !== 0 || file.mode & 0o022 || file.size > 1024) {
        return undefined;
      }

      const pem = readFileSync(descriptor, 'utf8').trim();
      if (!pem.startsWith('-----BEGIN PUBLIC KEY-----')) {
        return undefined;
      }

      const key = createPublicKey(pem);
      if (key.asymmetricKeyType === 'ed25519') {
        return { key, fingerprint: vmMcpKeyFingerprint(key) };
      }
    } finally {
      closeSync(descriptor);
    }
  } catch {
    // A missing, unreadable, or invalid enrollment disables VM pairing.
    return undefined;
  }
}
