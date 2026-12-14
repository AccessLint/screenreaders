import { z } from 'zod';

export const directions = ['forward', 'backward', 'in', 'out'] as const;
export const applicationIdSchema = z
  .string()
  .max(255)
  .regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?![\s\S])/);

export function parseURL(value: string | URL): string {
  try {
    const url = new URL(value);

    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    // The same error covers invalid URLs and unsupported protocols.
  }

  throw new Error('Provide an absolute HTTP or HTTPS URL without embedded credentials.');
}

const afterLastCharacter = '(?![\\s\\S])';

const testText = z
  .string()
  .min(1)
  .max(1024)
  .regex(new RegExp(`^[ -~]+${afterLastCharacter}`));

const actionSchema = z.enum([
  'vo-next',
  'vo-previous',
  'vo-interact',
  'vo-stop-interacting',
  'vo-to-keyboard',
  'vo-activate',
  'vo-rotor',
  'left',
  'right',
  'up',
  'down',
  'return',
  'escape',
  'tab',
  'shift-tab',
  'type-test-text',
]);

export const voiceOverActionInput = z.strictObject({
  action: actionSchema,
  text: testText
    .optional()
    .describe('Printable ASCII test data. Required only for type-test-text.'),
  observationMs: z
    .number()
    .int()
    .min(100)
    .max(5000)
    .optional()
    .describe(
      'Maximum time after input to accept samples. Defaults to 500 for sequential navigation and 1000 otherwise.',
    ),
  expectedPhrase: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe(
      'Case-sensitive text to wait for in a fresh VoiceOver phrase. Return early once observed.',
    ),
});

export const navigationCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('read') }),
  z.strictObject({ kind: z.literal('move'), direction: z.enum(directions) }),
]);

export const appleEventsActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ kind: z.literal('act'), action: z.literal('vo-activate') }),
  z.strictObject({ kind: z.literal('act'), action: z.literal('type-test-text'), text: testText }),
]);
// Local tests can collect multiple samples without widening the MCP input schema.
const sampleOptions = voiceOverActionInput.pick({ observationMs: true, expectedPhrase: true });
export const safariActionSchema = z.discriminatedUnion('action', [
  appleEventsActionSchema.options[0].extend(sampleOptions.shape),
  appleEventsActionSchema.options[1].extend(sampleOptions.shape),
]);
export type AppleEventsAction = z.infer<typeof safariActionSchema>;

export const rotorCommandSchema = z.strictObject({
  kind: z.literal('rotor'),
  action: z.enum([
    'open',
    'next-list',
    'previous-list',
    'next-item',
    'previous-item',
    'select',
    'cancel',
  ]),
});
export type VoiceOverRotorCommand = z.infer<typeof rotorCommandSchema>;

export const appleEventsCommandSchema = z.union([
  ...navigationCommandSchema.options,
  ...appleEventsActionSchema.options,
  rotorCommandSchema,
]);

export const desktopCommandSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('observe') }),
  voiceOverActionInput.extend({ kind: z.literal('act') }),
]);
export type VoiceOverDesktopCommand = z.infer<typeof desktopCommandSchema>;

export const sampleSchema = z.object({
  phrase: z.string(),
  voiceOverCursor: z.string(),
  keyboardCursor: z.string(),
});

export type Observation = z.infer<typeof sampleSchema> & { timeMs: number };
export type ObserveResult = {
  outcome: 'observed' | 'blocked';
  message?: string;
  observation?: Observation;
};

export type ActResult = {
  outcome: 'observed' | 'blocked' | 'interrupted';
  actionStatus: 'not-sent' | 'sent' | 'unknown';
  message?: string;
  action?: z.infer<typeof actionSchema> | VoiceOverRotorCommand['action'];
  rotorOpen?: boolean;
  baseline?: Observation;
  samples?: Observation[];
  after?: Observation;
};
