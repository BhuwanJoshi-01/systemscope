import { z } from 'zod';
import { AuthProfile } from './auth.ts';
import { VariableName } from './expect.ts';
import { Duration, Id, Scalar } from './primitives.ts';

export const ENV_KINDS = [
  'local',
  'development',
  'test',
  'staging',
  'production',
  'other',
] as const;

export const EnvironmentKind = z.enum(ENV_KINDS).meta({
  id: 'EnvironmentKind',
  description:
    'What this environment is. "production" is locked and read-only unless you say otherwise.',
});

export const ConfirmMode = z.enum(['none', 'mutating', 'all']).meta({
  id: 'ConfirmMode',
  description:
    'Which calls ask for confirmation first: none, only calls that change data (mutating), or every call (all).',
});

export const Environment = z
  .strictObject({
    kind: EnvironmentKind.optional(),
    label: z.string().optional(),
    description: z.string().optional(),
    default: z
      .boolean()
      .optional()
      .meta({ description: 'Select this environment when the UI opens.' }),
    urls: z
      .record(Id, z.string().min(1))
      .optional()
      .meta({
        description: 'Base URL of each HTTP node in this environment, by node id.',
        examples: [{ web: 'http://127.0.0.1:5173', api: 'http://127.0.0.1:8000' }],
      }),
    connections: z
      .record(Id, z.string().min(1))
      .optional()
      .meta({
        description:
          'Connection URL of each datastore, by node id. Use placeholders for passwords: ${env:DATABASE_URL}.',
        examples: [{ db: '${env:DATABASE_URL}', cache: 'redis://127.0.0.1:6379' }],
      }),
    dotenv: z
      .array(z.string().min(1))
      .optional()
      .meta({ description: '.env files to read ${env:…} values from, relative to the manifest.' }),
    vars: z
      .record(VariableName, Scalar)
      .optional()
      .meta({ description: 'Plain values usable as ${vars.name}. Never put secrets here.' }),
    auth: z
      .record(Id, AuthProfile)
      .optional()
      .meta({ description: 'Auth profiles that replace the top-level ones in this environment.' }),
    hosts: z.array(z.string().min(1)).optional().meta({
      description: 'Extra host names calls may go to, beyond those in urls and connections.',
    }),
    readOnly: z.boolean().optional().meta({
      description:
        'Only allow calls that cannot change data (GET, HEAD, OPTIONS and endpoints marked safe).',
    }),
    locked: z.boolean().optional().meta({
      description: 'Block every call until someone unlocks the environment by typing its name.',
    }),
    confirm: ConfirmMode.optional(),
    limits: z
      .strictObject({
        rps: z.number().positive().optional(),
        concurrency: z.number().int().positive().optional(),
        duration: Duration.optional(),
      })
      .optional()
      .meta({ description: 'Caps for load tests in this environment.' }),
    allowLoad: z.boolean().optional().meta({
      description:
        'Allow load tests here. By default only environments on this machine or a private network allow them.',
    }),
    propagateTrace: z.boolean().optional().meta({
      description:
        'Send a W3C traceparent header so live mode can link real spans to each test step.',
    }),
    tls: z
      .strictObject({
        insecure: z.boolean().optional().meta({ description: 'Accept self-signed certificates.' }),
        ca: z.string().optional().meta({ description: 'Path to an extra CA certificate.' }),
      })
      .optional(),
  })
  .meta({
    id: 'Environment',
    description: 'Where the system runs: its URLs, connections, secrets and safety rules.',
  });

export type EnvironmentKind = z.infer<typeof EnvironmentKind>;
export type ConfirmMode = z.infer<typeof ConfirmMode>;
export type Environment = z.infer<typeof Environment>;

/** The safety rules that apply to an environment once defaults are filled in. */
export interface EnvironmentPolicy {
  readOnly: boolean;
  locked: boolean;
  confirm: ConfirmMode;
  /** 'auto' means: allowed only when every host is loopback or private (decided by the runner). */
  allowLoad: boolean | 'auto';
  /** Calls carry a W3C traceparent header, so live mode can link real spans to each step. */
  propagateTrace: boolean;
}

/**
 * Fills in safe defaults: production is locked and read-only, anything that is
 * not local asks before changing data, and load tests depend on the hosts.
 */
export function environmentPolicy(env: Environment): EnvironmentPolicy {
  const production = env.kind === 'production';
  const local = env.kind === 'local';
  return {
    readOnly: env.readOnly ?? production,
    locked: env.locked ?? production,
    confirm: env.confirm ?? (local ? 'none' : 'mutating'),
    allowLoad: env.allowLoad ?? (production ? false : 'auto'),
    // An extra header is harmless on this machine; elsewhere it is asked for.
    propagateTrace: env.propagateTrace ?? local,
  };
}
