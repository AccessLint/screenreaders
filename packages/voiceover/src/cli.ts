#!/usr/bin/env node
import { errorMessage, main, SessionCancellation } from './voiceover';

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = error instanceof SessionCancellation ? error.exitCode : 1;
});
