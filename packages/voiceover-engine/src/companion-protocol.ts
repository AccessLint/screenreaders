import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { callId, cancelRequest, sessionRequest } from '@accesslint/voiceover-protocol';
import { z } from 'zod';
import { cacheDirectory } from './desktop-lock';
import { vmMcpChallengePattern, vmMcpSignaturePattern } from './vm-mcp-challenge';

export const vmMcpChallengeSchema = z.string().regex(vmMcpChallengePattern);

export function companionDiscoveryPath(appBundle: string) {
  const identity = createHash('sha256').update(appBundle).digest('hex');

  return join(cacheDirectory(), `companion-socket-${identity}`);
}

const privateRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('pair-mcp'), version: z.int() }),
  z.strictObject({ op: z.literal('vm-mcp-challenge'), version: z.int() }),
  z.strictObject({
    op: z.literal('pair-vm-mcp'),
    version: z.int(),
    signature: z.string().regex(vmMcpSignaturePattern),
  }),
  z.strictObject({ op: z.literal('permissions') }),
  z.strictObject({ op: z.literal('running') }),
]);

const request = z.discriminatedUnion('op', [...sessionRequest.options, ...privateRequest.options]);

export const clientMessage = z.union([z.strictObject({ id: callId, request }), cancelRequest]);

export type CompanionRequest = z.infer<typeof request>;
export type PrivateRequest = z.infer<typeof privateRequest>;
