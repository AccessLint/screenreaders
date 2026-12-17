import { execFileSync, type ExecFileSyncOptions } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import workspace from '../../../package.json' with { type: 'json' };
import dependencies from '../deploy/runtime-dependencies.json' with { type: 'json' };
import manifest from '../package.json' with { type: 'json' };
import {
  observerPath,
  parseOptions,
  reportFailure,
  requireMac,
  root,
  sdk,
  service,
  sha256,
  UsageError,
  verifyObserver,
} from './packaging.ts';

type Task = 'package:desktop' | 'release:desktop';

function parseDesktop(args: string[], task?: Task) {
  const { values, positionals } = parseOptions(args, {
    help: { type: 'boolean', short: 'h' },
    hosted: { type: 'boolean' },
    observer: { type: 'string' },
    ...(!task && { release: { type: 'boolean' as const } }),
  });
  if (positionals.length > 1 || positionals[0] === '') {
    throw new UsageError('Provide at most one nonempty output directory.');
  }

  if (values.observer === '') {
    throw new UsageError('Provide an observer app path.');
  }

  return {
    help: values.help,
    build: task !== undefined,
    hosted: !!values.hosted,
    release: task ? task === 'release:desktop' : !!values.release,
    observer: values.observer && resolve(values.observer),
    output: resolve(
      positionals[0] ?? (task === 'release:desktop' ? 'tmp/desktop-release' : 'tmp/desktop'),
    ),
  };
}

export function runDesktop(args: string[], task?: Task) {
  const command = task ? `bun run ${task}` : 'node package-desktop.ts [--release]';
  const usage = `Usage: ${command} [--hosted] [--observer PATH] [OUTPUT]`;
  try {
    const options = parseDesktop(args, task);
    if (options.help) {
      console.log(usage);
      console.log(
        'Package the local runtime on an Apple silicon Mac. Use --hosted for the hosted runtime.',
      );
      console.log(
        'Use --observer to supply an existing signed observer. Release builds require notarization.',
      );

      return;
    }
    requireMac();
    if (options.observer) {
      verifyObserver(options.observer, options.release);
    }
    packageDesktop(options);
  } catch (error) {
    reportFailure(error, usage);
  }
}

if (import.meta.main) {
  runDesktop(process.argv.slice(2));
}

