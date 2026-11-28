import { z } from 'zod';
import { Expect, Extract } from './expect.ts';
import { Duration, Scalar } from './primitives.ts';
import { EndpointRef } from './refs.ts';

const description = z.string().optional().meta({ description: 'What this profile is for.' });

/** A secret-bearing field: write a placeholder such as ${env:API_TOKEN}, never the value itself. */
const secret = (what: string) =>
  z
    .string()
    .min(1)
    .meta({
      description: `${what}. Use a placeholder such as \${env:NAME}; never paste the real value.`,
    });

export const BearerAuth = z
  .strictObject({ type: z.literal('bearer'), token: secret('The token'), description })
  .meta({ id: 'BearerAuth', description: 'Sends "Authorization: Bearer <token>".' });

export const ApiKeyAuth = z
  .strictObject({
    type: z.literal('apiKey'),
    in: z.enum(['header', 'query', 'cookie']),
    name: z.string().min(1).meta({ description: 'Header, query parameter or cookie name.' }),
    value: secret('The key'),
    description,
  })
  .meta({
    id: 'ApiKeyAuth',
    description: 'Sends an API key in a header, query parameter or cookie.',
  });

export const BasicAuth = z
  .strictObject({
    type: z.literal('basic'),
    username: z.string().min(1),
    password: secret('The password'),
    description,
  })
  .meta({ id: 'BasicAuth', description: 'HTTP basic authentication.' });

export const CookieAuth = z
  .strictObject({
    type: z.literal('cookie'),
    name: z.string().min(1),
    value: secret('The cookie value'),
    description,
  })
  .meta({ id: 'CookieAuth', description: 'Sends a fixed cookie.' });

export const OAuth2Auth = z
  .strictObject({
    type: z.literal('oauth2'),
    grant: z.literal('client_credentials').optional(),
    tokenUrl: z.string().min(1),
    clientId: z.string().min(1),
    clientSecret: secret('The client secret'),
    scope: z.string().optional(),
    audience: z.string().optional(),
    cacheFor: Duration.optional().meta({
      description: 'Reuse the token this long (default: its expiry).',
    }),
    description,
  })
  .meta({
    id: 'OAuth2Auth',
    description: 'OAuth 2 client credentials: fetches a token, then sends it as a bearer token.',
  });

export const LoginStep = z
  .strictObject({
    call: EndpointRef,
    params: z.record(z.string(), Scalar).optional(),
    query: z.record(z.string(), z.union([Scalar, z.array(Scalar)])).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.unknown().optional(),
    extract: Extract.optional(),
    expect: Expect.optional(),
    waitForFresh: z.boolean().optional().meta({
      description:
        'For one-time codes (TOTP): wait for the next 30-second window if the current code was already used, because servers reject a code twice.',
    }),
  })
  .meta({ id: 'LoginStep', description: 'One request of a login flow.' });

export const LoginAuth = z
  .strictObject({
    type: z.literal('login'),
    steps: z.array(LoginStep).min(1).max(3).meta({
      description:
        'One to three requests, for example sign in, then send a 2FA code. Values extracted by a step can be used by later steps as ${name}.',
    }),
    apply: z
      .union([
        z.strictObject({
          header: z.string().min(1),
          value: z.string().min(1).meta({ description: 'For example "Bearer ${token}".' }),
        }),
        z.strictObject({ cookieJar: z.literal(true) }),
      ])
      .meta({
        description:
          'How the session is sent afterwards: a header built from extracted values, or the cookies the login set.',
      }),
    cacheFor: Duration.optional().meta({
      description: 'Reuse the session this long before logging in again.',
    }),
    refreshOn: z.array(z.number().int().min(100).max(599)).optional().meta({
      description: 'Log in again when a call returns one of these statuses, for example [401].',
    }),
    description,
  })
  .meta({
    id: 'LoginAuth',
    description: 'Logs in by calling your own endpoints, then reuses the session.',
  });

export const AuthProfile = z
  .discriminatedUnion('type', [
    BearerAuth,
    ApiKeyAuth,
    BasicAuth,
    CookieAuth,
    OAuth2Auth,
    LoginAuth,
  ])
  .meta({ id: 'AuthProfile', description: 'How to authenticate calls that need it.' });

export type AuthProfile = z.infer<typeof AuthProfile>;
export type LoginAuth = z.infer<typeof LoginAuth>;
export type LoginStep = z.infer<typeof LoginStep>;
