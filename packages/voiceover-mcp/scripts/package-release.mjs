import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('Build the VoiceOver MCP release on an Apple silicon Mac.');
}

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { values, positionals } = parseArgs({
  options: { release: { type: 'boolean' } },
  allowPositionals: true,
});
const output = resolve(positionals[0] ?? 'tmp/voiceover-mcp');
const workspace = join(root, 'packages');
const service = join(workspace, 'voiceover-mcp');
const { version } = JSON.parse(readFileSync(join(service, 'package.json'), 'utf8'));
const archive = join(output, `voiceover-mcp-${version}-darwin-arm64.tgz`);
const staging = mkdtempSync(join(tmpdir(), 'voiceover-mcp-release-'));

try {
  mkdirSync(output, { recursive: true });
  for (const file of ['package.json', 'bun.lock', 'bunfig.toml']) {
    copyFileSync(join(root, file), join(staging, file));
  }
  for (const name of readdirSync(workspace)) {
    const destination = join(staging, 'packages', name);
    mkdirSync(destination, { recursive: true });
    copyFileSync(join(workspace, name, 'package.json'), join(destination, 'package.json'));
  }
  execFileSync(
    'bun',
    ['install', '--filter', '@accesslint/voiceover-mcp', '--production', '--frozen-lockfile', '--ignore-scripts'],
    { cwd: staging, stdio: 'inherit' },
  );
  const sdkArchive = execFileSync(
    'npm',
    ['pack', '--workspace', '@accesslint/voiceover', '--ignore-scripts', '--pack-destination', staging, '--silent'],
    { cwd: root, encoding: 'utf8' },
  ).trim();
  execFileSync('/usr/bin/tar', [
    '-xzf', join(staging, sdkArchive),
    '--strip-components', '1',
    '-C', join(staging, 'packages', 'voiceover'),
  ]);
  rmSync(join(staging, sdkArchive));
  cpSync(join(service, 'lib'), join(staging, 'packages', 'voiceover-mcp', 'lib'), { recursive: true });
  cpSync(join(service, 'deploy'), join(staging, 'deploy'), { recursive: true });
  copyFileSync(join(service, 'LICENSE'), join(staging, 'LICENSE'));
  const observer = join(staging, 'packages', 'voiceover', 'native', 'darwin-arm64', 'AccessLint VoiceOver Observer.app');
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', observer]);
  if (values.release) {
    execFileSync('/usr/bin/xcrun', ['stapler', 'validate', observer], { stdio: 'inherit' });
  }
  execFileSync(process.execPath, ['packages/voiceover-mcp/lib/cli.js', '--help'], { cwd: staging, stdio: 'inherit' });
  execFileSync('/usr/bin/tar', ['-czf', archive, '-C', staging, '.']);
  console.log(archive);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
