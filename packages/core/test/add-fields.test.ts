import { describe, expect, it } from 'vitest';
import { PDFDocument, degrees } from '@cantoo/pdf-lib';
import { applyEdits, DocEditError, fillFormFields, listFormFields } from '../src/index.js';

async function blank(rotate = 0): Promise<Uint8Array> { const d = await PDFDocument.create(); d.addPage([400, 400]).setRotation(degrees(rotate)); return d.save(); }

describe('adding form fields', () => {
  it('adds a text field, a multi-line field, a tick box and a drop-down that fill like any other', async () => {
    const out = await applyEdits(await blank(), [
      { type: 'add-field', page: 0, rect: { x: 20, y: 340, width: 200, height: 20 }, field: { kind: 'text', name: 'Full name' } },
      { type: 'add-field', page: 0, rect: { x: 20, y: 240, width: 300, height: 80 }, field: { kind: 'text', name: 'Comments', multiline: true } },
      { type: 'add-field', page: 0, rect: { x: 20, y: 200, width: 14, height: 14 }, field: { kind: 'checkbox', name: 'Agree' } },
      { type: 'add-field', page: 0, rect: { x: 20, y: 160, width: 120, height: 20 }, field: { kind: 'dropdown', name: 'Size', options: ['S', ' M ', 'L', ''] } },
    ]);
    const fields = await listFormFields(out);
    expect(fields.map((f) => [f.name, f.kind])).toEqual([['Full name', 'text'], ['Comments', 'text'], ['Agree', 'checkbox'], ['Size', 'dropdown']]);
    expect(fields.find((f) => f.name === 'Size')!.options).toEqual(['S', 'M', 'L']);
    const filled = await fillFormFields(out, { 'Full name': 'Ada', Comments: 'line one\nline two', Agree: true, Size: ['M'] });
    expect(Object.fromEntries((await listFormFields(filled)).map((f) => [f.name, f.value]))).toEqual({ 'Full name': 'Ada', Comments: 'line one\nline two', Agree: true, Size: ['M'] });
  });

  it('groups radio buttons by name, and adds a list box where several choices can be picked', async () => {
    const out = await applyEdits(await blank(), [
      { type: 'add-field', page: 0, rect: { x: 20, y: 100, width: 14, height: 14 }, field: { kind: 'radio', name: 'Contact', option: 'Phone' } },
      { type: 'add-field', page: 0, rect: { x: 60, y: 100, width: 14, height: 14 }, field: { kind: 'radio', name: 'Contact', option: 'Email' } },
      { type: 'add-field', page: 0, rect: { x: 20, y: 20, width: 120, height: 60 }, field: { kind: 'list', name: 'Topics', options: ['Tax', 'Law', 'Art'], multiselect: true } },
    ]);
    const fields = await listFormFields(out);
    expect(fields.map((f) => [f.name, f.kind, f.options])).toEqual([['Contact', 'radio', ['Phone', 'Email']], ['Topics', 'list', ['Tax', 'Law', 'Art']]]);
    const filled = await fillFormFields(out, { Contact: 'Email', Topics: ['Tax', 'Art'] });
    expect(Object.fromEntries((await listFormFields(filled)).map((f) => [f.name, f.value]))).toEqual({ Contact: 'Email', Topics: ['Tax', 'Art'] });
    await expect(applyEdits(out, [{ type: 'add-field', page: 0, rect: { x: 100, y: 100, width: 14, height: 14 }, field: { kind: 'radio', name: 'Contact', option: 'Email' } }])).rejects.toBeInstanceOf(DocEditError);
  });

  it('numbers a name that is already used, and works on a rotated page', async () => {
    const out = await applyEdits(await blank(90), [
      { type: 'add-field', page: 0, rect: { x: 20, y: 20, width: 100, height: 20 }, field: { kind: 'text', name: 'Name' } },
      { type: 'add-field', page: 0, rect: { x: 20, y: 60, width: 100, height: 20 }, field: { kind: 'text', name: 'Name' } },
    ]);
    expect((await listFormFields(out)).map((f) => f.name)).toEqual(['Name', 'Name 2']);
  });

  it('refuses a drop-down without choices and a box too small to use', async () => {
    await expect(applyEdits(await blank(), [{ type: 'add-field', page: 0, rect: { x: 0, y: 0, width: 100, height: 20 }, field: { kind: 'dropdown', name: 'X', options: [' '] } }])).rejects.toBeInstanceOf(DocEditError);
    await expect(applyEdits(await blank(), [{ type: 'add-field', page: 0, rect: { x: 0, y: 0, width: 2, height: 2 }, field: { kind: 'text', name: 'X' } }])).rejects.toBeInstanceOf(DocEditError);
  });
});
