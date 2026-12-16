import argparse
import hashlib
import json
import platform
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

service = Path(__file__).resolve().parents[1]
repo = service.parents[1]
sdk = repo / 'packages/voiceover'
deploy = service / 'deploy'
desktop = deploy / 'desktop'
observer_name = 'AccessLint VoiceOver Observer.app'
tart_version = '2.43.0'
bun_version = '1.4.5'


def run(*args, cwd=repo):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def check(path, expected):
    if digest(path) != expected:
        raise ValueError(f'Unexpected SHA-256 for {path}')


def download(cache, name, url, checksum):
    cache.mkdir(parents=True, exist_ok=True)
    path = cache / name
    if not path.exists():
        with tempfile.NamedTemporaryFile(dir=cache) as temp:
            run('curl', '--proto', '=https', '--proto-redir', '=https', '-fsSL', '--retry', '3', url, '-o', temp.name)
            check(Path(temp.name), checksum)
            shutil.copyfile(temp.name, path)
    check(path, checksum)
    return path


def stage_dependencies(stage, cache, bun):
    if run(bun, '--version') != bun_version:
        raise ValueError(f'Use Bun {bun_version} for darwin-arm64')
    check(bun, 'e2984124f1514e1e6bbda20adedbf07a02c443c6a5828853a15c7c7abf78e19f')
    shutil.copy(bun, stage / 'runtime/bun')
    license_file = download(cache, 'Bun-LICENSE.md',
        f'https://raw.githubusercontent.com/oven-sh/bun/bun-v{bun_version}/LICENSE.md',
        '362fe32c954ec829240bd7429c53d705eef08c6bfa45ffc2d02005f857cba4dd')
    shutil.copyfile(license_file, stage / 'licenses/Bun.md')
    archive = download(cache, 'tart.tar.gz',
        f'https://github.com/openai/tart/releases/download/{tart_version}/tart.tar.gz',
        '5816bc7d7c292bea1255a0f6a394d3765b07fe776ed899cf8e8de4459a2c1411')
    run('/usr/bin/tar', '-xzf', archive, '-C', stage / 'runtime')
    (stage / 'runtime/LICENSE').rename(stage / 'licenses/Tart.txt')
    run('/usr/bin/codesign', '--verify', '--strict', stage / 'runtime/bun')
    run('/usr/bin/codesign', '--verify', '--strict', '--deep', stage / 'runtime/tart.app')


def bundle(bun, entry, output, meta):
    run(bun, 'build', entry, '--target=node', '--format=cjs', '--define', '__dirname=desktopLib',
        '--banner=const desktopLib = __dirname;', '--external', 'tldts/dist/index.cjs.min.js',
        f'--metafile={meta}', f'--outfile={output}')
    if str(repo) in output.read_text():
        raise ValueError(f'Checkout path embedded in {output}')
    packages = set()
    for name in json.loads(meta.read_text())['inputs']:
        path = repo / name
        if 'node_modules' in path.parts:
            modules = next(parent for parent in path.parents if parent.name == 'node_modules')
            parts = path.relative_to(modules).parts
            packages.add(modules.joinpath(*parts[:2 if parts[0].startswith('@') else 1]))
    return packages


def notices(stage, packages):
    shutil.copyfile(service / 'LICENSE', stage / 'licenses/AccessLint.txt')
    for package in sorted(packages):
        info = json.loads((package / 'package.json').read_text())
        name = info['name'].replace('/', '-') + '-' + info['version']
        files = [p for p in package.iterdir() if p.name.lower().startswith(('license', 'notice', 'copying'))]
        if not files:
            raise ValueError(f'Missing notices for {name}')
        for file in files:
            shutil.copyfile(file, stage / 'licenses' / f'{name}-{file.name}.txt')


