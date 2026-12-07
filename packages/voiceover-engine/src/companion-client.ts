import { readFile } from 'node:fs/promises';
import {
  accessSchema,
  type Access,
  connectCompanion,
  connectSocket,
  openCompanionSession,
  parseTarget,
  protocolVersion,
  type VoiceOverTarget,
} from '@accesslint/voiceover-protocol';
import {
  type CompanionRequest,
  companionDiscoveryPath,
  type PrivateRequest,
  vmMcpChallengeSchema,
} from './companion-protocol';
import type { VoiceOverPermissions } from './macos';

type Options = { signal?: AbortSignal };

export async function pairVoiceOverCompanion(
  appBundle: string,
  {
    signal,
    proveVmKey,
  }: Options & { proveVmKey?: (challenge: string, signal: AbortSignal) => Promise<string> } = {},
) {
  let path: string;
  try {
    const locator = await readFile(companionDiscoveryPath(appBundle), { encoding: 'utf8', signal });
    path = accessSchema.shape.socket.parse(locator);
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error('Open VoiceOver Companion before requesting MCP access.', {
      cause: error,
    });
  }

  const { connection } = await connectSocket<PrivateRequest>(path, signal);
  const deadline = AbortSignal.timeout(40_000);
  const approval = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    let request: CompanionRequest = { op: 'pair-mcp', version: protocolVersion };
    if (proveVmKey) {
      const challenge = await connection.request(
        { op: 'vm-mcp-challenge', version: protocolVersion },
        approval,
        false,
      );
      const signature = await proveVmKey(vmMcpChallengeSchema.parse(challenge.result), approval);
      request = { op: 'pair-vm-mcp', version: protocolVersion, signature };
    }

    const { result } = await connection.request(request, approval, false);
    const access = accessSchema.parse(result);
    if (access.socket !== path) {
      throw new Error('The VoiceOver companion returned access for a different socket.');
    }

    return {
      access,
      signal: connection.stop.signal,
      close: () => connection.end(),
    };
  } catch (error) {
    connection.end();
    throw error;
  }
}

async function companionDiagnostic<T>(
  access: Access,
  op: 'permissions' | 'running',
  signal?: AbortSignal,
) {
  const connection = await connectCompanion<PrivateRequest>(access, signal);
  try {
    return (await connection.request({ op }, signal, false)).result as T;
  } finally {
    connection.end();
  }
}

export async function openMcpSession(
  access: Access,
  target: VoiceOverTarget,
  { signal }: Options = {},
) {
  return (await openCompanionSession(access, parseTarget(target), signal)).session;
}

export function getMcpVoiceOverRunning(access: Access, { signal }: Options = {}) {
  return companionDiagnostic<boolean>(access, 'running', signal);
}

export function getMcpVoiceOverPermissions(access: Access, { signal }: Options = {}) {
  return companionDiagnostic<VoiceOverPermissions>(access, 'permissions', signal);
}
