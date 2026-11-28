import type { AuthProfile } from '@systemscope/spec';
import type { HttpRequest } from '../http/client.ts';

/** What signing in adds to a request. */
export interface AuthAddition {
  headers: Record<string, string>;
  query: Record<string, string>;
  cookies: Record<string, string>;
}

export const NO_AUTH: AuthAddition = { headers: {}, query: {}, cookies: {} };

/** Profiles whose credentials are fixed values (after their placeholders are filled in). */
export type FixedAuthProfile = Extract<
  AuthProfile,
  { type: 'bearer' | 'apiKey' | 'basic' | 'cookie' }
>;

export function isFixedProfile(profile: AuthProfile): profile is FixedAuthProfile {
  return ['bearer', 'apiKey', 'basic', 'cookie'].includes(profile.type);
}

/**
 * Fills in a fixed profile's placeholders (so its secrets are resolved by the runner) and says
 * what to add to a request. `render` fills in one template string.
 */
export async function fixedAuth(
  profile: FixedAuthProfile,
  render: (template: string) => Promise<string>,
): Promise<AuthAddition> {
  const added: AuthAddition = { headers: {}, query: {}, cookies: {} };
  switch (profile.type) {
    case 'bearer':
      added.headers.authorization = `Bearer ${await render(profile.token)}`;
      break;
    case 'apiKey': {
      const value = await render(profile.value);
      if (profile.in === 'header') added.headers[profile.name.toLowerCase()] = value;
      else if (profile.in === 'query') added.query[profile.name] = value;
      else added.cookies[profile.name] = value;
      break;
    }
    case 'basic': {
      const pair = `${await render(profile.username)}:${await render(profile.password)}`;
      added.headers.authorization = `Basic ${Buffer.from(pair, 'utf8').toString('base64')}`;
      break;
    }
    case 'cookie':
      added.cookies[profile.name] = await render(profile.value);
      break;
  }
  return added;
}

/**
 * Adds sign-in details to an assembled request. The profile wins over a header or query value
 * of the same name; choose `auth: none` to send your own. Cookies join any already set.
 */
export function withAuth(request: HttpRequest, added: AuthAddition): HttpRequest {
  const headers = { ...(request.headers ?? {}), ...added.headers };
  const cookies = Object.entries(added.cookies).map(([name, value]) => `${name}=${value}`);
  if (cookies.length > 0) {
    headers.cookie = [headers.cookie, ...cookies].filter(Boolean).join('; ');
  }
  let url = request.url;
  if (Object.keys(added.query).length > 0) {
    const parsed = new URL(request.url);
    for (const [name, value] of Object.entries(added.query)) parsed.searchParams.set(name, value);
    url = parsed.href;
  }
  return { ...request, url, headers };
}
