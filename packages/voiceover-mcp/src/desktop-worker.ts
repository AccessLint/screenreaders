import { serveLocal, verifyObserver } from './local.js';
import { findCommand, observerCommands, runWorker, workerCommand } from './worker-arguments.js';

const commands = [workerCommand('stdio', '', {}), ...observerCommands];

function parse([name, ...args]: string[]) {
  return findCommand(commands, name).parse(args);
}

void runWorker(parse, async (command) => {
  if (command.name === 'stdio') {
    return serveLocal();
  }

  return verifyObserver(command.name === 'authorize', !!command.values.preview);
});
