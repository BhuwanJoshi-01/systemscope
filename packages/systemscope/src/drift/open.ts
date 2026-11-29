import { dirname, resolve } from 'node:path';
import type { DriftItem, Graph, Manifest, ScanResult } from '@systemscope/spec';
import type { LoadedManifest } from '../manifest/load.ts';
import { DEFAULT_BASELINE, isIgnored, readBaseline } from './baseline.ts';
import { computeDrift, type DriftReport } from './drift.ts';

/** Drift as `check` sees it: what is ignored, what the baseline already knows, and what is open. */
export interface OpenDrift {
  report: DriftReport;
  /** Items no `drift.ignore` pattern covers. */
  kept: DriftItem[];
  /** Kept items the baseline does not know: what needs attention. */
  open: DriftItem[];
  ignored: number;
  baselined: number;
  baselinePath: string;
}

/** Compares a loaded manifest with a scan, then applies its ignore patterns and its baseline. */
export async function openDrift(
  loaded: LoadedManifest & { manifest: Manifest; graph: Graph },
  scan: ScanResult,
): Promise<OpenDrift> {
  const report = await computeDrift({ loaded, scan });
  const baselinePath = resolve(
    dirname(loaded.path),
    loaded.manifest.drift?.baseline ?? DEFAULT_BASELINE,
  );
  const patterns = loaded.manifest.drift?.ignore ?? [];
  const kept = report.items.filter((item) => !isIgnored(item, patterns));
  const baseline = await readBaseline(baselinePath);
  const open = kept.filter((item) => !baseline.has(item.fingerprint));
  return {
    report,
    kept,
    open,
    ignored: report.items.length - kept.length,
    baselined: kept.length - open.length,
    baselinePath,
  };
}