function packageDesktop(values: ReturnType<typeof parseDesktop>) {
  const deploy = join(service, 'deploy');
  const desktop = join(deploy, 'desktop');
  const { output } = values;
  const cache = join(output, 'deps');
  const { bun, tart, cloudflared, image } = dependencies;
  if (workspace.packageManager !== `bun@${bun.version}`) {
    throw new Error('Match the Bun version in runtime-dependencies.json to package.json.');
  }
  const bunPath = realpathSync(run('/usr/bin/which', 'bun'));
  if (run(bunPath, '--version') !== bun.version) {
    throw new Error(`Use ${workspace.packageManager} for darwin-arm64.`);
  }

  if (!/@sha256:[0-9a-f]{64}$/.test(image.reference)) {
    throw new Error('Pin the macOS image by SHA-256 in runtime-dependencies.json.');
  }

  function run(command: string, ...args: string[]) {
    return execFileSync(command, args, { cwd: root, encoding: 'utf8' }).trim();
  }

  function verify(path: string, expected: string) {
    if (sha256(path) !== expected) {
      throw new Error(`Unexpected SHA-256 for ${path}`);
    }
  }

  mkdirSync(cache, { recursive: true });
  if (values.build) {
    const config: ExecFileSyncOptions = { cwd: root, stdio: ['ignore', 2, 2] };
    execFileSync(bunPath, ['run', 'build:runtime'], config);
    if (!values.observer) {
      execFileSync(
        process.execPath,
        [join(sdk, 'scripts/build-observer.mts'), ...(values.release ? ['--release'] : [])],
        config,
      );
    }
  }
  const temp = mkdtempSync(join(output, 'build-'));
  const stage = join(temp, 'desktop');

  function download(url: string, expected: string) {
    if (!/^[a-f0-9]{64}$/.test(expected)) {
      throw new Error(`Invalid SHA-256 for ${url}`);
    }
    const cached = join(cache, expected);
    if (existsSync(cached)) {
      verify(cached, expected);
    } else {
      const path = join(temp, 'download');
      run(
        '/usr/bin/curl',
        '--proto',
        '=https',
        '--proto-redir',
        '=https',
        '-fsSL',
        '--retry',
        '3',
        url,
        '-o',
        path,
      );
      verify(path, expected);
      renameSync(path, cached);
    }

    return cached;
  }

  function copy(source: string, name: string, mode = 0o644) {
    const target = join(stage, name);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    chmodSync(target, mode);
  }

  function stageExecutable(archive: string, member: string, directory: string, team: string) {
    const identifier = basename(member);
    const binary = join(stage, directory, identifier);
    mkdirSync(dirname(binary), { recursive: true });
    const file = openSync(binary, 'wx', 0o755);
    try {
      execFileSync('/usr/bin/tar', ['-xOf', archive, member], { stdio: ['ignore', file, 2] });
    } finally {
      closeSync(file);
    }
    const requirement = [
      `identifier "${identifier}"`,
      'anchor apple generic',
      'certificate 1[field.1.2.840.113635.100.6.2.6] exists',
      'certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
      `certificate leaf[subject.OU] = "${team}"`,
    ].join(' and ');
    run('/usr/bin/codesign', '--verify', '--strict', '-R', `=${requirement}`, binary);

    return binary;
  }

  function stageRuntime() {
    const bunArchive = download(
      `https://github.com/oven-sh/bun/releases/download/bun-v${bun.version}/bun-darwin-aarch64.zip`,
      bun.archiveSha256,
    );
    const binary = stageExecutable(bunArchive, 'bun-darwin-aarch64/bun', 'runtime', '7FRXF46ZSN');
    if (run(binary, '--version') !== bun.version) {
      throw new Error(`Expected Bun ${bun.version} in the runtime archive.`);
    }
    const license = download(
      `https://raw.githubusercontent.com/oven-sh/bun/bun-v${bun.version}/LICENSE.md`,
      bun.licenseSha256,
    );
    copy(license, 'licenses/Bun.md');
    const archive = download(
      `https://github.com/openai/tart/releases/download/${tart.version}/tart.tar.gz`,
      tart.archiveSha256,
    );
    const runtime = join(stage, 'runtime');
    run('/usr/bin/tar', '-xzf', archive, '-C', runtime, 'tart.app', 'LICENSE');
    renameSync(join(runtime, 'LICENSE'), join(stage, 'licenses/Tart.txt'));
    run('/usr/bin/codesign', '--verify', '--strict', '--deep', join(runtime, 'tart.app'));
  }

  function stageTunnel() {
    const archive = download(
      `https://github.com/cloudflare/cloudflared/releases/download/${cloudflared.version}/cloudflared-darwin-arm64.tgz`,
      cloudflared.archiveSha256,
    );
    const license = download(
      `https://raw.githubusercontent.com/cloudflare/cloudflared/${cloudflared.version}/LICENSE`,
      cloudflared.licenseSha256,
    );
    copy(license, 'licenses/cloudflared.txt');
    stageExecutable(archive, 'cloudflared', 'guest/bin', '68WVV388M8');
  }

  const packages = new Set<string>();

  function bundle(entry: string, target: string) {
    const meta = join(temp, 'modules.json');
    const path = join(stage, target);
    run(
      bunPath,
      'build',
      join(service, entry),
      '--target=node',
      '--format=cjs',
      '--define',
      '__dirname=desktopLib',
      '--banner=const desktopLib = __dirname;',
      '--external',
      'tldts/dist/index.cjs.min.js',
      `--metafile=${meta}`,
      `--outfile=${path}`,
    );
    if (readFileSync(path, 'utf8').includes(root)) {
      throw new Error(`Checkout path embedded in ${target}`);
    }
    const { inputs } = JSON.parse(readFileSync(meta, 'utf8'));
    for (const name of Object.keys(inputs)) {
      const directory = resolve(root, name).match(/^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
      if (directory) {
        packages.add(directory);
      }
    }
  }

  function stageNotices() {
    copy(join(service, 'LICENSE'), 'licenses/AccessLint.txt');
    for (const directory of packages) {
      const { name, version } = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
      const files = readdirSync(directory).filter((file) =>
        /^(license|notice|copying)/i.test(file),
      );
      if (!files.length) {
        throw new Error(`Missing notices for ${name}@${version}`);
      }
      for (const file of files) {
        copy(join(directory, file), `licenses/${name.replace('/', '-')}-${version}-${file}.txt`);
      }
    }
  }

  function stageFiles() {
    const observer = join(stage, 'guest', observerPath);
    cpSync(values.observer ?? join(sdk, observerPath), observer, {
      recursive: true,
      verbatimSymlinks: true,
    });
    verifyObserver(observer, values.release);
    stageRuntime();
    bundle(
      values.hosted ? 'src/hosted-worker.ts' : 'src/desktop-worker.ts',
      'guest/lib/worker.cjs',
    );
    if (values.hosted) {
      stageTunnel();
      copy(join(desktop, 'hosted-service.sh'), 'host/hosted-service.sh');
      copy(join(desktop, 'hosted-readme.md'), 'README.md');
    } else {
      bundle('deploy/tart-mcp.ts', 'host/tart-mcp.cjs');
      copy(join(deploy, 'session.html'), 'host/session.html');
      copy(join(deploy, 'provision-tart.sh'), 'host/provision-tart.sh');
      copy(join(desktop, 'vm-cli.sh'), 'scripts/vm-cli.sh');
    }
    stageNotices();
    for (const name of ['managed-vm.sh', 'runtime-dependencies.json']) {
      copy(join(deploy, name), `host/${name}`);
    }
    for (const name of ['bundled-worker.sh', 'install-worker.sh']) {
      copy(join(desktop, name), `host/${name}`);
    }
    const mode = values.hosted ? 'hosted.sh' : 'local.sh';
    copy(join(desktop, mode), `host/${mode}`);
    copy(join(desktop, 'screen-reader-lab'), 'scripts/screen-reader-lab', 0o755);
    copy(join(desktop, 'voiceover-worker'), 'guest/voiceover-worker', 0o755);
    for (const name of [
      'native/send-key.applescript',
      'node_modules/tldts/dist/index.cjs.min.js',
    ]) {
      copy(join(sdk, name), `guest/${name}`);
    }
  }

  function writeRelease() {
    const files: Record<string, string> = {};
    const payload = [];
    for (const name of readdirSync(stage, { recursive: true, encoding: 'utf8' }).sort()) {
      const path = join(stage, name);
      const entry = lstatSync(path);
      if (entry.isDirectory()) {
        continue;
      }

      if (!entry.isFile()) {
        throw new Error(`Unsupported entry ${name}`);
      }
      files[name] = sha256(path);
      if (name.startsWith('guest/') || name === 'runtime/bun') {
        payload.push(`${files[name]}  ${name}\n`);
      }
    }
    const checksums = join(stage, 'payload.sha256');
    writeFileSync(checksums, payload.join(''));
    files['payload.sha256'] = sha256(checksums);
    const release = {
      screenreaders: run('git', 'rev-parse', 'HEAD'),
      modified: Boolean(run('git', 'status', '--porcelain')),
      development: !values.release,
      worker: manifest.version,
      observer: files[`guest/${observerPath}/Contents/MacOS/voiceover-observer`],
      base: image.reference,
      bun: bun.version,
      tart: tart.version,
      payload: files['payload.sha256'],
      files,
      ...(values.hosted && {
        cloudflared: cloudflared.version,
        interfaceVersion: 1,
        supportsPairing: true,
        supportsWorkerSync: true,
        supportsPairingRenewal: true,
        imageSize: image.size,
      }),
    };
    writeFileSync(join(stage, 'release.json'), `${JSON.stringify(release, null, 2)}\n`);

    return [...Object.keys(files), 'release.json'].sort();
  }

  function writeArchive(names: string[]) {
    const runtime = values.hosted ? 'hosted-runtime' : 'runtime';
    const name = `screen-reader-lab-${runtime}-darwin-arm64.zip`;
    const archive = join(temp, name);
    const timestamp = new Date('1980-01-01T00:00:00Z');
    for (const file of names) {
      const path = join(stage, file);
      chmodSync(path, lstatSync(path).mode & 0o111 ? 0o755 : 0o644);
      utimesSync(path, timestamp, timestamp);
    }
    execFileSync('/usr/bin/zip', ['-Xq', archive, ...names], {
      cwd: stage,
      env: { TZ: 'UTC' },
    });
    const checksum = `${sha256(archive)}  ${name}`;
    renameSync(archive, join(output, name));
    writeFileSync(join(output, `${name}.sha256`), `${checksum}\n`);
    console.log(checksum);
  }

  try {
    stageFiles();
    writeArchive(writeRelease());
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
