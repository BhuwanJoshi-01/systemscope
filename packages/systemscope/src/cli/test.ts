import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { hasErrors, type Manifest, type RunRecord, type TestRunRequest } from '@systemscope/spec';
import { configDir, loadUserConfig } from '../config/user-config.ts';
import { ExitCode } from '../exit-codes.ts';
import { loadManifest } from '../manifest/load.ts';
import { CallService, type TrustDecider } from '../runner/calls.ts';
import { EventHub } from '../runner/events.ts';
import { TrustStore } from '../trust/store.ts';
import { displayPath, formatText, type Output, paint } from './output.ts';
import {
  exitCodeFor,
  formatGithubRuns,
  formatJunit,
  formatRun,
  formatSummary,
} from './test-report.ts';

export interface TestOptions {
  /** Manifest file or project folder; the current folder by default. */
  manifest?: string;
  env?: string;
  tag?: string[];
  type?: string[];
  smoke?: boolean;
  json?: boolean;
  /** Also write a JUnit XML report here; "-" prints it instead of the usual report. */
  junit?: string;
  format?: 'pretty' | 'github';
  /** Locked environments to unlock for this run. */
  allowEnv?: string[];
  /** Agree to calls that can change data. */
  yes?: boolean;
  /** Trust the workspace for this run only. */
  trust?: boolean;
  cwd?: string;
  /** SystemScope's settings folder (trust, allowFiles); the user's by default. */
  configDir?: string;
  processEnv?: NodeJS.ProcessEnv;
}

/** --trust: this run may reach what the manifest names, and nothing is saved. */
const ONE_RUN_TRUST: TrustDecider = {
  isTrusted: async () => true,
  trust: async () => undefined,
  revoke: async () => undefined,
};

/** The environment to test in: the one asked for, else the default, the only one, or local. */
export function pickEnvironment(
  manifest: Manifest,
  asked?: string,
): { env: string } | { error: string } {
  const environments = manifest.environments ?? {};
  const names = Object.keys(environments);
  if (names.length === 0) {
    return {
      error:
        'The manifest has no environments to test in. Add one under environments:, with the URLs of your services.',
    };
  }
  if (asked !== undefined) {
    return names.includes(asked)
      ? { env: asked }
      : { error: `There is no environment ${asked}. Choose one of: ${names.join(', ')}.` };
  }
  const chosen =
    names.find((name) => environments[name]?.default === true) ??
    (names.length === 1 ? names[0] : names.includes('local') ? 'local' : undefined);
  return chosen
    ? { env: chosen }
    : { error: `Say which environment to test in with --env: ${names.join(', ')}.` };
}

/**
 * `systemscope test [ids...]`: runs the manifest's tests against one environment, with the
 * same guards as the web UI. Exit code 0 when everything passed, 1 when something failed or
 * could not run, 2 for a broken manifest or bad options, 4 when a guard said no.
 */
export async function testCommand(
  ids: readonly string[],
  options: TestOptions,
  out: Output,
): Promise<ExitCode> {
  const cwd = options.cwd ?? process.cwd();
  const started = Date.now();
  const json = options.json === true;
  const junitOnly = options.junit === '-';
  const report = (text: string, code: string, exit: ExitCode) => {
    out.write(
      json ? `${JSON.stringify({ ok: false, code, error: text }, null, 2)}\n` : `${text}\n`,
    );
    return exit;
  };

  const loaded = await loadManifest(resolve(cwd, options.manifest ?? '.'));
  if (!loaded.manifest || !loaded.graph || hasErrors(loaded.diagnostics)) {
    if (!json) out.write(formatText(loaded.diagnostics, out, cwd));
    return report(
      'Fix the problems in the manifest before running tests.',
      'invalid',
      ExitCode.Usage,
    );
  }
  const picked = pickEnvironment(loaded.manifest, options.env);
  if ('error' in picked) return report(picked.error, 'usage', ExitCode.Usage);
  const env = picked.env;

  const settingsDir = options.configDir ?? configDir();
  const settings = await loadUserConfig(settingsDir);
  const hub = new EventHub();
  const service = new CallService({
    workspace: { lastGood: loaded },
    trust: options.trust ? ONE_RUN_TRUST : new TrustStore(join(settingsDir, 'trust.json')),
    allowFiles: settings.config.allowFiles,
    hub,
    dataDir: join(dirname(loaded.path), '.systemscope'),
    ...(options.processEnv ? { processEnv: options.processEnv } : {}),
  });
  for (const name of options.allowEnv ?? []) service.unlock(name, name);

  const request: TestRunRequest = {
    env,
    ...(ids.length > 0 ? { ids: [...ids] } : {}),
    ...(options.tag?.length ? { tags: options.tag } : {}),
    ...(options.type?.length ? { types: options.type } : {}),
    ...(options.smoke ? { preset: 'smoke' as const } : {}),
  };
  let outcome = await service.runTests(request);
  if (outcome.kind === 'confirm' && options.yes) {
    outcome = await service.runTests({ ...request, confirm: outcome.confirmId });
  }
  switch (outcome.kind) {
    case 'invalid':
      return report(outcome.reason, 'invalid', ExitCode.Usage);
    case 'confirm':
      return report(`${outcome.reason}\nPass --yes to run them.`, 'confirm', ExitCode.Blocked);
    case 'blocked':
      return report(
        outcome.code === 'untrusted'
          ? `${outcome.reason}\nReview what it reaches with \`systemscope trust\`, or pass --trust to trust it for this run.`
          : outcome.reason,
        outcome.code,
        ExitCode.Blocked,
      );
    case 'started':
      break;
  }

  const pretty = !json && !junitOnly;
  const width = Math.min(28, Math.max(0, ...outcome.tests.map((id) => id.length)));
  if (pretty) {
    out.write(`Testing ${loaded.manifest.name} in ${env}\n\n`);
    hub.subscribe((event) => {
      if (event.type === 'run.finished') out.write(formatRun(event.data as RunRecord, out, width));
    });
  }
  const runs = await outcome.done;
  const code = exitCodeFor(runs);
  const name = `${loaded.manifest.name} (${env})`;

  if (options.junit !== undefined) {
    const xml = formatJunit(runs, name);
    if (junitOnly) out.write(xml);
    else await writeFile(resolve(cwd, options.junit), xml);
  }
  if (json) {
    out.write(`${JSON.stringify({ ok: code === ExitCode.Ok, env, runs }, null, 2)}\n`);
    return code;
  }
  if (pretty) {
    out.write(`\n${formatSummary(runs, Date.now() - started, out)}`);
    if (options.junit !== undefined) {
      out.write(
        `${paint(out, 'dim', `JUnit report: ${displayPath(cwd, resolve(cwd, options.junit))}`)}\n`,
      );
    }
    if (options.format === 'github') {
      const locate = (id: string) => loaded.locate?.(['tests', id]);
      out.write(formatGithubRuns(runs, cwd, locate));
    }
  }
  return code;
}
