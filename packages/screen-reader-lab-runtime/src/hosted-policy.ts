import { createHash } from 'node:crypto';
import {
  matchesVoiceOverDomains,
  validVoiceOverDomain,
  type VoiceOverSessionOptions,
} from '@accesslint/voiceover';
import { z } from 'zod/v4';

function webUrl(input: string) {
  if (!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(input) || /[\s\\\p{Cc}]/u.test(input)) {
    return;
  }
  const url = URL.parse(input);
  if (url && matchesVoiceOverDomains(url, ['*'])) {
    return url;
  }
}

export const targetsSchema = z
  .array(z.string().min(1).max(2048))
  .min(1)
  .max(50)
  .refine(
    (rules) =>
      rules.join('\n').length <= 16_384 &&
      ((rules.length === 1 && rules[0] === '*') ||
        rules.every(
          (rule) => !/[\r\n]/.test(rule) && (webUrl(rule) || validVoiceOverDomain(rule)),
        )),
  );

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function hostedPolicy(config: { testTargets?: string[]; testUrl?: string }) {
  const rules = targetsSchema.parse(config.testTargets ?? [config.testUrl]);
  const policyHash = digest(rules.join('\n'));
  const domains = rules.filter((rule) => !webUrl(rule));
  const legacy = rules.length === 1 && !domains.length;

  return (
    input: string,
    claims?: Record<string, unknown>,
  ): VoiceOverSessionOptions['navigation'] => {
    const url = webUrl(input);
    if (!url) {
      return;
    }

    if (!legacy || claims?.targetHash !== undefined || claims?.policyHash !== undefined) {
      if (claims?.targetHash !== digest(input) || claims.policyHash !== policyHash) {
        return;
      }
    }

    if (matchesVoiceOverDomains(url, domains)) {
      return { domains };
    }

    if (rules.includes(input)) {
      return 'exact-url';
    }
  };
}
