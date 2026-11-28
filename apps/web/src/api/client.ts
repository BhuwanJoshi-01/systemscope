import type { ErrorResponse } from '@systemscope/spec';

/** The browser has no session: it was not opened with the link `systemscope serve` printed. */
export class SessionError extends Error {
  constructor() {
    super('Not signed in to this SystemScope runner.');
    this.name = 'SessionError';
  }
}

/** The runner could not be reached at all (stopped, or a static demo build). */
export class OfflineError extends Error {
  constructor(cause?: unknown) {
    super('The SystemScope runner is not reachable.', { cause });
    this.name = 'OfflineError';
  }
}

/** Any other failed request, with the runner's own message. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

type Fetch = typeof fetch;

/** GETs JSON from the runner, turning failures into the errors above. */
export async function getJson<T>(path: string, fetcher: Fetch = fetch): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(path, {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
  } catch (error) {
    throw new OfflineError(error);
  }
  if (response.status === 401) throw new SessionError();
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) {
    // A static host answers with HTML for unknown paths: there is no runner behind it.
    throw new OfflineError(new Error(`Expected JSON from ${path}, got ${type || 'nothing'}`));
  }
  const body = (await response.json()) as T | ErrorResponse;
  if (!response.ok) {
    throw new ApiError(
      response.status,
      (body as ErrorResponse).error ?? `Request failed with ${response.status}`,
    );
  }
  return body as T;
}

/** An answer from the runner: its status and JSON body, whatever the status. */
export interface JsonAnswer<T = unknown> {
  status: number;
  body: T;
}

/**
 * Sends JSON to the runner and returns the status and body, without treating 4xx answers as
 * errors: callers such as the Console decide what 428, 403 or 400 mean. The browser adds the
 * page's own Origin, which the runner requires for every change.
 */
export async function sendJson<T = unknown>(
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body: unknown = {},
  fetcher: Fetch = fetch,
): Promise<JsonAnswer<T>> {
  let response: Response;
  try {
    response = await fetcher(path, {
      method,
      credentials: 'same-origin',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new OfflineError(error);
  }
  if (response.status === 401) throw new SessionError();
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) {
    throw new OfflineError(new Error(`Expected JSON from ${path}, got ${type || 'nothing'}`));
  }
  return { status: response.status, body: (await response.json()) as T };
}

/** Sends JSON and returns the body, turning any non-2xx answer into an ApiError. */
export async function postJson<T>(
  path: string,
  body: unknown = {},
  fetcher: Fetch = fetch,
): Promise<T> {
  return expectOk(await sendJson<T>('POST', path, body, fetcher));
}

export async function deleteJson<T>(path: string, fetcher: Fetch = fetch): Promise<T> {
  return expectOk(await sendJson<T>('DELETE', path, {}, fetcher));
}

function expectOk<T>(answer: JsonAnswer<T>): T {
  if (answer.status < 200 || answer.status > 299) {
    throw new ApiError(
      answer.status,
      (answer.body as ErrorResponse | undefined)?.error ?? `Request failed with ${answer.status}`,
    );
  }
  return answer.body;
}
