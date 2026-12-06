export const usage = `Usage: voiceover open <url>
       voiceover lock status
       voiceover lock recover <run-id>`;

type Command =
  | { command: 'help' }
  | { command: 'lock-status' }
  | { command: 'lock-recover'; runId: string }
  | { command: 'open'; url: string };

export function parseCommand(args: readonly string[]): Command {
  const [command, argument, runId] = args;

  if (args.length === 1 && (command === '-h' || command === '--help')) {
    return { command: 'help' };
  }

  if (command === 'lock') {
    if (argument === 'status' && args.length === 2) return { command: 'lock-status' };

    if (argument === 'recover' && args.length === 3 && runId) {
      return { command: 'lock-recover', runId };
    }
  }

  if (command === 'open' && args.length === 2 && argument !== undefined) {
    return { command: 'open', url: argument };
  }

  throw new Error(usage);
}
