import { runDesktop } from './package-desktop.ts';

const [task, ...args] = process.argv.slice(2);
if (task === 'package:desktop' || task === 'release:desktop') {
  runDesktop(args, task);
} else {
  console.error('Usage: bun run package:desktop | release:desktop [options] [OUTPUT]');
  process.exitCode = 2;
}
