import { expect, test } from 'bun:test';
import { once } from 'node:events';
import { WebSocket } from 'ws';

import type { RunnerMessage } from '../src/runner-protocol';
import { listenForRunner } from '../src/runner-socket';

test('authenticates the upgrade and records ownership before acknowledging it', async () => {
  const events: RunnerMessage[] = [];
  const transport = await listenForRunner({
    connected() {},
    receive: (message) => {
      events.push(message);
    },
  });
  let runner: WebSocket | undefined;

  try {
    const unauthorized = new WebSocket(transport.endpoint);
    const [failure] = await once(unauthorized, 'error');
    expect(failure.message).toContain('403');

    runner = new WebSocket(transport.endpoint, {
      headers: { Authorization: `Bearer ${transport.credential}` },
    });
    await once(runner, 'open');
    const acknowledgement = once(runner, 'message');
    const ownership = {
      kind: 'event',
      event: 'voiceover-owned',
      initiallyEnabled: false,
    } satisfies RunnerMessage;
    runner.send(JSON.stringify(ownership));

    const [data] = await acknowledgement;
    expect(JSON.parse(data.toString())).toEqual({ kind: 'ack', event: 'voiceover-owned' });
    expect(events).toEqual([ownership]);
  } finally {
    runner?.terminate();
    transport.close();
  }
});
