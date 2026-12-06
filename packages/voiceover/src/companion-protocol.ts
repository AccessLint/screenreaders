import { createHash } from 'node:crypto';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import { voiceOverActionInput } from './desktop-actions';
import { cacheDirectory, type VoiceOverCleanup } from './desktop-lock';
import { applicationIdSchema } from './runner-protocol';
import type { SessionReceipt, VoiceOverCommandError, VoiceOverSessionStatus } from './voiceover';
import { vmMcpChallengePattern, vmMcpSignaturePattern } from './vm-mcp-challenge';

export const protocolVersion = 1;
export const directions = ['forward', 'backward', 'in', 'out'] as const;
const messageLimit = 256 * 1024;
const callId = z.int().positive();
const messageId = z.string().regex(/\S/).max(256);
const token = z.string().regex(/^[a-f0-9]{64}$/);
export const vmMcpChallengeSchema = z.string().regex(vmMcpChallengePattern);

export const accessSchema = z.strictObject({
  socket: z.string().startsWith('/').max(103),
  token,
});

export function companionDiscoveryPath(appBundle: string) {
  const identity = createHash('sha256').update(appBundle).digest('hex');

  return join(cacheDirectory(), `companion-socket-${identity}`);
}

export const targetSchema = z.union([
  z.strictObject({ url: z.string().max(8192) }),
  z.strictObject({ applicationId: applicationIdSchema }),
]);

export const companionCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('read') }),
  z.strictObject({ kind: z.literal('move'), direction: z.enum(directions) }),
  z.strictObject({ kind: z.literal('observe') }),
  voiceOverActionInput.extend({ kind: z.literal('act') }),
]);

const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('hello'), version: z.int(), token }),
  z.strictObject({ op: z.literal('pair-mcp'), version: z.int() }),
  z.strictObject({ op: z.literal('vm-mcp-challenge'), version: z.int() }),
  z.strictObject({
    op: z.literal('pair-vm-mcp'),
    version: z.int(),
    signature: z.string().regex(vmMcpSignaturePattern),
  }),
  z.strictObject({ op: z.literal('open'), target: targetSchema }),
  z.strictObject({
    op: z.literal('run'),
    id: messageId,
    command: companionCommandSchema,
    initiallyAborted: z.string().max(4096).optional(),
  }),
  z.strictObject({ op: z.literal('read') }),
  z.strictObject({ op: z.literal('move'), direction: z.enum(directions) }),
  z.strictObject({ op: z.literal('window') }),
  z.strictObject({ op: z.literal('permissions') }),
  z.strictObject({ op: z.literal('running') }),
  z.strictObject({
    op: z.literal('close'),
    reason: z.string().max(4096),
    retainDiagnostics: z.boolean(),
  }),
]);

export const clientMessage = z.union([
  z.strictObject({ id: callId, request }),
  z.strictObject({ cancel: callId, reason: z.string().max(4096) }),
]);

export type CompanionRequest = z.infer<typeof request>;

export interface CompanionSnapshot {
  status: VoiceOverSessionStatus;
  reason?: string;
  focusLost?: string;
}

export type CompanionMessage =
  | { id: number; result: unknown }
  | {
      id: number;
      error: string;
      cleanup?: VoiceOverCleanup;
      receipt?: VoiceOverCommandError['receipt'];
    }
  | { command: { id: string; key: string; receipt: SessionReceipt | { outcome: 'pending' } } }
  | { snapshot: CompanionSnapshot };

export function readCompanionMessages(socket: Socket, receive: (message: unknown) => void) {
  socket.setEncoding('utf8');
  let buffer = '';

  socket.on('data', (data: string) => {
    buffer += data;
    for (
      let newline = buffer.indexOf('\n');
      !socket.destroyed && newline !== -1;
      newline = buffer.indexOf('\n')
    ) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (Buffer.byteLength(line) > messageLimit) {
        socket.destroy(new Error('VoiceOver companion message exceeded the size limit.'));

        return;
      }

      try {
        receive(JSON.parse(line));
      } catch {
        socket.destroy(new Error('Invalid VoiceOver companion message.'));

        return;
      }
    }

    if (Buffer.byteLength(buffer) > messageLimit) {
      socket.destroy(new Error('VoiceOver companion message exceeded the size limit.'));
    }
  });
}

export function sendCompanionMessage(socket: Socket, message: unknown) {
  if (socket.destroyed) {
    return;
  }

  const data = `${JSON.stringify(message)}\n`;
  if (socket.writableLength + Buffer.byteLength(data) > messageLimit) {
    socket.destroy(new Error('VoiceOver companion message exceeded the size limit.'));

    return;
  }

  socket.write(data);
}
