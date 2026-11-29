import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { configDir } from '../config/user-config.ts';
import { type Reach, reachCovers } from './reach.ts';

export interface TrustEntry {
  /** Real path of the manifest file. */
  manifest: string;
  /** Everything the user agreed this workspace may reach. */
  reach: Reach;
  /** When the user last trusted it (ISO 8601). */
  trustedAt: string;
}

interface TrustFile {
  version: 1;
  workspaces: TrustEntry[];
}

const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])].sort();

function isReach(value: unknown): value is Reach {
  if (!value || typeof value !== 'object') return false;
  const reach = value as Record<string, unknown>;
  return ['hosts', 'hiddenAddresses', 'files', 'envVars'].every(
    (key) =>
      Array.isArray(reach[key]) && (reach[key] as unknown[]).every((v) => typeof v === 'string'),
  );
}

/*
 * Entries saved before the project folder was part of trust have no projectRoot. They are kept,
 * but cover nothing, so those workspaces ask once more.
 */

/**
 * Which workspaces the user trusts, kept in the user's config folder and never in a project.
 * A workspace stays trusted while its reach stays within what the user agreed to; anything new
 * (a host, a file, a variable) asks again.
 */
export class TrustStore {
  readonly file: string;
  readonly #now: () => Date;

  constructor(file: string = join(configDir(), 'trust.json'), now: () => Date = () => new Date()) {
    this.file = file;
    this.#now = now;
  }

  /** Every trusted workspace. A missing or damaged file means none: failing safe. */
  async list(): Promise<TrustEntry[]> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      return [];
    }
    const workspaces = (parsed as Partial<TrustFile> | null)?.workspaces;
    if (!Array.isArray(workspaces)) return [];
    return workspaces.filter(
      (entry): entry is TrustEntry =>
        typeof entry?.manifest === 'string' &&
        typeof entry?.trustedAt === 'string' &&
        isReach(entry?.reach),
    );
  }

  /** The entry for a manifest, if the user trusted it before. */
  async get(manifestPath: string): Promise<TrustEntry | undefined> {
    const key = await this.#key(manifestPath);
    return (await this.list()).find((entry) => entry.manifest === key);
  }

  /** True when the user trusted this manifest and its reach has not grown since. */
  async isTrusted(manifestPath: string, reach: Reach): Promise<boolean> {
    const entry = await this.get(manifestPath);
    return entry !== undefined && reachCovers(entry.reach, reach);
  }

  /** Records that the user trusts this manifest with this reach, added to anything agreed before. */
  async trust(manifestPath: string, reach: Reach): Promise<TrustEntry> {
    const key = await this.#key(manifestPath);
    const entries = await this.list();
    // File names mean files inside the project folder: once the folder moves, what was agreed
    // before does not carry over to it.
    const found = entries.find((entry) => entry.manifest === key)?.reach;
    const previous = found?.projectRoot === reach.projectRoot ? found : undefined;
    const entry: TrustEntry = {
      manifest: key,
      reach: previous
        ? {
            projectRoot: reach.projectRoot,
            hosts: union(previous.hosts, reach.hosts),
            hiddenAddresses: union(previous.hiddenAddresses, reach.hiddenAddresses),
            files: union(previous.files, reach.files),
            envVars: union(previous.envVars, reach.envVars),
          }
        : reach,
      trustedAt: this.#now().toISOString(),
    };
    await this.#write([...entries.filter((e) => e.manifest !== key), entry]);
    return entry;
  }

  /** Forgets a workspace. Returns false when it was not trusted. */
  async revoke(manifestPath: string): Promise<boolean> {
    const key = await this.#key(manifestPath);
    const entries = await this.list();
    const kept = entries.filter((entry) => entry.manifest !== key);
    if (kept.length === entries.length) return false;
    await this.#write(kept);
    return true;
  }

  /** Manifests are keyed by real path, so two routes to the same file share one entry. */
  async #key(manifestPath: string): Promise<string> {
    try {
      return await realpath(manifestPath);
    } catch {
      return manifestPath;
    }
  }

  /** Writes the whole file atomically, readable by its owner only (it lists project paths). */
  async #write(workspaces: TrustEntry[]): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const content: TrustFile = {
      version: 1,
      workspaces: [...workspaces].sort((a, b) => a.manifest.localeCompare(b.manifest)),
    };
    const temp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
      await rename(temp, this.file);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }
}
