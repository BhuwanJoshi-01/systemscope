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
