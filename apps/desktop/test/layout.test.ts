import { describe, expect, it } from 'vitest';
import { layoutRows } from '../src/renderer/Viewer.js';

describe('page layouts', () => {
  it('continuous and single-page views have one page per row', () => {
    expect(layoutRows(3, 'continuous')).toEqual([[0], [1], [2]]);
    expect(layoutRows(3, 'single')).toEqual([[0], [1], [2]]);
  });

  it('two-page view pairs pages from the first; an odd last page stands alone', () => {
    expect(layoutRows(5, 'two')).toEqual([[0, 1], [2, 3], [4]]);
    expect(layoutRows(4, 'two')).toEqual([[0, 1], [2, 3]]);
  });

  it('with the cover alone, page 1 stands by itself and the rest pair up as in a book', () => {
    expect(layoutRows(5, 'two-cover')).toEqual([[0], [1, 2], [3, 4]]);
    expect(layoutRows(1, 'two-cover')).toEqual([[0]]);
    expect(layoutRows(0, 'two-cover')).toEqual([]);
  });
});
