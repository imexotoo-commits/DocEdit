import { describe, expect, it } from 'vitest';
import { PDFDocument, degrees } from '@cantoo/pdf-lib';
import { applyEdits, extractText, findText } from '../src/index.js';
import { NodeRasterizer } from '../src/node/index.js';

async function blank(rotate = 0): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]).setRotation(degrees(rotate));
  return d.save();
}
const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

describe('searchable text layer from OCR', () => {
  it('can be found where the words are, and is not drawn', async () => {
    const words = [
      { text: 'Invoice', rect: { x: 40, y: 200, width: 90, height: 20 }, angle: 0 as const },
      { text: '4821', rect: { x: 140, y: 200, width: 50, height: 20 }, angle: 0 as const },
      { text: 'Café', rect: { x: 40, y: 150, width: 60, height: 20 }, angle: 0 as const },
    ];
    const out = await applyEdits(await blank(), [{ type: 'text-layer', page: 0, words }]);
    const text = (await extractText(out))[0]!;
    expect(text).toContain('Invoice');
    expect(text).toContain('Café');
    const hit = (await findText(out, '4821'))[0]!;
    expect(hit.page).toBe(0);
    const box = hit.rects[0]!;
    expect(overlap(box, words[1]!.rect) / (words[1]!.rect.width * words[1]!.rect.height)).toBeGreaterThan(0.5);
    // invisible: the rendered page is still blank
    const ras = new NodeRasterizer();
    try {
      const r = await ras.renderPage(out, 0, 1);
      let dark = 0;
      for (let i = 0; i < r.data.length; i += 4) if (r.data[i]! < 200) dark++;
      expect(dark).toBe(0);
    } finally { await ras.close(); }
  });

  it('runs along the page on a rotated scan', async () => {
    // a page shown turned 90°: its words run up the page in user space
    const words = [{ text: 'Sideways', rect: { x: 300, y: 60, width: 22, height: 120 }, angle: 90 as const }];
    const out = await applyEdits(await blank(90), [{ type: 'text-layer', page: 0, words }]);
    const hit = (await findText(out, 'Sideways'))[0]!;
    expect(hit).toBeDefined();
    expect(overlap(hit.rects[0]!, words[0]!.rect) / (22 * 120)).toBeGreaterThan(0.5);
  });

  it('ignores empty and malformed words', async () => {
    const out = await applyEdits(await blank(), [{ type: 'text-layer', page: 0, words: [
      { text: '  ', rect: { x: 1, y: 1, width: 10, height: 10 }, angle: 0 },
      { text: 'bad', rect: { x: Number.NaN, y: 1, width: 10, height: 10 }, angle: 0 },
      { text: 'ok', rect: { x: 10, y: 10, width: 20, height: 10 }, angle: 0 },
    ] }]);
    expect((await extractText(out))[0]!.trim()).toBe('ok');
  });
});
