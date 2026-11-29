import {
  collectPlaceholders,
  hasPlaceholders,
  type Manifest,
  type Reach,
  type SecretSource,
} from '@systemscope/spec';

export type { Reach } from '@systemscope/spec';

/** `host:port` of a URL, lower case, without credentials; undefined when it is not a URL. */
export function hostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.host ? parsed.host.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

function addSource(source: SecretSource, files: Set<string>, envVars: Set<string>): void {
  if (source.kind === 'env') envVars.add(source.name);
  else if (source.kind === 'file') files.add(source.path);
  else addSource(source.secret, files, envVars);
}

/**
 * What trusting this manifest would allow SystemScope to reach. `projectRoot` is the real path
 * of the project folder, the boundary for every file it reads.
 */
export function reachOf(manifest: Manifest, projectRoot: string): Reach {
  const hosts = new Set<string>();
  const hidden = new Set<string>();
  const files = new Set<string>();
  const envVars = new Set<string>();

  const address = (value: string, label: string) => {
    if (hasPlaceholders(value)) hidden.add(`${label}: ${value}`);
    else {
      const host = hostOf(value);
      if (host) hosts.add(host);
    }
  };

  for (const [envId, environment] of Object.entries(manifest.environments ?? {})) {
    for (const [node, url] of Object.entries(environment.urls ?? {})) {
      address(url, `${node} (${envId})`);
    }
    for (const [node, url] of Object.entries(environment.connections ?? {})) {
      address(url, `${node} (${envId})`);
    }
    for (const host of environment.hosts ?? []) hosts.add(host.toLowerCase());
    for (const file of environment.dotenv ?? []) files.add(file);
  }
  for (const node of Object.values(manifest.nodes ?? {})) {
    for (const host of node.hosts ?? []) hosts.add(host.toLowerCase());
  }
  const profiles = [
    ...Object.values(manifest.auth ?? {}),
    ...Object.values(manifest.environments ?? {}).flatMap((e) => Object.values(e.auth ?? {})),
  ];
  for (const profile of profiles) {
    if (profile.type === 'oauth2') address(profile.tokenUrl, 'OAuth token URL');
  }

  for (const { placeholder } of collectPlaceholders(manifest)) {
    if (placeholder.type === 'secret') addSource(placeholder.source, files, envVars);
  }

  return {
    projectRoot,
    hosts: sorted(hosts),
    hiddenAddresses: sorted(hidden),
    files: sorted(files),
    envVars: sorted(envVars),
  };
}

/** True when `wider` already covers everything in `narrower`. */
export function reachCovers(wider: Reach, narrower: Reach): boolean {
  const covers = (big: readonly string[], small: readonly string[]) => {
    const set = new Set(big);
    return small.every((item) => set.has(item));
  };
  return (
    // A manifest that moves its project folder reads different files under the same names.
    wider.projectRoot === narrower.projectRoot &&
    covers(wider.hosts, narrower.hosts) &&
    covers(wider.hiddenAddresses, narrower.hiddenAddresses) &&
    covers(wider.files, narrower.files) &&
    covers(wider.envVars, narrower.envVars)
  );
}
