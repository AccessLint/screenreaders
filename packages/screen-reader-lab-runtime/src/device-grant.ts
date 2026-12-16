import {
  Configuration,
  initiateDeviceAuthorization,
  pollDeviceAuthorizationGrant,
  ResponseBodyError,
} from 'openid-client';
import { z } from 'zod/v4';

const clientId = 'accesslint-screen-reader-lab';
const scope = 'voiceover:enroll';

export class PairingError extends Error {
  readonly reason: 'denied' | 'expired' | 'revoked';

  constructor(reason: PairingError['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

export const deviceGrant = z.object({
  device_code: z.string().min(32),
  user_code: z.string().regex(/^[A-Z0-9]{8}$/),
  verification_uri: z.url(),
  expires_in: z.int().positive().max(600),
  interval: z.int().positive(),
  expiresAt: z.int().positive(),
});

export function enrollmentClient(issuer: string) {
  const config = new Configuration(
    {
      issuer,
      device_authorization_endpoint: new URL('/oauth/authorize_device', issuer).href,
      token_endpoint: new URL('/oauth/token', issuer).href,
    },
    clientId,
  );
  config.timeout = 10;

  return {
    async request() {
      const start = Date.now();
      const grant = await initiateDeviceAuthorization(config, { scope });

      return deviceGrant.parse({ ...grant, expiresAt: start + grant.expires_in * 1000 });
    },
    async authorize(grant: z.infer<typeof deviceGrant>) {
      const signal = AbortSignal.timeout(Math.max(0, grant.expiresAt - Date.now()));
      const token = await pollDeviceAuthorizationGrant(config, grant, undefined, { signal });
      if (
        token.scope !== scope ||
        token.refresh_token ||
        token.token_type.toLowerCase() !== 'bearer'
      ) {
        throw new Error('AccessLint returned an unexpected Mac enrollment token.');
      }

      return token.access_token;
    },
    async register(accessToken: string, secret: string) {
      const reply = await fetch(new URL('/api/v1/voiceover_worker/enroll', issuer), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ worker_secret: secret }),
      });
      if (reply.status === 409) {
        return false;
      }

      if (reply.status !== 201) {
        throw new Error(
          'Could not register this Mac. Check your workspace access and run enrollment again.',
        );
      }

      return true;
    },
  };
}

export function grantRejection(error: unknown) {
  if (error instanceof ResponseBodyError) {
    if (error.error === 'access_denied') {
      return new PairingError('denied', 'Mac approval was denied.');
    }

    if (error.error === 'expired_token' || error.error === 'invalid_grant') {
      return new PairingError(
        'expired',
        'The verification code is no longer valid. Run enrollment again.',
      );
    }
  }

  return undefined;
}
