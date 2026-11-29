import type { K6ExportPayload } from '@systemscope/spec';
import { getJson, sendJson } from './client.ts';

type Fetch = typeof fetch;

/**
 * Asks the runner to stop a load test. Calls in flight get a moment to finish, then the run ends
 * as cancelled. Returns why it could not, when it could not.
 */
export async function cancelLoad(
  runId: string,
  fetcher: Fetch = fetch,
): Promise<string | undefined> {
  const answer = await sendJson<{ error?: string }>(
    'POST',
    `/api/runs/${encodeURIComponent(runId)}/cancel`,
    {},
    fetcher,
  );
  return answer.status === 200 ? undefined : (answer.body.error ?? `It answered ${answer.status}.`);
}

/** Load tests as a k6 script for an environment, with what it leaves out. */
export function fetchK6(env: string, tests: readonly string[], fetcher: Fetch = fetch) {
  const query = new URLSearchParams({ env, tests: tests.join(',') });
  return getJson<K6ExportPayload>(`/api/export/k6?${query}`, fetcher);
}

/** Hands the browser a text file to save. */
export function saveText(filename: string, text: string, type = 'text/javascript'): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  // The download has started from the URL by now; let the browser free it soon after.
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
