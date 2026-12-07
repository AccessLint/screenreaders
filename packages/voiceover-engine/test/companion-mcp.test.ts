import { expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  protocolVersion,
  readCompanionMessages,
  sendCompanionMessage,
} from '@accesslint/voiceover-protocol';
import { pairVoiceOverCompanion } from '../src/companion-client';
import type { CompanionRequest } from '../src/companion-protocol';
import { startCompanion } from '../src/companion-server';
import * as desktopLock from '../src/desktop-lock';

test('local MCP requires menu approval and revokes its grant when the client disconnects', async () => {
  const cache = await mkdtemp(join(tmpdir(), 'accesslint-mcp-test-'));
  const cacheDirectory = spyOn(desktopLock, 'cacheDirectory').mockReturnValue(cache);
  const app = join(cache, `${randomUUID()}.app`);
  const approvals: string[] = [];
  let allow = false;
  const host = await startCompanion(app, (event) => {
    if ('approval' in event && event.approval) {
      approvals.push(event.approval);
      host.decideMcp(event.approval, allow);
    }
  });
  try {
    await expect(pairVoiceOverCompanion(app)).rejects.toThrow('MCP access was declined');
    allow = true;
    const pairing = await pairVoiceOverCompanion(app);
    expect(approvals).toHaveLength(2);

    async function request(payload: CompanionRequest) {
      const socket = createConnection(pairing.access.socket);
      try {
        await once(socket, 'connect');
        const reply = new Promise<unknown>((resolve) => readCompanionMessages(socket, resolve));
        sendCompanionMessage(socket, { id: 1, request: payload });

        return await reply;
      } finally {
        socket.destroy();
      }
    }

    const hello = { op: 'hello', version: protocolVersion, token: pairing.access.token } as const;
    expect(await request({ ...hello, version: protocolVersion - 1 })).toMatchObject({
      error: expect.stringContaining('protocol versions differ'),
    });
    expect(await request(hello)).toEqual({ id: 1, result: null });
    expect(await request({ op: 'running' })).toHaveProperty('error');

    const disconnected = once(pairing.signal, 'abort', { signal: AbortSignal.timeout(3000) });
    pairing.close();
    await disconnected;
    const revoked = await pairVoiceOverCompanion(app);
    expect(revoked.access.token).not.toBe(pairing.access.token);
    expect(await request(hello)).toHaveProperty('error');
    const aborted = once(revoked.signal, 'abort', { signal: AbortSignal.timeout(3000) });
    await host.revoke();
    await aborted;
  } finally {
    await host.shutdown();
    cacheDirectory.mockRestore();
    await rm(cache, { recursive: true, force: true });
  }
});
