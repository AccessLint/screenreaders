import type { AuthInfo } from '@modelcontextprotocol/server';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export const voiceOverScope = 'voiceover:run';
export const metadataPath = '/.well-known/oauth-protected-resource/mcp';

export interface WorkerBinding {
  worker_id: string;
  account_id: string;
  user_id: string;
}

export interface GatewayAuthorization {
  resource: string;
  oauth: { issuer: string; jwksUrl: string };
}

export function gatewayOAuth({ resource, oauth }: GatewayAuthorization, binding: WorkerBinding) {
  const keys = createRemoteJWKSet(new URL(oauth.jwksUrl));
  const metadataUrl = new URL(metadataPath, resource).href;
  const challenge = `Bearer resource_metadata="${metadataUrl}", scope="${voiceOverScope}"`;

  return {
    metadata: {
      resource,
      authorization_servers: [oauth.issuer],
      scopes_supported: [voiceOverScope],
      bearer_methods_supported: ['header'],
    },
    async authorize(header: string | undefined) {
      if (!header) {
        return { status: 401, challenge } as const;
      }

      const bearer = /^Bearer +([A-Za-z0-9._~+/=-]+)$/i.exec(header)?.[1];
      if (!bearer) {
        return { status: 400, challenge: `${challenge}, error="invalid_request"` } as const;
      }

      try {
        const { payload } = await jwtVerify(bearer, keys, {
          issuer: oauth.issuer,
          audience: resource,
          algorithms: ['RS256', 'ES256', 'PS256'],
          typ: 'at+jwt',
          requiredClaims: ['exp', 'iat', 'sub', 'client_id', 'jti'],
          clockTolerance: 5,
        });
        if (
          !payload.sub ||
          payload.sub.length > 512 ||
          typeof payload.client_id !== 'string' ||
          !payload.client_id ||
          payload.client_id.length > 512 ||
          typeof payload.jti !== 'string' ||
          typeof payload.iat !== 'number' ||
          payload.iat > Date.now() / 1000 + 5 ||
          payload.cnf !== undefined
        ) {
          return { status: 401, challenge: `${challenge}, error="invalid_token"` } as const;
        }

        if (
          typeof payload.scope !== 'string' ||
          !payload.scope.split(' ').includes(voiceOverScope)
        ) {
          return { status: 403, challenge: `${challenge}, error="insufficient_scope"` } as const;
        }

        if (
          payload.client_id !== 'accesslint-connector' ||
          payload.exp === undefined ||
          payload.exp - payload.iat > 60 ||
          payload.worker_id !== binding.worker_id ||
          payload.account_id !== binding.account_id ||
          payload.user_id !== binding.user_id
        ) {
          return { status: 403, challenge: `${challenge}, error="insufficient_scope"` } as const;
        }

        const auth: AuthInfo = {
          token: bearer,
          clientId: payload.client_id,
          scopes: [voiceOverScope],
          expiresAt: payload.exp,
          resource: new URL(resource),
          resourceMetadataUrl: metadataUrl,
          extra: {
            principal: JSON.stringify([payload.iss, payload.sub, payload.client_id]),
            reservation: payload.session_id,
            openUntil: payload.open_until,
          },
        };

        return { status: 200, auth } as const;
      } catch {
        return { status: 401, challenge: `${challenge}, error="invalid_token"` } as const;
      }
    },
  };
}
