import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ScanTimeoutError, scanInWorker } from '../src/scan/run.ts';
import { scanProject } from '../src/scan/scan.ts';

const express = fileURLToPath(new URL('./fixtures/scan/express', import.meta.url));

describe('a scan in a worker thread', () => {
  it('finds what a scan in this thread finds', async () => {
    const here = await scanProject(express);
    expect(await scanInWorker(express)).toEqual(here);
    expect(here.routes.length).toBeGreaterThan(0);
  });

  it('is stopped when it takes too long, and says so', async () => {
    const started = Date.now();
    await expect(scanInWorker(express, { timeoutMs: 1 })).rejects.toBeInstanceOf(ScanTimeoutError);
    expect(Date.now() - started).toBeLessThan(5000);
  });
});
