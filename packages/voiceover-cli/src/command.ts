export const usage = 'Usage: voiceover open <url>';

type Command = { command: 'help' } | { command: 'open'; url: string };

export function parseCommand(args: readonly string[]): Command {
  const [command, url] = args;
  if (args.length === 1 && (command === '-h' || command === '--help')) {
    return { command: 'help' };
  }
  if (args.length !== 2 || command !== 'open' || url === undefined) throw new Error(usage);
  return { command: 'open', url };
}
