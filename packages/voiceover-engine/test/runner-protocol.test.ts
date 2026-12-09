import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Ajv2020 from 'ajv/dist/2020';
import wireSchema from '../schema/runner.schema.json';
import { bootstrapSchema, decodeRunnerMessage, hostToRunnerSchema } from '../src/runner-protocol';
import contract from './runner-contract.json';

const ajv = new Ajv2020().addSchema(wireSchema);
const validateBootstrap = ajv.compile({ $ref: wireSchema.$id + '#/$defs/bootstrap' });
const validateHostMessage = ajv.compile({ $ref: wireSchema.$id + '#/$defs/hostToRunner' });
const validateRunnerMessage = ajv.compile({ $ref: wireSchema.$id + '#/$defs/runnerToHost' });

test('the exported schema accepts a Safari bootstrap and speech command round trip', () => {
  expect(validateBootstrap(contract.bootstrap)).toBe(true);
  expect(bootstrapSchema.safeParse(contract.bootstrap).success).toBe(true);
  expect(validateHostMessage(contract.command)).toBe(true);
  expect(hostToRunnerSchema.safeParse(contract.command).success).toBe(true);
  expect(validateRunnerMessage(contract.reply)).toBe(true);
  expect<unknown>(decodeRunnerMessage(JSON.stringify(contract.reply))).toEqual(contract.reply);
});

test.skipIf(process.platform !== 'darwin')(
  'Swift reads the bootstrap and commands and publishes frames that match the exported schema',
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

      if (compile.error || compile.status !== 0) {
        throw new Error(compile.stderr, { cause: compile.error });
      }

      const run = spawnSync(binary, [localPath('./runner-contract.json')], {
        encoding: 'utf8',
      });

      if (run.error || run.status !== 0) {
        throw new Error(run.stderr, { cause: run.error });
      }

      const { ownership, reply } = JSON.parse(run.stdout);
      expect(validateRunnerMessage(ownership)).toBe(true);
      expect(decodeRunnerMessage(JSON.stringify(ownership))).toEqual({
        kind: 'event',
        event: 'voiceover-owned',
        initiallyEnabled: false,
        session: 3,
      });
      expect(validateRunnerMessage(reply)).toBe(true);
      expect<unknown>(decodeRunnerMessage(JSON.stringify(reply))).toEqual(contract.reply);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
  30_000,
);
