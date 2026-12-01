import { describe, expect, it } from 'vitest';
import { PDFDocument } from '@cantoo/pdf-lib';
import { applyEdits, arrangePages, DocEditError, inspectDocument, listAttachments, readAttachment } from '../src/index.js';

async function plain(): Promise<Uint8Array> { const d = await PDFDocument.create(); d.addPage([200, 200]); return d.save(); }
const bytes = (s: string) => new TextEncoder().encode(s);

describe('attachments', () => {
  it('adds files, lists them with their details, and gives back the exact bytes', async () => {
    const csv = bytes('a,b\n1,2\n'), big = new Uint8Array(70_000).map((_, i) => (i * 31) % 256);
    const out = await applyEdits(await plain(), [
      { type: 'add-attachment', name: 'figures.csv', bytes: csv, description: 'Raw numbers', mimeType: 'text/csv' },
      { type: 'add-attachment', name: 'data.bin', bytes: big },
    ]);
    const list = await listAttachments(out);
    // a name tree keeps its names sorted
    expect(list.map((a) => [a.name, a.size, a.description, a.mimeType])).toEqual([['data.bin', 70_000, '', 'application/octet-stream'], ['figures.csv', 8, 'Raw numbers', 'text/csv']]);
    expect(Buffer.from(await readAttachment(out, 'figures.csv')).equals(Buffer.from(csv))).toBe(true);
    expect(Buffer.from(await readAttachment(out, 'data.bin')).equals(Buffer.from(big))).toBe(true);
    // the hidden-information check sees them too
    expect((await inspectDocument(out)).some((i) => i.category === 'attachments')).toBe(true);
  });

  it('replaces a file of the same name, and removes one', async () => {
    const one = await applyEdits(await plain(), [{ type: 'add-attachment', name: 'note.txt', bytes: bytes('first') }, { type: 'add-attachment', name: 'keep.txt', bytes: bytes('keep') }]);
    const two = await applyEdits(one, [{ type: 'add-attachment', name: 'note.txt', bytes: bytes('second version') }]);
    expect((await listAttachments(two)).map((a) => a.name)).toEqual(['keep.txt', 'note.txt']);
    expect(new TextDecoder().decode(await readAttachment(two, 'note.txt'))).toBe('second version');
    const three = await applyEdits(two, [{ type: 'remove-attachment', name: 'note.txt' }]);
    expect((await listAttachments(three)).map((a) => a.name)).toEqual(['keep.txt']);
  });

  it('keeps attached files when the pages are rearranged', async () => {
    const d = await PDFDocument.create(); d.addPage([200, 200]); d.addPage([200, 200]);
    const out = await applyEdits(await d.save(), [{ type: 'add-attachment', name: 'keep.txt', bytes: bytes('still here') }]);
    const moved = await arrangePages([out], [{ source: 0, page: 1 }, { source: 0, page: 0 }]);
    expect(new TextDecoder().decode(await readAttachment(moved, 'keep.txt'))).toBe('still here');
  });

  it('cleans file names and refuses a file that is not there', async () => {
    const out = await applyEdits(await plain(), [{ type: 'add-attachment', name: '..\\evil/../x:y.txt', bytes: bytes('x') }]);
    expect((await listAttachments(out))[0]!.name).toBe('.._evil_.._x_y.txt');
    await expect(readAttachment(out, 'nope.txt')).rejects.toBeInstanceOf(DocEditError);
    await expect(applyEdits(out, [{ type: 'remove-attachment', name: 'nope.txt' }])).rejects.toBeInstanceOf(DocEditError);
    expect(await listAttachments(await plain())).toEqual([]);
  });
});
