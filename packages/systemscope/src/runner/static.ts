import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from 'hono';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * Where the built web UI lives: SYSTEMSCOPE_UI_DIR, next to the bundled CLI
 * (dist/web) in the published package, or apps/web/dist in this repository.
 */
export function resolveUiDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidates = [
    env.SYSTEMSCOPE_UI_DIR,
    fileURLToPath(new URL('./web/', import.meta.url)),
    fileURLToPath(new URL('../../../../apps/web/dist/', import.meta.url)),
  ].filter((dir): dir is string => Boolean(dir));
  return candidates.find((dir) => existsSync(join(dir, 'index.html')));
}

const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>SystemScope</title>
<body style="font-family:system-ui;background:#0d0f14;color:#e8eaf0;padding:3rem">
<h1>The SystemScope web UI is not built</h1>
<p>From the repository, run <code>pnpm --filter @systemscope/web build</code>, then reload this page.</p>
</body>`;

/** Resolves a URL path inside root, or returns undefined when it would escape it. */
export function safeJoin(root: string, urlPath: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (decoded.includes('\0')) return undefined;
  // Refuse ".." outright rather than relying on normalisation to clamp it.
  if (decoded.split(/[\\/]/).includes('..')) return undefined;
  const base = resolve(root);
  const full = resolve(base, `.${normalize(`/${decoded}`)}`);
  return full === base || full.startsWith(base + sep) ? full : undefined;
}

/**
 * The UI is built with addresses relative to its own folder, so a static export works wherever
 * it is hosted. The runner serves the same page at every page address, such as `/a/b`, where
 * `./assets/` would point at `/a/assets/`: so the pages it serves get absolute addresses.
 */
export function withAbsoluteAddresses(html: string): string {
  return html.replace(/(\s(?:src|href)=")\.\//g, '$1/');
}

/** Serves the UI: real files, else index.html for client-side routes. */
export function staticHandler(root: string | undefined) {
  return async (c: Context) => {
    if (!root) return c.html(NOT_BUILT, 503);
    const url = new URL(c.req.url);
    const target = safeJoin(root, url.pathname);
    if (!target) return c.text('Not found', 404);

    let file = target;
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    } catch {
      // No such file: client-side routes get index.html; missing assets get 404.
      if (extname(url.pathname)) return c.text('Not found', 404);
      file = join(root, 'index.html');
    }
    let body: Buffer;
    try {
      body = await readFile(file);
    } catch {
      return c.text('Not found', 404);
    }
    const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
    const immutable = url.pathname.startsWith('/assets/');
    if (type.startsWith('text/html')) {
      body = Buffer.from(withAbsoluteAddresses(body.toString('utf8')));
    }
    return c.body(new Uint8Array(body), 200, {
      'Content-Type': type,
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  };
}
