import type { BlockedPayload, ConfirmPayload, TestSuitePayload } from '@systemscope/spec';
import type { Context, Hono } from 'hono';
import {
  type CallService,
  NoManifestError,
  parseCallRequest,
  parseTestRunRequest,
} from './calls.ts';

const body = async (request: Request): Promise<unknown> => request.json().catch(() => undefined);

/** Trust, calls, unlocks and runs over the runner's API. */
export function registerCallRoutes(app: Hono, calls: CallService): void {
  // Without a manifest there is nothing to trust or call: say so plainly.
  app.onError((error, c) => {
    if (error instanceof NoManifestError) return c.json({ error: error.message }, 409);
    console.error(error);
    return c.json({ error: 'Internal error in the SystemScope runner.' }, 500);
  });

  app.get('/api/trust', async (c) => c.json(await calls.trustStatus()));
  app.post('/api/trust', async (c) => c.json(await calls.trust()));
  app.delete('/api/trust', async (c) => c.json(await calls.revoke()));

  app.post('/api/requests', async (c) => {
    const parsed = parseCallRequest(await body(c.req.raw));
    if (typeof parsed === 'string') return c.json({ error: parsed }, 400);
    const outcome = await calls.call(parsed);
    switch (outcome.kind) {
      case 'done':
        return c.json(outcome.run);
      case 'confirm':
        return c.json(
          { confirmId: outcome.confirmId, reason: outcome.reason } satisfies ConfirmPayload,
          428,
        );
      case 'blocked':
        return c.json({ error: outcome.reason, code: outcome.code } satisfies BlockedPayload, 403);
      case 'invalid':
        return c.json({ error: outcome.reason }, 400);
    }
  });

  // 202 with the tests now running; their runs stream as they go. ?wait=1 answers with the runs.
  /** Starts tests, or a flow, and answers as the run request asks. */
  const startTests = async (c: Context, parsed: ReturnType<typeof parseTestRunRequest>) => {
    if (typeof parsed === 'string') return c.json({ error: parsed }, 400);
    const outcome = await calls.runTests(parsed);
    switch (outcome.kind) {
      case 'started':
        if (c.req.query('wait') === '1') return c.json({ runs: await outcome.done });
        return c.json({ tests: outcome.tests } satisfies TestSuitePayload, 202);
      case 'confirm':
        return c.json(
          { confirmId: outcome.confirmId, reason: outcome.reason } satisfies ConfirmPayload,
          428,
        );
      case 'blocked':
        return c.json({ error: outcome.reason, code: outcome.code } satisfies BlockedPayload, 403);
      case 'invalid':
        return c.json({ error: outcome.reason }, 400);
    }
  };

  app.post('/api/tests/run', async (c) =>
    startTests(c, parseTestRunRequest(await body(c.req.raw))),
  );

  /** Runs one flow by itself: `{ env, confirm? }`. */
  app.post('/api/flows/:id/run', async (c) => {
    const input = await body(c.req.raw);
    const fields = typeof input === 'object' && input !== null ? input : {};
    return startTests(c, parseTestRunRequest({ ...fields, flow: c.req.param('id') }));
  });

  /** Stops a load test that is running: calls in flight get a moment to finish. */
  app.post('/api/runs/:id/cancel', (c) => {
    if (calls.cancel(c.req.param('id'))) return c.json({ cancelling: true });
    return c.json({ error: 'That run is not a load test that is still running.' }, 409);
  });

  app.post('/api/unlock', async (c) => {
    const input = (await body(c.req.raw)) as { env?: unknown; name?: unknown } | undefined;
    if (typeof input?.env !== 'string' || typeof input.name !== 'string') {
      return c.json(
        { error: 'Send the environment ("env") and its name as you typed it ("name").' },
        400,
      );
    }
    if (!calls.unlock(input.env, input.name)) {
      return c.json({ error: `Type ${input.env} exactly to unlock it.` }, 400);
    }
    return c.json({ env: input.env, unlocked: true });
  });

  app.post('/api/lock', async (c) => {
    const input = (await body(c.req.raw)) as { env?: unknown } | undefined;
    if (typeof input?.env !== 'string')
      return c.json({ error: 'Say which environment to lock: "env".' }, 400);
    calls.lock(input.env);
    return c.json({ env: input.env, unlocked: false });
  });

  app.get('/api/stats', (c) => {
    const env = c.req.query('env');
    if (!env) return c.json({ error: 'Say which environment: ?env=local.' }, 400);
    return c.json(calls.statsFor(env));
  });

  app.get('/api/runs', async (c) => {
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 500);
    return c.json({ runs: await calls.runs(limit) });
  });

  app.get('/api/runs/:id', async (c) => {
    const run = await calls.run(c.req.param('id'));
    return run ? c.json(run) : c.json({ error: 'There is no such run.' }, 404);
  });
}
