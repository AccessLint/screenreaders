import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

export function runtimeFixture(t: TestContext, mode: 'local' | 'hosted') {
  const home = mkdtempSync(join(tmpdir(), 'Screen Reader Lab setup '));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, 'Screen Reader Lab');
  const host = join(root, 'host');
  const scripts = join(root, 'scripts');
  const runtime = join(root, 'runtime/tart.app/Contents/MacOS');
  const launcher = join(scripts, 'screen-reader-lab');
  for (const directory of [host, scripts, runtime, join(root, 'guest')]) {
    mkdirSync(directory, { recursive: true });
  }
  const deploy = new URL('../deploy/', import.meta.url);
  copyFileSync(new URL('./fake-tart.sh', import.meta.url), join(runtime, 'tart'));
  chmodSync(join(runtime, 'tart'), 0o700);
  for (const name of ['managed-vm.sh', 'runtime-dependencies.json']) {
    copyFileSync(new URL(name, deploy), join(host, name));
  }
  for (const name of ['bundled-worker.sh', 'install-worker.sh', `${mode}.sh`]) {
    copyFileSync(new URL(`desktop/${name}`, deploy), join(host, name));
  }
  if (mode === 'hosted') {
    copyFileSync(new URL('desktop/hosted-service.sh', deploy), join(host, 'hosted-service.sh'));
  } else {
    copyFileSync(new URL('provision-tart.sh', deploy), join(host, 'provision-tart.sh'));
    copyFileSync(new URL('desktop/vm-cli.sh', deploy), join(scripts, 'vm-cli.sh'));
  }
  copyFileSync(new URL('desktop/screen-reader-lab', deploy), launcher);
  chmodSync(launcher, 0o700);
  const files = `${createHash('sha256').update('').digest('hex')}  guest/voiceover-worker\n`;
  const payload = createHash('sha256').update(files).digest('hex');
  writeFileSync(join(root, 'guest/voiceover-worker'), '');
  writeFileSync(join(root, 'payload.sha256'), files);
  writeFileSync(
    join(root, 'release.json'),
    JSON.stringify({
      interfaceVersion: 1,
      worker: '1',
      payload,
      supportsWorkerSync: mode === 'hosted',
    }),
  );
  const calls = () => readFileSync(join(home, 'calls'), 'utf8');

  return { home, host, root, launcher, calls, payload };
}
