import { createHash, type KeyObject } from 'node:crypto';

export const vmMcpChallengePrefix = 'accesslint-voiceover-vm-mcp-v1';
export const vmMcpChallengePattern = /^accesslint-voiceover-vm-mcp-v1 ([a-f0-9]{64}) [a-f0-9]{64}$/;
export const vmMcpSignaturePattern = /^[a-f0-9]{128}$/;

export function vmMcpKeyFingerprint(key: KeyObject) {
  return createHash('sha256')
    .update(key.export({ type: 'spki', format: 'der' }))
    .digest('hex');
}
