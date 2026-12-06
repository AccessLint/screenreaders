import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decodeRunnerMessage } from '../src/runner-protocol';
import contract from './runner-contract.json';

test('TypeScript decodes the shared Swift reply contract', () => {
  for (const { kind, label, valid, json } of contract) {
    if (kind !== 'reply') continue;

    const message = `{"kind":"reply","reply":${json}}`;

    if (valid) {
      expect(decodeRunnerMessage(message), label).toEqual(JSON.parse(message));
    } else {
      expect(() => decodeRunnerMessage(message), label).toThrow(/malformed VoiceOver reply/);
    }
  }
});

test.skipIf(process.platform !== 'darwin')(
  'Swift reads the bootstrap and commands and publishes the expected replies',
  () => {
    const temporary = mkdtempSync(join(tmpdir(), 'accesslint-swift-contract-'));
    const localPath = (file: string) => fileURLToPath(new URL(file, import.meta.url));
    const binary = join(temporary, 'runner-contract');

    try {
      const compile = spawnSync(
        '/usr/bin/xcrun',
        [
          'swiftc',
          '-swift-version',
          '6',
          localPath('../native/RunnerProtocol.swift'),
          localPath('./runner-contract.swift'),
          '-o',
          binary,
        ],
        { encoding: 'utf8', timeout: 25_000 },
      );

      if (compile.error || compile.status !== 0)
        throw new Error(compile.stderr, { cause: compile.error });

      const run = spawnSync(binary, [localPath('./runner-contract.json')], {
        encoding: 'utf8',
      });

      if (run.error || run.status !== 0) throw new Error(run.stderr, { cause: run.error });

      const expectedReplies = Object.fromEntries(
        contract
          .filter(({ kind, valid }) => kind === 'reply' && valid)
          .map(({ label, json }) => [label, JSON.parse(json)]),
      );
      expect(JSON.parse(run.stdout)).toEqual(expectedReplies);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
  30_000,
);
