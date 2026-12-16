import { type ParseArgsOptionsConfig, parseArgs } from 'node:util';

export class UsageError extends Error {}

export const preview = { type: 'boolean' } as const;
export const renew = { type: 'boolean' } as const;

export function workerCommand<Name extends string, const Options extends ParseArgsOptionsConfig>(
  name: Name,
  syntax: string,
  options: Options,
) {
  const usage = `voiceover-worker ${name} ${syntax}`.trimEnd();

  function parseOptions(args: string[]) {
    try {
      return parseArgs({ args, options, strict: true, tokens: true });
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      const reason =
        code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE'
          ? 'Check that each option has the required value.'
          : 'Use only the options shown for this command.';
      throw new UsageError(`Usage: ${usage}\n${reason}`);
    }
  }

  function parse(args: string[]) {
    const { values, tokens } = parseOptions(args);
    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== 'option') {
        throw new UsageError(`Usage: ${usage}`);
      }

      if (seen.has(token.name)) {
        throw new UsageError(`Usage: ${usage}\nProvide --${token.name} only once.`);
      }

      if (token.value === '') {
        throw new UsageError(`Usage: ${usage}\nSupply a value for --${token.name}.`);
      }
      seen.add(token.name);
    }

    return { name, values };
  }

  return { name, usage, parse };
}

export const observerCommands = [
  workerCommand('verify', '[--preview]', { preview }),
  workerCommand('authorize', '[--preview]', { preview }),
];

export function findCommand<T extends { name: string; usage: string }>(
  commands: T[],
  name: string | undefined,
) {
  const command = commands.find((entry) => entry.name === name);
  if (!command) {
    throw new UsageError(commands.map(({ usage }) => `Usage: ${usage}`).join('\n'));
  }

  return command;
}

export async function runWorker<Request extends { name: string }>(
  parse: (args: string[]) => Request,
  run: (command: Request) => Promise<void>,
) {
  let program = 'voiceover-worker';
  try {
    const command = parse(process.argv.slice(2));
    program += ` ${command.name}`;
    await run(command);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message);
      process.exitCode = 2;
    } else {
      console.error(`${program}: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}
