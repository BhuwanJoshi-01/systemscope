import type { Environment } from '@systemscope/spec';

export interface EnvironmentHeading {
  /** The name people read: the label, or the id when there is none. */
  title: string;
  /** The id to type on the command line, only when it differs from the title. */
  id?: string;
  /** The kind, only when it adds something the title and id do not already say. */
  kind?: string;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Names an environment without saying the same word twice, as in "staging staging". */
export function environmentHeading(id: string, env: Environment): EnvironmentHeading {
  const title = env.label ?? id;
  const heading: EnvironmentHeading = { title };
  if (!same(id, title)) heading.id = id;
  if (env.kind && !same(env.kind, title) && !same(env.kind, id)) heading.kind = env.kind;
  return heading;
}
