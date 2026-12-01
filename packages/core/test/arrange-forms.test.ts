import { describe, expect, it } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import { arrangePages, fillFormFields, flattenForm, listFormFields, extractText } from '../src/index.js';

/** Two pages: "name" and "agree" on page 1, "city" (a radio-free text field) and "color" on page 2. */
async function form(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p1 = doc.addPage([300, 300]), p2 = doc.addPage([300, 300]);
  const f = doc.getForm();
  f.createTextField('name').addToPage(p1, { x: 20, y: 200, width: 150, height: 20 });
  f.createCheckBox('agree').addToPage(p1, { x: 20, y: 150, width: 15, height: 15 });
  f.createTextField('city').addToPage(p2, { x: 20, y: 200, width: 150, height: 20 });
  const dd = f.createDropdown('color'); dd.addOptions(['Red', 'Green']); dd.addToPage(p2, { x: 20, y: 150, width: 100, height: 20 });
  return doc.save();
}
const byName = async (pdf: Uint8Array) => Object.fromEntries((await listFormFields(pdf)).map((f) => [f.name, f]));

describe('form fields survive rearranged pages', () => {
  it('keeps every field when pages are reordered, on its new page', async () => {
    const out = await arrangePages([await form()], [{ source: 0, page: 1 }, { source: 0, page: 0 }]);
    expect(Object.keys(await byName(out)).sort()).toEqual(['agree', 'city', 'color', 'name']);
    // which page each field's widget is on now
    const doc = await PDFDocument.load(out);
    const pageOf = (name: string) => {
      const w = doc.getForm().getField(name).acroField.getWidgets()[0]!;
      return doc.getPages().findIndex((p) => p.node.Annots()?.asArray().some((a) => doc.context.lookup(a) === w.dict));
    };
    expect(pageOf('city')).toBe(0);
    expect(pageOf('name')).toBe(1);
  });

  it('drops the fields of a deleted page and keeps the rest working', async () => {
    const out = await arrangePages([await form()], [{ source: 0, page: 1 }]);
    expect(Object.keys(await byName(out)).sort()).toEqual(['city', 'color']);
    const filled = await fillFormFields(out, { city: 'Springfield', color: 'Green' });
    expect(await byName(filled)).toMatchObject({ city: { value: 'Springfield' }, color: { value: ['Green'] } });
  });

  it('gives a duplicated page its own fields, so each copy keeps its own value', async () => {
    const out = await arrangePages([await form()], [{ source: 0, page: 0 }, { source: 0, page: 0 }]);
    const names = Object.keys(await byName(out)).sort();
    expect(names).toEqual(['agree', 'agree (2)', 'name', 'name (2)']);
    const filled = await fillFormFields(out, { name: 'First', 'name (2)': 'Second' });
    expect(await byName(filled)).toMatchObject({ name: { value: 'First' }, 'name (2)': { value: 'Second' } });
  });

  it('keeps both forms when the same form comes from two files', async () => {
    const a = await fillFormFields(await form(), { name: 'Alice' });
    const b = await fillFormFields(await form(), { name: 'Bob' });
    const out = await arrangePages([a, b], [{ source: 0, page: 0 }, { source: 1, page: 0 }]);
    expect(await byName(out)).toMatchObject({ name: { value: 'Alice' }, 'name (2)': { value: 'Bob' } });
  });

  it('flattens after a rearrangement: the values become page content and no fields remain', async () => {
    const out = await arrangePages([await fillFormFields(await form(), { city: 'Springfield' })], [{ source: 0, page: 1 }, { source: 0, page: 0 }]);
    const flat = await flattenForm(out);
    expect(await listFormFields(flat)).toEqual([]);
    expect((await extractText(flat))[0]).toContain('Springfield');
  });

  it('a document without a form gets no form', async () => {
    const doc = await PDFDocument.create(); doc.addPage([100, 100]);
    const out = await PDFDocument.load(await arrangePages([await doc.save()], [{ source: 0, page: 0 }]));
    expect(out.catalog.get(out.catalog.context.obj('AcroForm') as never)).toBeUndefined();
  });
});
