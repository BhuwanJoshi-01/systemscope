import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { SCAN_VERSION, type ScanLanguage, type ScanResult } from '@systemscope/spec';
import { ComposeDetector } from './compose.ts';
import { type ListedFile, listFiles, placeOf } from './files.ts';
import { KubernetesDetector } from './kubernetes.ts';
import {
  countLines,
  isBinaryPath,
  type Language,
  languageOf,
  looksBinary,
  saysGenerated,
} from './languages.ts';
import { DotnetRoutesDetector } from './routes-dotnet.ts';
import { GoRoutesDetector } from './routes-go.ts';
import { JsRoutesDetector } from './routes-js.ts';
import { JvmRoutesDetector } from './routes-jvm.ts';
import { KtorRoutesDetector } from './routes-ktor.ts';
import { LaravelRoutesDetector } from './routes-laravel.ts';
import { NextRoutesDetector } from './routes-next.ts';
import { NuxtRoutesDetector } from './routes-nuxt.ts';
import { PhoenixRoutesDetector } from './routes-phoenix.ts';
import { PythonRoutesDetector } from './routes-python.ts';
import { RailsRoutesDetector } from './routes-rails.ts';
import { RustRoutesDetector } from './routes-rust.ts';
import { SvelteKitRoutesDetector } from './routes-sveltekit.ts';
import { TechDetector } from './tech.ts';

/** Files larger than this are counted but not read. */
export const MAX_SCAN_FILE_BYTES = 1024 * 1024;
/** Files read at once. */
const READ_AHEAD = 8;

/** A file the scan read, as detectors see it. */
export interface ScannedFile {
  path: string;
  text: string;
  language?: Language;
}

/**
 * Something that looks at the project's files one by one and keeps only what it finds, so a
 * large repository never has to fit in memory.
 */
export interface Detector {
  /** Whether it wants to see a file, decided from its path alone. */
  wants(path: string, language: Language | undefined): boolean;
  file(file: ScannedFile): void;
}

export interface ScanOptions {
  detectors?: readonly Detector[];
  maxFileBytes?: number;
}

/** Reads the start of a file and, when it is small enough, all of it. */
async function read(
  root: string,
  file: ListedFile,
  limit: number,
): Promise<Uint8Array | 'too large'> {
  if (file.size > limit) return 'too large';
  const handle = await open(join(root, file.path), 'r');
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/**
 * Looks through a project: which files it has, which languages it is written in, and whatever
 * the detectors are looking for. Dependency folders, build output, binaries and symbolic links
 * are left unread. The result is the same for the same files, byte for byte.
 */
export async function scanProject(root: string, options: ScanOptions = {}): Promise<ScanResult> {
  const limit = options.maxFileBytes ?? MAX_SCAN_FILE_BYTES;
  const tech = new TechDetector();
  // Compose files name the images they run: their tech goes in with the rest.
  const compose = new ComposeDetector(tech);
  // So do Kubernetes manifests, for the workloads they run.
  const kubernetes = new KubernetesDetector(tech);
  const jsRoutes = new JsRoutesDetector();
  const pythonRoutes = new PythonRoutesDetector();
  const goRoutes = new GoRoutesDetector();
  const jvmRoutes = new JvmRoutesDetector();
  const dotnetRoutes = new DotnetRoutesDetector();
  const rustRoutes = new RustRoutesDetector();
  const fileRouters = [
    new NextRoutesDetector(),
    new SvelteKitRoutesDetector(),
    new NuxtRoutesDetector(),
    new RailsRoutesDetector(),
    new LaravelRoutesDetector(),
    new PhoenixRoutesDetector(),
    new KtorRoutesDetector(),
  ];
  const detectors = [
    tech,
    compose,
    kubernetes,
    jsRoutes,
    pythonRoutes,
    goRoutes,
    jvmRoutes,
    dotnetRoutes,
    rustRoutes,
    ...fileRouters,
    ...(options.detectors ?? []),
  ];
  const { files, source } = await listFiles(root);
  const skipped = { tooLarge: 0, binary: 0, vendored: 0, generated: 0, symlink: 0 };
  const counts = new Map<string, { language: Language; files: number; lines: number }>();
  let readCount = 0;

  const candidates: ListedFile[] = [];
  for (const file of files) {
    if (file.symlink) skipped.symlink += 1;
    else if (placeOf(file.path) === 'vendored') skipped.vendored += 1;
    else if (placeOf(file.path) === 'generated') skipped.generated += 1;
    else if (isBinaryPath(file.path)) skipped.binary += 1;
    else candidates.push(file);
  }

  // Files are read a few at a time but handled in path order, so detectors always see the same
  // sequence and a scan never depends on which read finished first.
  for (let i = 0; i < candidates.length; i += READ_AHEAD) {
    const batch = candidates.slice(i, i + READ_AHEAD).map((file) => {
      const language = languageOf(file.path);
      const interested = detectors.filter((d) => d.wants(file.path, language));
      const wanted = language !== undefined || interested.length > 0;
      return {
        file,
        language,
        interested,
        bytes: wanted ? read(root, file, limit).catch(() => undefined) : undefined,
      };
    });
    for (const { file, language, interested, bytes: pending } of batch) {
      const bytes = await pending;
      if (bytes === undefined) continue;
      if (bytes === 'too large') {
        skipped.tooLarge += 1;
        continue;
      }
      if (looksBinary(bytes)) {
        skipped.binary += 1;
        continue;
      }
      const text = new TextDecoder('utf-8').decode(bytes);
      if (saysGenerated(text.slice(0, 2048))) {
        skipped.generated += 1;
        continue;
      }
      readCount += 1;
      if (language) {
        const entry = counts.get(language.id) ?? { language, files: 0, lines: 0 };
        entry.files += 1;
        entry.lines += countLines(text);
        counts.set(language.id, entry);
      }
      for (const detector of interested) {
        detector.file({ path: file.path, text, ...(language ? { language } : {}) });
      }
    }
  }

  const total = [...counts.values()].reduce((sum, entry) => sum + entry.lines, 0);
  const languages: ScanLanguage[] = [...counts.values()]
    .map(({ language, files: count, lines }) => ({
      id: language.id,
      name: language.name,
      files: count,
      lines,
      share: total ? Math.round((lines / total) * 10_000) / 10_000 : 0,
    }))
    .sort((a, b) => b.lines - a.lines || a.id.localeCompare(b.id));

  return {
    scanVersion: SCAN_VERSION,
    source,
    files: { listed: files.length, read: readCount, skipped },
    languages,
    tech: tech.tech(),
    runtimes: tech.runtimes(),
    modules: tech.modules(),
    routes: [
      ...jsRoutes.routes(),
      ...pythonRoutes.routes(),
      ...goRoutes.routes(),
      ...jvmRoutes.routes(),
      ...dotnetRoutes.routes(),
      ...rustRoutes.routes(),
      ...fileRouters.flatMap((detector) => detector.routes()),
    ].sort(
      (a, b) =>
        a.canonical.localeCompare(b.canonical) ||
        a.method.localeCompare(b.method) ||
        a.evidence.localeCompare(b.evidence, undefined, { numeric: true }),
    ),
    calls: jsRoutes.calls(),
    services: compose.services(),
    workloads: kubernetes.workloads(),
  };
}
