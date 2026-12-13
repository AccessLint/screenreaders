import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createSessionServer, viewUri } from '../src/mcp-server.ts';

test('widget discovery is local and only opening a session renders the widget', async (t) => {
  const unexpected = () => {
    throw new Error('Discovery should not start a VM.');
  };
  const server = createSessionServer({
    open: unexpected,
    command: unexpected,
    status: unexpected,
    close: unexpected,
    view: unexpected,
    preview: unexpected,
    widget: () => readFileSync(new URL('../deploy/session.html', import.meta.url), 'utf8'),
  });
  const [host, endpoint] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'session-widget-test', version: '1' });
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(endpoint);
  await client.connect(host);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.find((tool) => tool.name === 'voiceover_session_open')?._meta?.ui, {
    resourceUri: viewUri,
  });
  for (const name of ['voiceover_session_preview', 'voiceover_session_view']) {
    assert.deepEqual(tools.find((tool) => tool.name === name)?._meta?.ui, { visibility: ['app'] });
  }
  const resource = await client.readResource({ uri: viewUri });
  const content = resource.contents[0];
  assert.ok(content && 'text' in content);
  assert.equal(content.mimeType, 'text/html;profile=mcp-app');
  assert.match(String(content.text), /Watch live/);
  assert.doesNotMatch(String(content.text), /getDisplayMedia|window picker/);
});
