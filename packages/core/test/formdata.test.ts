import { describe, expect, it } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import { exportFormData, fillFormFields, listFormFields, matchFormData, parseFormData } from '../src/index.js';

async function form(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = doc.addPage([400, 400]);
  const f = doc.getForm();
  f.createTextField('name').addToPage(p, { x: 20, y: 340, width: 200, height: 20 });
  f.createTextField('address.city').addToPage(p, { x: 20, y: 300, width: 200, height: 20 });
  f.createTextField('address.note').addToPage(p, { x: 20, y: 260, width: 200, height: 20 });
  f.createCheckBox('agree').addToPage(p, { x: 20, y: 220, width: 15, height: 15 });
  const r = f.createRadioGroup('contact'); r.addOptionToPage('Phone', p, { x: 20, y: 180, width: 15, height: 15 }); r.addOptionToPage('Email', p, { x: 60, y: 180, width: 15, height: 15 });
  const d = f.createDropdown('state'); d.addOptions(['NY', 'CA']); d.addToPage(p, { x: 20, y: 140, width: 80, height: 20 });
  const l = f.createOptionList('topics'); l.addOptions(['Tax', 'Law', 'Art']); l.enableMultiselect(); l.addToPage(p, { x: 20, y: 60, width: 80, height: 60 });
  return doc.save();
}
const filled = async () => fillFormFields(await form(), {
  name: 'Jane "JD" Doe, Jr.', 'address.city': 'Springfield', 'address.note': 'Line one\nLine <two> & more', agree: true, contact: 'Email', state: ['CA'], topics: ['Tax', 'Art'],
});

describe('form data export and import', () => {
  it.each(['json', 'csv', 'xfdf'] as const)('round-trips every kind of field through %s', async (format) => {
    const text = exportFormData(await listFormFields(await filled()), format, 'Form.pdf');
    const blank = await form();
    const { values, unknown, rejected } = matchFormData(await listFormFields(blank), parseFormData(text));
    expect(unknown).toEqual([]);
    expect(rejected).toEqual([]);
    const back = Object.fromEntries((await listFormFields(await fillFormFields(blank, values))).map((f) => [f.name, f.value]));
    expect(back).toEqual({
      name: 'Jane "JD" Doe, Jr.', 'address.city': 'Springfield', 'address.note': 'Line one\nLine <two> & more', agree: true, contact: 'Email', state: ['CA'], topics: ['Tax', 'Art'],
    });
  });

  it('writes XFDF with fields nested by name and text escaped', async () => {
    const x = exportFormData(await listFormFields(await filled()), 'xfdf', 'Form.pdf');
    expect(x).toContain('<xfdf xmlns="http://ns.adobe.com/xfdf/"');
    expect(x).toMatch(/<field name="address">\s*<field name="city">\s*<value>Springfield<\/value>/);
    expect(x).toContain('Line &lt;two&gt; &amp; more');
  });

  it('reports names it does not know and values that fit no option, and fills the rest', async () => {
    const data = parseFormData('field,value\r\nname,Ann\r\nnosuch,1\r\nstate,TX\r\nagree,yes\r\n');
    const res = matchFormData(await listFormFields(await form()), data);
    expect(res.values).toEqual({ name: 'Ann', agree: true });
    expect(res.unknown).toEqual(['nosuch']);
    expect(res.rejected).toEqual(['state']);
  });

  it('refuses JSON that is not an object of names', () => {
    expect(() => parseFormData('[1,2]', 'json')).toThrow(/object/);
    expect(() => parseFormData('{nope', 'json')).toThrow(/JSON/);
  });
});
