import { describe, expect, it } from 'vitest';
import { compareReport, countChanges, diffWords } from '../src/renderer/compare.js';

describe('comparing versions', () => {
  it('finds the words added and removed, in order', () => {
    const ops = diffWords('The fee is 100 dollars per month', 'The fee is 120 dollars per month, payable in advance');
    expect(ops).toEqual([
      { kind: 'same', words: ['The', 'fee', 'is'] },
      { kind: 'removed', words: ['100'] },
      { kind: 'added', words: ['120'] },
      { kind: 'same', words: ['dollars', 'per'] },
      { kind: 'removed', words: ['month'] },
      { kind: 'added', words: ['month,', 'payable', 'in', 'advance'] },
    ]);
    expect(countChanges(ops)).toEqual({ added: 5, removed: 2 });
  });

  it('reports no changes for the same text, whatever the spacing', () => {
    const ops = diffWords('one  two\nthree', 'one two three');
    expect(countChanges(ops)).toEqual({ added: 0, removed: 0 });
  });

  it('stays fast on long pages', () => {
    const a = Array.from({ length: 6000 }, (_, i) => `w${i % 997}`).join(' ');
    const b = a.replace('w5 ', 'CHANGED ');
    const t = Date.now();
    const c = countChanges(diffWords(a, b));
    expect(Date.now() - t).toBeLessThan(3000);
    expect(c.added).toBeGreaterThan(0);
  });

  it('writes a report of the pages that differ', () => {
    const report = compareReport('v1.pdf', 'v2.pdf', [
      { left: 1, right: 1, added: 0, removed: 0, visual: 0, ops: [] },
      { left: 2, right: 2, added: 1, removed: 1, visual: 0.034, ops: diffWords('total 100', 'total 120') },
      { left: null, right: 3, added: 2, removed: 0, visual: null, ops: [{ kind: 'added', words: ['New', 'page'] }] },
    ]);
    expect(report).toContain('2 of 3 pages differ.');
    expect(report).toContain('Page 2: 1 word added, 1 removed, 3.4% of the page looks different');
    expect(report).toContain('  - 100');
    expect(report).toContain('  + 120');
    expect(report).toContain('Page 3 (only in the second)');
  });
});
