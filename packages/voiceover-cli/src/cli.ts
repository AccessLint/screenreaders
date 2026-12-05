#!/usr/bin/env node
import { captureVoiceOver } from '@accesslint/voiceover';
import { parseCommand, usage } from './command';

async function main(args: readonly string[]) {
  const cancellation = new AbortController();
  let exitCode = 1;
  function abort(message: string, status: number) {
    if (cancellation.signal.aborted) return;
    exitCode = status;
    cancellation.abort(new Error(message));
  }
  const interrupt = () => abort('VoiceOver session interrupted.', 130);
  const stop = () => abort('VoiceOver session stopped.', 143);

  try {
    const request = parseCommand(args);
    if (request.command === 'help') {
      console.log(usage);
      return;
    }
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', stop);
    const transcript = await captureVoiceOver(request.url, { signal: cancellation.signal });
    console.log(JSON.stringify(transcript));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = exitCode;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', stop);
  }
}

void main(process.argv.slice(2));
