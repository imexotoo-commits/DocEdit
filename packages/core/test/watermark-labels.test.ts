import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFArray, degrees } from '@cantoo/pdf-lib';
import { applyEdits, pageLabelFor, PageRangeError } from '../src/index.js';
import { NodeRasterizer } from '../src/node/index.js';

/** A 40×20 PNG, solid dark red. */
async function png(): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  void d;
  // smallest valid PNG built by hand: 40×20 RGB, every pixel (150, 20, 20)
  const { deflateSync } = await import('node:zlib');
  const w = 40, h = 20, raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) raw.set([150, 20, 20], y * (w * 3 + 1) + 1 + x * 3); }
  const crc = (buf: Buffer) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

async function pages(n: number, rotate = 0): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (let i = 0; i < n; i++) d.addPage([200, 300]).setRotation(degrees(rotate));
  return d.save();
}

/** The colour at the centre of the rendered page, and at a corner. */
async function centreAndCorner(pdf: Uint8Array) {
  const ras = new NodeRasterizer();
  try {
    const r = await ras.renderPage(pdf, 0, 1);
    const at = (x: number, y: number) => { const o = (y * r.width + x) * 4; return [r.data[o]!, r.data[o + 1]!, r.data[o + 2]!]; };
    return { centre: at(Math.floor(r.width / 2), Math.floor(r.height / 2)), corner: at(2, 2) };
  } finally { await ras.close(); }
}

describe('image watermark', () => {
  it('puts the image in the middle of the page, faint, and leaves the edges alone', async () => {
    const out = await applyEdits(await pages(1), [{ type: 'image-watermark', pages: [0], image: { bytes: await png(), format: 'png' }, opacity: 0.5 }]);
    const { centre, corner } = await centreAndCorner(out);
    expect(corner).toEqual([255, 255, 255]);
    // half-transparent red over white: clearly reddish, not solid
    expect(centre[0]).toBeGreaterThan(190); expect(centre[1]).toBeLessThan(160); expect(centre[1]).toBeGreaterThan(100);
  });

  it('stays centred on a rotated page', async () => {
    const out = await applyEdits(await pages(1, 90), [{ type: 'image-watermark', pages: [0], image: { bytes: await png(), format: 'png' }, opacity: 1 }]);
    const { centre, corner } = await centreAndCorner(out);
    expect(centre).toEqual([150, 20, 20]);
    expect(corner).toEqual([255, 255, 255]);
  });
});

describe('page labels', () => {
  it('writes ranges, adding a first range for page 1 when missing', async () => {
    const out = await applyEdits(await pages(6), [{ type: 'page-labels', ranges: [{ start: 2, style: 'D' }, { start: 0, style: 'r' }, { start: 5, style: 'A', prefix: 'App-' }] }]);
    const doc = await PDFDocument.load(out);
    const nums = doc.catalog.lookup(PDFName.of('PageLabels'), PDFDict).lookup(PDFName.of('Nums'), PDFArray);
    expect(nums.size()).toBe(6); // three ranges: start, dictionary
    expect(nums.lookup(0)!.toString()).toBe('0');
    expect((nums.lookup(1) as PDFDict).get(PDFName.of('S'))!.toString()).toBe('/r');
    expect((nums.lookup(5) as PDFDict).get(PDFName.of('P'))).toBeDefined();
  });

  it('removes labels with an empty list, and refuses ranges outside the document', async () => {
    const labelled = await applyEdits(await pages(3), [{ type: 'page-labels', ranges: [{ start: 0, style: 'R' }] }]);
    const cleared = await PDFDocument.load(await applyEdits(labelled, [{ type: 'page-labels', ranges: [] }]));
    expect(cleared.catalog.get(PDFName.of('PageLabels'))).toBeUndefined();
    await expect(applyEdits(await pages(3), [{ type: 'page-labels', ranges: [{ start: 3, style: 'D' }] }])).rejects.toBeInstanceOf(PageRangeError);
  });

  it('shows labels as a viewer does', () => {
    const ranges = [{ start: 0, style: 'r' as const }, { start: 3, style: 'D' as const }, { start: 8, style: 'A' as const, prefix: 'App-' }, { start: 10, style: null, prefix: 'Cover' }];
    expect([0, 1, 2, 3, 4, 8, 9, 10].map((i) => pageLabelFor(i, ranges))).toEqual(['i', 'ii', 'iii', '1', '2', 'App-A', 'App-B', 'Cover']);
    expect(pageLabelFor(0, [{ start: 0, style: 'D', first: 7 }])).toBe('7');
  });
});
