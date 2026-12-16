import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { checkArchive, sha256 } from './packaging.ts';

await checkArchive('desktop', process.argv.slice(2), async (archive) => {
  const temp = mkdtempSync(join(tmpdir(), 'Desktop test '));
  const home = join(temp, 'empty home');
  const root = join(temp, 'Screen Reader Lab');
  const env = { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  const client = new Client({ name: 'check-desktop', version: '1' });
  const launcher = join(root, 'scripts/screen-reader-lab');
  const guest = join(root, 'guest/voiceover-worker');
  const tart = join(root, 'runtime/tart.app/Contents/MacOS/tart');

  try {
    mkdirSync(home);
    execFileSync('/usr/bin/unzip', ['-q', archive, '-d', root]);
    const release = JSON.parse(readFileSync(join(root, 'release.json'), 'utf8'));
    for (const [name, digest] of Object.entries(release.files)) {
      assert.equal(sha256(join(root, name)), digest, name);
    }
    for (const file of [
      'runtime/bun',
      'runtime/tart.app',
      'guest/native/darwin-arm64/AccessLint VoiceOver Observer.app',
    ]) {
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(root, file)]);
    }
    const oldWorker = join(home, 'previous');
    mkdirSync(oldWorker);
    writeFileSync(join(oldWorker, 'current'), 'unchanged');
    const corrupt = join(home, 'transfer');
    writeFileSync(corrupt, 'incomplete');
    const destination = join(home, release.payload);
    const failed = spawnSync(
      '/bin/bash',
      [
        join(root, 'host/install-worker.sh'),
        destination,
        release.payload,
        release.worker,
        corrupt,
        '0'.repeat(64),
      ],
      { env, cwd: home, encoding: 'utf8' },
    );
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /failed verification/);
    assert.equal(existsSync(destination), false);
    assert.equal(readFileSync(join(oldWorker, 'current'), 'utf8'), 'unchanged');
    const worker = new Client({ name: 'check-worker', version: '1' });
    try {
      await worker.connect(
        new StdioClientTransport({ command: guest, args: ['stdio'], cwd: home, env }),
      );
      assert.equal(worker.getServerVersion()?.version, release.worker);
      assert.equal((await worker.listTools()).tools.length, 6);
    } finally {
      await worker.close();
    }
    const hosted = spawnSync(guest, ['serve'], { env, cwd: home, encoding: 'utf8' });
    assert.equal(hosted.status, 2);
    assert.match(hosted.stderr, /stdio/);

    chmodSync(tart, 0o755);
    writeFileSync(tart, '#!/bin/sh\necho "$1" >> "$HOME/calls"\nexit 2\n');
    await client.connect(
      new StdioClientTransport({ command: launcher, args: ['local', 'mcp'], env, cwd: home }),
    );
    assert.equal(client.getServerVersion()?.version, release.worker);
    const { tools } = await client.listTools();
    const expected = {
      open: [false, true, false],
      command: [false, true, true],
      status: [true, false, false],
      close: [false, false, true],
      view: [true, false, false],
      preview: [false, false, false],
    };
    assert.equal(tools.length, 6);
    for (const [suffix, [readOnlyHint, openWorldHint, destructiveHint]] of Object.entries(
      expected,
    )) {
      const tool = tools.find(({ name }) => name === `voiceover_session_${suffix}`);
      assert.deepEqual(tool?.annotations, { readOnlyHint, openWorldHint, destructiveHint });
    }
    const ui = tools.find(({ name }) => name === 'voiceover_session_open')?._meta?.ui;
    assert.ok(
      ui && typeof ui === 'object' && 'resourceUri' in ui && typeof ui.resourceUri === 'string',
    );
    const uri = ui.resourceUri;
    const {
      contents: [view],
    } = await client.readResource({ uri });
    assert.ok(view && 'text' in view);
    assert.deepEqual(view._meta?.ui, {
      prefersBorder: true,
      domain: 'https://www.accesslint.com',
      csp: { connectDomains: [], resourceDomains: [] },
    });
    assert.match(view.text, /Watch live/);
    const open = (url: string) =>
      client.callTool({ name: 'voiceover_session_open', arguments: { url } });
    const { structuredContent } = await open('file:///test');
    assert.ok(
      structuredContent && typeof structuredContent === 'object' && 'outcome' in structuredContent,
    );
    assert.equal(structuredContent.outcome, 'blocked');
    const calls = join(home, 'calls');
    assert.equal(existsSync(calls), false);
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await open('https://example.test/');
      assert.equal(reply.isError, true);
      const message = reply.content[0];
      assert.ok(message?.type === 'text');
      assert.match(message.text, /setup/);
    }
    assert.equal(readFileSync(calls, 'utf8'), 'get\nget\n');
    console.log('Desktop archive checks passed.');
  } finally {
    await client.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
