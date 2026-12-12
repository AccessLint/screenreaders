import { randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';

import { decodeRunnerMessage, type RunnerMessage, type RunnerRequest } from './runner-protocol';

export async function listenForRunner({
  connected,
  receive,
  failed,
}: {
  connected: (send: (message: RunnerRequest) => void) => void;
  receive: (message: RunnerMessage) => void;
  failed: (error: Error) => void;
}) {
  const credential = randomBytes(32).toString('hex');
  const expected = Buffer.from(`Bearer ${credential}`);
  const http = createServer((_request, response) => {
    response.writeHead(404).end();
  });
  const server = new WebSocketServer({
    noServer: true,
    maxPayload: 65_536,
    perMessageDeflate: false,
  });
  let peer: WebSocket | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let cancellation = false;
  let failure: Error | undefined;

  function fail(error: Error) {
    if (!failure) {
      failure = error;
      failed(error);
    }
  }

  function send(request: RunnerRequest) {
    if (peer?.readyState !== WebSocket.OPEN) {
      throw new Error('The XCTest runner connection is closed.');
    }
    peer.send(JSON.stringify(request));
  }

  http.on('upgrade', (request, socket, head) => {
    const actual = Buffer.from(request.headers.authorization ?? '');
    if (
      peer ||
      cancellation ||
      request.url !== '/' ||
      request.headers.origin ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');

      return;
    }

    server.handleUpgrade(request, socket, head, (websocket) => {
      peer = websocket;
      websocket.on('error', fail);
      websocket.once('close', () => clearInterval(heartbeat));
      websocket.on('message', (data, binary) => {
        try {
          if (binary) {
            throw new Error('Expected a text message from XCTest.');
          }
          const message = decodeRunnerMessage(data.toString());

          if (message.kind === 'event' && cancellation && message.event === 'voiceover-owned') {
            return;
          }

          receive(message);
          if (
            message.kind === 'event' &&
            message.event !== 'target-matched' &&
            message.event !== 'ready'
          ) {
            send({ kind: 'ack', event: message.event });
          }
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
          websocket.terminate();
        }
      });

      connected(send);
      heartbeat = setInterval(() => {
        if (websocket.readyState === WebSocket.OPEN) {
          send({ kind: 'heartbeat' });
        }
      }, 1_000);
    });
  });

  const listening = once(http, 'listening');
  http.listen(0, '127.0.0.1');
  try {
    await listening;
  } catch (error) {
    server.close();
    throw error;
  }

  return {
    endpoint: `ws://127.0.0.1:${(http.address() as AddressInfo).port}/`,
    credential,
    error: () => failure,
    cancel() {
      cancellation = true;
      if (peer?.readyState === WebSocket.OPEN) {
        send({ kind: 'cancel' });
      }
    },
    close() {
      cancellation = true;
      clearInterval(heartbeat);
      peer?.terminate();
      server.close();
      http.close();
      http.closeAllConnections();
    },
  };
}