def stage_files(stage, args):
    for folder in ('runtime', 'licenses', 'scripts', 'host', 'guest/lib', 'guest/native/darwin-arm64',
                   'guest/node_modules/tldts/dist'):
        (stage / folder).mkdir(parents=True)
    bun = Path(shutil.which('bun') or 'bun').resolve()
    stage_dependencies(stage, args.output / 'deps', bun)
    meta = stage.parent / 'modules.json'
    packages = bundle(bun, deploy / 'tart-mcp.ts', stage / 'host/tart-mcp.cjs', meta)
    packages |= bundle(bun, service / 'src/desktop-worker.ts', stage / 'guest/lib/worker.cjs', meta)
    notices(stage, packages)
    for name in ('session.html', 'provision-tart.sh'):
        shutil.copyfile(deploy / name, stage / 'host' / name)
    for name in ('bundled-worker.sh', 'install-worker.sh'):
        shutil.copyfile(desktop / name, stage / 'host' / name)
    for name in ('voiceover-vm', 'voiceover-mcp'):
        shutil.copyfile(desktop / name, stage / 'scripts' / name)
        (stage / 'scripts' / name).chmod(0o755)
    shutil.copyfile(desktop / 'guest-worker', stage / 'guest/voiceover-mcp')
    (stage / 'guest/voiceover-mcp').chmod(0o755)
    shutil.copyfile(sdk / 'native/send-key.applescript', stage / 'guest/native/send-key.applescript')
    data = 'node_modules/tldts/dist/index.cjs.min.js'
    shutil.copyfile(sdk / data, stage / 'guest' / data)
    observer = stage / 'guest/native/darwin-arm64' / observer_name
    shutil.copytree(args.observer, observer, symlinks=True)
    run('/usr/bin/codesign', '--verify', '--deep', '--strict', observer)
    if not args.development:
        run('/usr/bin/xcrun', 'stapler', 'validate', observer)


def write_release(stage, args):
    files = {}
    for file in sorted(stage.rglob('*')):
        if file.is_symlink() or not (file.is_file() or file.is_dir()):
            raise ValueError(f'Unsupported entry {file}')
        if file.is_file():
            files[file.relative_to(stage).as_posix()] = digest(file)
    payload = stage / 'payload.sha256'
    payload.write_text(''.join(f'{sha}  {name}\n' for name, sha in files.items()
                               if name.startswith('guest/') or name == 'runtime/bun'))
    files[payload.name] = digest(payload)
    base = re.search(r'^base=(.+@sha256:[0-9a-f]{64})$', (stage / 'host/provision-tart.sh').read_text(), re.M)
    release = {
        'screenreaders': run('git', 'rev-parse', 'HEAD'),
        'modified': bool(run('git', 'status', '--porcelain')),
        'development': args.development,
        'worker': json.loads((service / 'package.json').read_text())['version'],
        'observer': files[f'guest/native/darwin-arm64/{observer_name}/Contents/MacOS/voiceover-observer'],
        'base': base[1],
        'bun': bun_version,
        'tart': tart_version,
        'payload': files[payload.name],
        'files': files,
    }
    (stage / 'release.json').write_text(json.dumps(release, indent=2) + '\n')
    archive = args.output / 'screen-reader-lab-runtime-darwin-arm64.zip'
    with zipfile.ZipFile(archive, 'w') as output:
        for name in sorted([*files, 'release.json']):
            file = stage / name
            entry = zipfile.ZipInfo(name)
            entry.external_attr = (0o100755 if file.stat().st_mode & 0o111 else 0o100644) << 16
            output.writestr(entry, file.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    checksum = f'{digest(archive)}  {archive.name}'
    archive.with_suffix('.zip.sha256').write_text(checksum + '\n')
    print(checksum)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('output', type=Path)
    parser.add_argument('--observer', type=Path, default=sdk / 'native/darwin-arm64' / observer_name)
    parser.add_argument('--development', action='store_true')
    args = parser.parse_args()
    if platform.system() != 'Darwin' or platform.machine() != 'arm64':
        parser.error('Build on an Apple silicon Mac')
    args.output = args.output.resolve()
    with tempfile.TemporaryDirectory() as temp:
        stage = Path(temp) / 'desktop'
        stage_files(stage, args)
        write_release(stage, args)


if __name__ == '__main__':
    main()
