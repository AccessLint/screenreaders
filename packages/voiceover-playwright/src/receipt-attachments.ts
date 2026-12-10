import type {
  VoiceOverApplicationSession,
  VoiceOverCommand,
  VoiceOverCommandReceipt,
  VoiceOverSession,
} from '@accesslint/voiceover';
import type { TestInfo } from '@playwright/test';

type Run = VoiceOverSession['run'];
type RunRequest = Parameters<Run>[0];
type RunOptions = Parameters<Run>[1];
type RunReceipt = Awaited<ReturnType<Run>>;

export function withReceiptAttachments<
  Session extends VoiceOverSession | VoiceOverApplicationSession,
>(session: Session, testInfo: TestInfo): Session {
  function run(
    request: { id: string; command: VoiceOverCommand },
    options?: RunOptions,
  ): Promise<VoiceOverCommandReceipt | Extract<RunReceipt, { outcome: 'pending' }>>;
  function run(request: RunRequest, options?: RunOptions): Promise<RunReceipt>;
  async function run(request: RunRequest, options?: RunOptions): Promise<RunReceipt> {
    const receipt = await session.run(request, options);
    const { command, id } = request;
    const name = command?.kind === 'act' ? command.action : (command?.kind ?? 'command');

    await testInfo.attach(`VoiceOver ${name} (${id})`, {
      body: JSON.stringify(receipt, null, 2),
      contentType: 'application/json',
    });

    return receipt;
  }

  return { ...session, run };
}
