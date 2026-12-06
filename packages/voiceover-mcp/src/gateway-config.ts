import { isAbsolute } from 'node:path';
import { z } from 'zod/v4';

const absolutePath = z.string().refine(isAbsolute, 'Use an absolute path.');
const httpsUrl = z.string().refine((input) => {
  const url = URL.parse(input);

  return !!url && url.protocol === 'https:' && !url.username && !url.password && !url.hash;
}, 'Use an HTTPS URL without credentials or a fragment.');
const guestId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);

export const gatewayConfig = z
  .strictObject({
    listenHost: z.string().min(1).default('127.0.0.1'),
    listenPort: z.int().min(1).max(65535).default(8443),
    resource: httpsUrl.refine((input) => {
      const url = URL.parse(input);

      return !!url && input === `${url.origin}/mcp`;
    }, 'Use the canonical public HTTPS URL ending in /mcp.'),
    tls: z.strictObject({ certFile: absolutePath, keyFile: absolutePath }),
    oauth: z.strictObject({
      issuer: httpsUrl.refine((input) => !URL.parse(input)?.search, 'Use the issuer identifier.'),
      jwksUrl: httpsUrl,
    }),
    allowedOrigins: z
      .array(httpsUrl.refine((input) => URL.parse(input)?.origin === input))
      .default([]),
    testUrls: z
      .array(
        z.string().transform((input, ctx) => {
          const url = URL.parse(input);
          if (
            !url ||
            (url.protocol !== 'http:' && url.protocol !== 'https:') ||
            url.username ||
            url.password
          ) {
            ctx.addIssue({ code: 'custom', message: 'Use a test URL without credentials.' });

            return z.NEVER;
          }

          return url.href;
        }),
      )
      .min(1),
    stateDirectory: absolutePath,
    guests: z
      .array(
        z.strictObject({
          id: guestId,
          sshHost: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i),
          keyFile: absolutePath,
          sshConfig: absolutePath,
        }),
      )
      .min(1)
      .max(32),
  })
  .refine(({ guests }) => new Set(guests.map((guest) => guest.id)).size === guests.length, {
    path: ['guests'],
    message: 'Use a unique ID for each guest.',
  })
  .refine(
    ({ guests }) =>
      new Set(guests.map((guest) => guest.sshHost.toLowerCase())).size === guests.length,
    {
      path: ['guests'],
      message: 'Use a separate SSH host alias for each guest.',
    },
  );

export type GatewayConfig = z.infer<typeof gatewayConfig>;
export type GatewayGuest = GatewayConfig['guests'][number];
