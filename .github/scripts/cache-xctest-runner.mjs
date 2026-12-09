import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  resolveXCTestBuild,
  xcodeBuildArguments,
} from '../../packages/voiceover-engine/lib/desktop-runner.js';
import { ensureXCTestProducts } from '../../packages/voiceover-engine/lib/xcode-build.js';

const build = resolveXCTestBuild();

switch (process.argv[2]) {
  case 'locate':
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `directory=${build.derivedData}\nkey=voiceover-xctest-v1-${basename(build.derivedData)}\n`,
    );
    break;
  case 'prepare':
    await ensureXCTestProducts(build.derivedData, async () => {
      console.log('Building the XCTest runner');
      execFileSync('/usr/bin/xcodebuild', xcodeBuildArguments(build), {
        env: build.env,
        stdio: 'inherit',
      });
    });
    break;
  default:
    throw new Error('Expected locate or prepare.');
}
