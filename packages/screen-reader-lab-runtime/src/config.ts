import { isAbsolute } from 'node:path';
import { z } from 'zod/v4';
import { targetsSchema } from './hosted-policy.js';

const workerId = z.string().regex(/^[0-9]+$/);
const httpsUrl = z.url({ protocol: /^https$/ }).refine((input) => {
  const url = new URL(input);

  return !url.username && !url.password;
});

export const testUrlSchema = z.string().refine((input) => {
  const url = URL.parse(input);

  return url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
});

export const configSchema = z
  .strictObject({
    resource: httpsUrl.refine((input) => input === `${new URL(input).origin}/mcp`),
    oauth: z.strictObject({ issuer: httpsUrl, jwksUrl: httpsUrl }),
    binding: z.strictObject({ worker_id: workerId, account_id: workerId, user_id: workerId }),
    testUrl: testUrlSchema.optional(),
    testTargets: targetsSchema.optional(),
    stateDirectory: z.string().refine(isAbsolute),
    port: z.int().min(1).max(65_535).default(18443),
  })
  .refine((config) => !!config.testTargets !== !!config.testUrl);

export type ServiceConfig = z.infer<typeof configSchema>;
