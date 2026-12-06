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

test('the exported schema and TypeScript decoder agree on the shared contract', () => {
  for (const { kind, label, valid, json } of contract) {
    switch (kind) {
      case 'bootstrap': {
        const value = JSON.parse(json);
        expect(validateBootstrap(value), label).toBe(valid);
        expect(bootstrapSchema.safeParse(value).success, label).toBe(valid);
        break;
      }
      case 'command': {
        const frame = { kind: 'command', ...JSON.parse(json) };
        expect(validateHostMessage(frame), label).toBe(valid);
        expect(hostToRunnerSchema.safeParse(frame).success, label).toBe(valid);
        break;
      }
      case 'reply': {
        const message = `{"kind":"reply","reply":${json}}`;
        const frame = JSON.parse(message);
        expect(validateRunnerMessage(frame), label).toBe(valid);
        if (valid) {
          expect(decodeRunnerMessage(message), label).toEqual(frame);
        } else {
          expect(() => decodeRunnerMessage(message), label).toThrow(/malformed VoiceOver reply/);
        }
        break;
      }
    }
  }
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
          localPath('../native/VoiceOverCursor.swift'),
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

      const frames = JSON.parse(run.stdout);
      const expectedReplies = Object.fromEntries(
        contract
          .filter(({ kind, valid }) => kind === 'reply' && valid)
          .map(({ label, json }) => [label, { kind: 'reply', reply: JSON.parse(json) }]),
      );
      expect(frames.replies).toEqual(expectedReplies);
      expect(validateRunnerMessage(frames.ownership)).toBe(true);
      expect(validateHostMessage(frames.ownership)).toBe(false);
      expect(decodeRunnerMessage(JSON.stringify(frames.ownership))).toEqual({
        kind: 'event',
        event: 'voiceover-owned',
        initiallyEnabled: false,
        session: 3,
      });
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
  30_000,
);
