import { beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { listFormFields } from '@docedit/core';
import { buildFields, collectWidgets, widgetsOnPage, type FormField } from '../src/renderer/formModel.js';

/** A real two-page form: the same two readers the app uses (pdf.js for places, the core for fields) must agree on it. */
async function makeForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([612, 792]), p2 = doc.addPage([612, 792]);
  const form = doc.getForm();
  const text = (name: string, page: typeof p1, x: number, y: number) => { const f = form.createTextField(name); f.addToPage(page, { x, y, width: 200, height: 20 }); return f; };
  text('address', p1, 72, 700);
  const notes = form.createTextField('notes'); notes.enableMultiline(); notes.addToPage(p1, { x: 72, y: 560, width: 280, height: 56 });
  const zip = text('zip', p1, 72, 520); zip.setMaxLength(5);
  form.createCheckBox('agree').addToPage(p1, { x: 72, y: 480, width: 16, height: 16 });
  const radio = form.createRadioGroup('contact');
  radio.addOptionToPage('Email', p1, { x: 72, y: 440, width: 14, height: 14 });
  radio.addOptionToPage('Phone', p1, { x: 160, y: 440, width: 14, height: 14 });
  const state = form.createDropdown('state'); state.addOptions(['CA', 'NY', 'TX']); state.addToPage(p1, { x: 72, y: 400, width: 90, height: 20 });
  const locked = text('locked', p1, 72, 360); locked.setText('fixed'); locked.enableReadOnly();
  text('second page', p2, 72, 700);
  return doc.save();
}

describe('form fields, from pdf.js page annotations and the core library together', () => {
  let fields: FormField[];
  const get = (n: string) => fields.find((f) => f.name === n)!;

  beforeAll(async () => {
    const bytes = await makeForm();
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
    fields = buildFields(await listFormFields(bytes), await collectWidgets(doc as never));
  }, 60000);

  it('finds every field (pdf.js 6 getFieldObjects() returns none, which once emptied the whole form)', () => {
    expect(fields.map((f) => f.name).sort()).toEqual(['address', 'agree', 'contact', 'locked', 'notes', 'second page', 'state', 'zip']);
  });

  it('knows each kind and its settings', () => {
    expect(get('address')).toMatchObject({ type: 'text', multiline: false, maxLength: 0, readOnly: false });
    expect(get('notes')).toMatchObject({ type: 'text', multiline: true });
    expect(get('zip').maxLength).toBe(5);
    expect(get('agree')).toMatchObject({ type: 'checkbox', value: false });
    expect(get('state').type).toBe('combobox');
    expect(get('state').options.map((o) => o.value)).toEqual(['CA', 'NY', 'TX']);
    expect(get('locked')).toMatchObject({ readOnly: true, value: 'fixed' });
  });

  it('places each widget on its page, with radio buttons carrying their own choice', () => {
    expect(get('address').widgets).toHaveLength(1);
    const [x0, y0, x1, y1] = get('address').rect;
    expect(x0).toBeGreaterThan(65); expect(x1).toBeLessThan(280); expect(y0).toBeGreaterThan(690); expect(y1).toBeLessThan(730);
    expect(get('contact').widgets.map((w) => w.onValue)).toEqual(['Email', 'Phone']);
    expect(get('second page').page).toBe(1);
    expect(widgetsOnPage(fields, 1).map((w) => w.field.name)).toEqual(['second page']);
  });

  it('orders a page the way it reads, which is the order Tab moves in', () => {
    expect(widgetsOnPage(fields, 0).map((w) => w.field.name)).toEqual(['address', 'notes', 'zip', 'agree', 'contact', 'contact', 'state', 'locked']);
  });
});
