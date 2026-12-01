import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from '@cantoo/pdf-lib';
import { applyEdits, arrangePages, DocEditError } from '../src/index.js';

/** Page 1: a sticky note with a pop-up, a web link and a page link; page 2: a highlight. */
async function annotated(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([300, 300]), p2 = doc.addPage([300, 300]);
  const ctx = doc.context;
  const popup = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Popup', Rect: [120, 200, 280, 280] }));
  const note = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Text', Rect: [100, 250, 120, 270], Contents: PDFString.of('Old note'), Popup: popup }));
  const web = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [20, 20, 120, 40], A: { S: 'URI', URI: PDFString.of('https://old.example') } }));
  const toPage = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [20, 60, 120, 80], Dest: [p1.ref, 'Fit'] }));
  p1.node.set(PDFName.of('Annots'), ctx.obj([note, popup, web, toPage]));
  const hl = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [10, 10, 200, 30], QuadPoints: [10, 30, 200, 30, 10, 10, 200, 10], Contents: PDFString.of('Why?') }));
  p2.node.set(PDFName.of('Annots'), ctx.obj([hl]));
  return doc.save();
}
const annots = async (pdf: Uint8Array, page: number) => {
  const doc = await PDFDocument.load(pdf);
  const arr = doc.getPage(page).node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  return (arr?.asArray() ?? []).map((r) => doc.context.lookup(r) as PDFDict);
};
const subtype = (d: PDFDict) => d.get(PDFName.of('Subtype'))!.toString().slice(1);
const text = (d: PDFDict, k: string) => { const v = d.lookup(PDFName.of(k)); return v && 'decodeText' in v ? (v as PDFString).decodeText() : undefined; };

describe('annotations already in a file', () => {
  it('removes a note together with its pop-up, leaving the links', async () => {
    const out = await applyEdits(await annotated(), [{ type: 'remove-annotation', page: 0, match: { subtype: 'Text', rect: [100, 250, 120, 270] } }]);
    expect((await annots(out, 0)).map(subtype)).toEqual(['Link', 'Link']);
  });

  it('finds a sticky note by the icon box viewers report (a fixed-size icon at its top-left corner)', async () => {
    const out = await applyEdits(await annotated(), [{ type: 'remove-annotation', page: 0, match: { subtype: 'Text', rect: [100, 248, 122, 270] } }]);
    expect((await annots(out, 0)).map(subtype)).toEqual(['Link', 'Link']);
  });

  it('changes a note and a highlight comment', async () => {
    const out = await applyEdits(await annotated(), [
      { type: 'update-annotation', page: 0, match: { subtype: 'Text', rect: [100, 250, 120, 270] }, contents: 'New note' },
      { type: 'update-annotation', page: 1, match: { subtype: 'Highlight', rect: [10, 10, 200, 30] }, contents: 'Because.', color: [1, 0.8, 0] },
    ]);
    expect(text((await annots(out, 0))[0]!, 'Contents')).toBe('New note');
    const hl = (await annots(out, 1))[0]!;
    expect(text(hl, 'Contents')).toBe('Because.');
    expect(hl.lookup(PDFName.of('C'))!.toString()).toBe('[ 1 0.8 0 ]');
  });

  it('points a link somewhere else: a web address, or a page', async () => {
    const out = await applyEdits(await annotated(), [
      { type: 'update-annotation', page: 0, match: { subtype: 'Link', rect: [20, 20, 120, 40] }, target: { url: 'https://new.example/page' } },
      { type: 'update-annotation', page: 0, match: { subtype: 'Link', rect: [20, 60, 120, 80] }, target: { page: 1 } },
    ]);
    const doc = await PDFDocument.load(out);
    const [, , web, toPage] = await annots(out, 0);
    expect(((web!.lookup(PDFName.of('A')) as PDFDict).lookup(PDFName.of('URI')) as PDFString).decodeText()).toBe('https://new.example/page');
    expect((toPage!.lookup(PDFName.of('Dest')) as PDFArray).get(0)).toBe(doc.getPage(1).ref);
  });

  it('still finds the annotation after the pages were rearranged', async () => {
    const moved = await arrangePages([await annotated()], [{ source: 0, page: 1 }, { source: 0, page: 0 }]);
    const out = await applyEdits(moved, [{ type: 'remove-annotation', page: 0, match: { subtype: 'Highlight', rect: [10, 10, 200, 30] } }]);
    expect(await annots(out, 0)).toEqual([]);
  });

  it('refuses unsafe link targets, form widgets, and annotations that are not there', async () => {
    const base = await annotated();
    await expect(applyEdits(base, [{ type: 'update-annotation', page: 0, match: { subtype: 'Link', rect: [20, 20, 120, 40] }, target: { url: 'javascript:alert(1)' } }])).rejects.toBeInstanceOf(DocEditError);
    await expect(applyEdits(base, [{ type: 'remove-annotation', page: 0, match: { subtype: 'Widget', rect: [0, 0, 1, 1] } }])).rejects.toBeInstanceOf(DocEditError);
    await expect(applyEdits(base, [{ type: 'remove-annotation', page: 0, match: { subtype: 'Text', rect: [0, 0, 5, 5] } }])).rejects.toThrow(/not found/);
  });
});
