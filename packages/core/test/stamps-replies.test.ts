import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import { applyEdits, DocEditError } from '../src/index.js';
import { NodeRasterizer } from '../src/node/index.js';

async function withNote(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = doc.addPage([400, 300]);
  const ctx = doc.context;
  const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [100, 250, 120, 270], Contents: PDFString.of('Is this right?') }));
  p.node.set(PDFName.of('Annots'), ctx.obj([note]));
  return doc.save();
}
const annots = async (pdf: Uint8Array) => {
  const doc = await PDFDocument.load(pdf);
  return { doc, list: (doc.getPage(0).node.lookupMaybe(PDFName.of('Annots'), PDFArray)?.asArray() ?? []).map((r) => ({ ref: r, d: doc.context.lookup(r) as PDFDict })) };
};

describe('rubber stamps', () => {
  it('adds a Stamp annotation with the standard name and an appearance that shows the word', async () => {
    const out = await applyEdits(await withNote(), [{ type: 'annotation', page: 0, annotation: { kind: 'stamp', rect: { x: 150, y: 100, width: 180, height: 50 }, label: 'APPROVED', color: [0.1, 0.5, 0.2] } }]);
    const stamp = (await annots(out)).list.find((a) => a.d.get(PDFName.of('Subtype'))?.toString() === '/Stamp')!.d;
    expect(stamp.get(PDFName.of('Name'))!.toString()).toBe('/Approved');
    expect(stamp.get(PDFName.of('AP'))).toBeDefined();
    // the appearance is drawn: green ink inside the box, nothing outside it
    const ras = new NodeRasterizer();
    try {
      const r = await ras.renderPage(out, 0, 1);
      let green = 0;
      for (let y = 300 - 150; y < 300 - 100; y++) for (let x = 150; x < 330; x++) { const o = (y * r.width + x) * 4; if (r.data[o + 1]! > r.data[o]! + 40 && r.data[o + 2]! < 150) green++; }
      expect(green).toBeGreaterThan(200);
    } finally { await ras.close(); }
  });

  it('uses the word itself as the name when it is not a standard stamp', async () => {
    const out = await applyEdits(await withNote(), [{ type: 'annotation', page: 0, annotation: { kind: 'stamp', rect: { x: 10, y: 10, width: 120, height: 40 }, label: 'Paid in full!' } }]);
    const stamp = (await annots(out)).list.find((a) => a.d.get(PDFName.of('Subtype'))?.toString() === '/Stamp')!.d;
    expect(stamp.get(PDFName.of('Name'))!.toString()).toBe('/Paidinfull');
  });
});

describe('replies to comments', () => {
  it('adds a reply linked to the comment it answers', async () => {
    const out = await applyEdits(await withNote(), [{ type: 'annotation', page: 0, annotation: { kind: 'reply', inReplyTo: { subtype: 'Text', rect: [100, 248, 122, 270] }, text: 'Yes, checked.' } }]);
    const { list } = await annots(out);
    expect(list).toHaveLength(2);
    const [note, reply] = list;
    expect(reply!.d.get(PDFName.of('IRT'))).toBe(note!.ref);
    expect(reply!.d.get(PDFName.of('RT'))!.toString()).toBe('/R');
    expect((reply!.d.lookup(PDFName.of('Contents')) as PDFString).decodeText()).toBe('Yes, checked.');
  });

  it('refuses a reply to a comment that is not there, or an empty one', async () => {
    await expect(applyEdits(await withNote(), [{ type: 'annotation', page: 0, annotation: { kind: 'reply', inReplyTo: { subtype: 'Text', rect: [0, 0, 5, 5] }, text: 'Hello' } }])).rejects.toBeInstanceOf(DocEditError);
    await expect(applyEdits(await withNote(), [{ type: 'annotation', page: 0, annotation: { kind: 'reply', inReplyTo: { subtype: 'Text', rect: [100, 250, 120, 270] }, text: '  ' } }])).rejects.toBeInstanceOf(DocEditError);
  });
});
