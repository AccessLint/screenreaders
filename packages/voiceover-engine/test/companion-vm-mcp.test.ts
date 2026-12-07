import { expect, test } from 'bun:test';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { readFile, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { pairVoiceOverCompanion } from '../src/companion-client';
import {
  protocolVersion,
  readCompanionMessages,
  sendCompanionMessage,
} from '@accesslint/voiceover-protocol';
import { type CompanionRequest, companionDiscoveryPath } from '../src/companion-protocol';
import { startCompanion } from '../src/companion-server';
import { vmMcpKeyFingerprint } from '../src/vm-mcp-challenge';

test('VM MCP proofs are single-use and enrollment revocation invalidates active access', async () => {
  const app = `/Applications/VM Handshake Test ${randomUUID()}.app`;
  const locator = companionDiscoveryPath(app);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const wrongKey = generateKeyPairSync('ed25519').privateKey;
  const proof = (challenge: string) =>
    sign(null, Buffer.from(challenge), privateKey).toString('hex');
  const enrollment = { key: publicKey, fingerprint: vmMcpKeyFingerprint(publicKey) };
  let enrolled: typeof enrollment | undefined = enrollment;
  const approvals: string[] = [];
  const host = await startCompanion(
    app,
    (event) => {
      if ('approval' in event && event.approval) {
        approvals.push(event.approval);
        host.decideMcp(event.approval, true);
      }
    },
    { readVmEnrollment: () => enrolled },
  );

  try {
    let captured = '';
    const pairing = await pairVoiceOverCompanion(app, {
      proveVmKey: async (challenge) => {
        captured = proof(challenge);

        return captured;
      },
    });
    const socketPath = await readFile(locator, 'utf8');

    async function unauthenticated(request: CompanionRequest) {
      const socket = createConnection(socketPath);
      try {
        const reply = new Promise<unknown>((resolve, reject) => {
          socket.on('error', reject);
          socket.on('close', () => reject(new Error('The companion closed without replying.')));
          readCompanionMessages(socket, resolve);
        });
        sendCompanionMessage(socket, { id: 1, request });

        return await reply;
      } finally {
        socket.destroy();
      }
    }

    const { access } = pairing;
    const hello = { op: 'hello', version: protocolVersion, token: access.token } as const;
    expect(await unauthenticated({ ...hello, version: protocolVersion - 1 })).toMatchObject({
      error: expect.stringContaining('protocol versions differ'),
    });
    expect(await unauthenticated(hello)).toEqual({ id: 1, result: null });
    expect(await unauthenticated({ op: 'running' })).toHaveProperty('error');
    await expect(pairVoiceOverCompanion(app, { proveVmKey: async () => captured })).rejects.toThrow(
      'rejected the VM MCP key proof',
    );
    await expect(
      pairVoiceOverCompanion(app, {
        proveVmKey: async (challenge) =>
          sign(null, Buffer.from(challenge), wrongKey).toString('hex'),
      }),
    ).rejects.toThrow('rejected the VM MCP key proof');
    expect(approvals).toEqual([]);

    const aborted = once(pairing.signal, 'abort', { signal: AbortSignal.timeout(3000) });
    enrolled = undefined;
    await aborted;
    expect(await unauthenticated(hello)).toHaveProperty('error');
    await expect(
      pairVoiceOverCompanion(app, { proveVmKey: async (challenge) => proof(challenge) }),
    ).rejects.toThrow('No VM MCP client key is enrolled');
    expect(approvals).toEqual([]);

    enrolled = enrollment;
    const reconnect = await pairVoiceOverCompanion(app, {
      proveVmKey: async (challenge) => proof(challenge),
    });
    expect(reconnect.access.token).not.toBe(pairing.access.token);
    const revoked = once(reconnect.signal, 'abort', { signal: AbortSignal.timeout(3000) });
    await host.revoke();
    await revoked;

    const manual = await pairVoiceOverCompanion(app);
    expect(approvals).toHaveLength(1);
    manual.close();
  } finally {
    await host.shutdown();
    await rm(locator, { force: true });
  }
});
