import { z } from 'zod/v4';

export const configSchema = z.strictObject({
  testUrl: z.url({ protocol: /^https?$/ }).refine((input) => {
    const url = new URL(input);

    return !url.username && !url.password;
  }),
});
