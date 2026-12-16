import { serveLocal, verifyObserver } from './local.js';

async function run([command, ...args]: string[]) {
  if (command === 'stdio' && !args.length) {
    return serveLocal();
  }

  if (
    (command === 'authorize' || command === 'verify') &&
    (!args.length || (args.length === 1 && args[0] === '--preview'))
  ) {
    return verifyObserver(command === 'authorize', args.length === 1);
  }
  throw new Error('Use stdio, authorize [--preview] or verify [--preview].');
}

void run(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
