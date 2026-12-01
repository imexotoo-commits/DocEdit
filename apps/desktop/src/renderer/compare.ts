/**
 * Comparing two versions of a document: a word-level text difference per page, and a summary report. The visual
 * comparison (pixels) is done by the dialog with pdf.js; this module is pure and tested on its own.
 */

export type DiffOp = { kind: 'same' | 'added' | 'removed'; words: string[] };

const words = (text: string) => text.split(/\s+/).filter(Boolean);

/**
 * Words removed from `a` and added in `b`, in order (longest common subsequence). Very long pages are compared line by
 * line first so the work stays bounded.
 */
export function diffWords(a: string, b: string): DiffOp[] {
  const x = words(a), y = words(b);
  if (x.length * y.length > 4_000_000) return diffLines(a, b);
  return lcsDiff(x, y);
}

function lcsDiff(x: string[], y: string[]): DiffOp[] {
  const n = x.length, m = y.length;
  // trim the common start and end: most of a page is usually unchanged
  let s = 0; while (s < n && s < m && x[s] === y[s]) s++;
  let e = 0; while (e < n - s && e < m - s && x[n - 1 - e] === y[m - 1 - e]) e++;
  const xs = x.slice(s, n - e), ys = y.slice(s, m - e);
  const w = ys.length + 1;
  const dp = new Uint32Array((xs.length + 1) * w);
  for (let i = xs.length - 1; i >= 0; i--) for (let j = ys.length - 1; j >= 0; j--) {
    dp[i * w + j] = xs[i] === ys[j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
  }
  const out: DiffOp[] = [];
  const push = (kind: DiffOp['kind'], word: string) => { const last = out[out.length - 1]; if (last?.kind === kind) last.words.push(word); else out.push({ kind, words: [word] }); };
  for (const wd of x.slice(0, s)) push('same', wd);
  let i = 0, j = 0;
  while (i < xs.length && j < ys.length) {
    if (xs[i] === ys[j]) { push('same', xs[i]!); i++; j++; }
    else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) push('removed', xs[i++]!);
    else push('added', ys[j++]!);
  }
  while (i < xs.length) push('removed', xs[i++]!);
  while (j < ys.length) push('added', ys[j++]!);
  for (const wd of x.slice(n - e)) push('same', wd);
  return out;
}

/** Line-level comparison for very long pages, each changed line then compared word by word. */
function diffLines(a: string, b: string): DiffOp[] {
  const ops = lcsDiff(a.split(/\n+/), b.split(/\n+/));
  return ops.map((o): DiffOp => ({ kind: o.kind, words: o.words.flatMap(words) }));
}

export interface PageComparison {
  /** page number in the first and second document (1-based; null when the page exists in one only) */
  left: number | null; right: number | null;
  added: number; removed: number;
  /** share of pixels that differ when both pages are drawn the same size, 0-1 (null when not compared) */
  visual: number | null;
  ops: DiffOp[];
}

/** A plain-text report of the differences, for saving. */
export function compareReport(nameA: string, nameB: string, pages: PageComparison[]): string {
  const changed = pages.filter((p) => p.added || p.removed || (p.visual ?? 0) > 0.002 || p.left === null || p.right === null);
  const lines = [`Comparison of "${nameA}" (first) and "${nameB}" (second)`, `${changed.length} of ${pages.length} page${pages.length === 1 ? '' : 's'} differ.`, ''];
  for (const p of changed) {
    const where = p.left === null ? `Page ${p.right} (only in the second)` : p.right === null ? `Page ${p.left} (only in the first)` : `Page ${p.left}`;
    lines.push(`${where}: ${p.added} word${p.added === 1 ? '' : 's'} added, ${p.removed} removed${p.visual !== null ? `, ${(p.visual * 100).toFixed(1)}% of the page looks different` : ''}`);
    for (const o of p.ops) if (o.kind !== 'same') lines.push(`  ${o.kind === 'added' ? '+' : '-'} ${o.words.join(' ')}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Counts of added and removed words in a diff. */
export const countChanges = (ops: DiffOp[]) => ({
  added: ops.filter((o) => o.kind === 'added').reduce((n, o) => n + o.words.length, 0),
  removed: ops.filter((o) => o.kind === 'removed').reduce((n, o) => n + o.words.length, 0),
});
