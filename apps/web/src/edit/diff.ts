/** One line of a diff: kept, removed or added, with its numbers in the old and new text. */
export interface DiffLine {
  kind: 'same' | 'removed' | 'added';
  text: string;
  old?: number;
  new?: number;
}

/** Past this many changed lines, a diff just shows the old text out and the new text in. */
const MAX_MIDDLE = 4000;

/** The shortest way from one list of lines to another (Myers, 1986). */
function shortest(a: readonly string[], b: readonly string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  const offset = n + m + 1;
  const v = new Array<number>(2 * offset + 1).fill(0);
  const trace: number[][] = [];
  search: for (let d = 0; d <= n + m; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const down = k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0));
      let x = down ? (v[offset + k + 1] ?? 0) : (v[offset + k - 1] ?? 0) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) break search;
    }
  }
  const lines: DiffLine[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const at = trace[d] as number[];
    const k = x - y;
    const down = k === -d || (k !== d && (at[offset + k - 1] ?? 0) < (at[offset + k + 1] ?? 0));
    const before = down ? k + 1 : k - 1;
    const px = at[offset + before] ?? 0;
    const py = px - before;
    while (x > px && y > py) {
      lines.push({ kind: 'same', text: a[x - 1] ?? '' });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === px) lines.push({ kind: 'added', text: b[py] ?? '' });
      else lines.push({ kind: 'removed', text: a[px] ?? '' });
    }
    x = px;
    y = py;
  }
  return lines.reverse();
}

/** The lines of two texts, marked kept, removed or added, and numbered. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const middle =
    midA.length + midB.length > MAX_MIDDLE
      ? [
          ...midA.map((text) => ({ kind: 'removed' as const, text })),
          ...midB.map((text) => ({ kind: 'added' as const, text })),
        ]
      : shortest(midA, midB);
  const lines: DiffLine[] = [
    ...a.slice(0, start).map((text) => ({ kind: 'same' as const, text })),
    ...middle,
    ...a.slice(endA).map((text) => ({ kind: 'same' as const, text })),
  ];
  let old = 0;
  let next = 0;
  return lines.map((line) => {
    if (line.kind === 'same') return { ...line, old: ++old, new: ++next };
    if (line.kind === 'removed') return { ...line, old: ++old };
    return { ...line, new: ++next };
  });
}

/** Runs of changed lines with a few kept lines around them; long kept stretches are left out. */
export function hunks(lines: readonly DiffLine[], context = 3): DiffLine[][] {
  const near = lines.map(() => false);
  lines.forEach((line, i) => {
    if (line.kind === 'same') return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) {
      near[j] = true;
    }
  });
  const result: DiffLine[][] = [];
  let current: DiffLine[] = [];
  lines.forEach((line, i) => {
    if (near[i]) current.push(line);
    else if (current.length > 0) {
      result.push(current);
      current = [];
    }
  });
  if (current.length > 0) result.push(current);
  return result;
}
