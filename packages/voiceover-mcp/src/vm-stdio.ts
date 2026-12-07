import type { Readable } from 'node:stream';
import { vmMcpChallengePrefix } from '../../voiceover-engine/src/vm-mcp-challenge.ts';

export const vmMcpReady = `${vmMcpChallengePrefix} ready`;

export function readHandshakeLine(input: Readable, signal: AbortSignal) {
  signal.throwIfAborted();

  return new Promise<string>((resolve, reject) => {
    const line: number[] = [];

    function cleanup() {
      input.off('readable', read);
      input.off('end', ended);
      input.off('close', ended);
      input.off('error', fail);
      signal.removeEventListener('abort', aborted);
    }

    function fail(error: unknown) {
      cleanup();
      reject(error);
    }

    function ended() {
      fail(new Error('The VM MCP connection closed during authentication.'));
    }

    function aborted() {
      fail(signal.reason);
    }

    // Leave subsequent bytes in the stream for the MCP transport.
    function read() {
      for (let byte: Buffer | null = input.read(1); byte !== null; byte = input.read(1)) {
        const value = byte.readUInt8();
        if (value === 10) {
          cleanup();
          resolve(Buffer.from(line).toString('utf8'));

          return;
        }

        if (line.length >= 256) {
          fail(new Error('The VM MCP authentication line exceeded the size limit.'));

          return;
        }

        line.push(value);
      }
    }

    if (input.destroyed || input.readableEnded) {
      ended();

      return;
    }

    input.on('readable', read);
    input.once('end', ended);
    input.once('close', ended);
    input.once('error', fail);
    signal.addEventListener('abort', aborted, { once: true });
  });
}
