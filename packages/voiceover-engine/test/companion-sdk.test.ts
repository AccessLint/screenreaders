import { expect, spyOn, test } from 'bun:test';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import {
  accessSchema,
  type CompanionSessionRequest,
  protocolVersion,
  readCompanionMessages,
  sendCompanionMessage,
} from '@accesslint/voiceover-protocol';
import { startCompanion } from '../src/companion-server';
import * as desktopLock from '../src/desktop-lock';

test('the SDK socket requires a current grant and the supported protocol version', async () => {
  const lockStatus = spyOn(desktopLock, 'getVoiceOverLockStatus').mockReturnValue({
    state: 'free',
  });
  const host = await startCompanion(() => {});
  try {
    const { socket: path, token } = accessSchema.parse(
      JSON.parse(Buffer.from(host.authorize(), 'base64url').toString('utf8')),
    );
    async function request(payload: CompanionSessionRequest) {
      const socket = createConnection(path);
      try {
        await once(socket, 'connect');
        const reply = new Promise<unknown>((resolve) => readCompanionMessages(socket, resolve));
        sendCompanionMessage(socket, { id: 1, request: payload });

        return await reply;
      } finally {
        socket.destroy();
      }
    }

    const hello = { op: 'hello', version: protocolVersion, token } as const;
    expect(await request({ op: 'read' })).toHaveProperty('error');
    expect(await request({ ...hello, version: protocolVersion - 1 })).toMatchObject({
      error: expect.stringContaining('protocol versions differ'),
    });
    expect(await request(hello)).toEqual({ id: 1, result: null });
    await host.revoke();
    expect(await request(hello)).toHaveProperty('error');
  } finally {
    try {
      await host.shutdown();
    } finally {
      lockStatus.mockRestore();
    }
  }
});
