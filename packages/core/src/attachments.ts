/**
 * Files attached to a PDF (the /EmbeddedFiles name tree of the catalog's /Names): listed, read, added and removed.
 * Attachments are only ever handed back as bytes; nothing here opens or runs them.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFStream, PDFString, decodePDFRawStream, type PDFObject } from '@cantoo/pdf-lib';
import { loadDoc } from './document.js';
import { DocEditError } from './errors.js';
import type { Pdf } from './types.js';

export interface AttachmentInfo { name: string; size: number | null; description: string; mimeType: string; modified: Date | null }

const text = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : '');

/** Every (name, file specification) pair of a name tree, following /Kids (bounded, loop-safe). */
function walkNames(root: PDFDict | undefined, ctx: PDFDocument['context']): Array<[string, PDFDict]> {
  const out: Array<[string, PDFDict]> = [];
  const seen = new Set<PDFDict>();
  const visit = (node: PDFDict | undefined, depth: number) => {
    if (!node || seen.has(node) || depth > 32 || out.length > 10_000) return;
    seen.add(node);
    const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    for (let i = 0; i + 1 < (names?.size() ?? 0); i += 2) {
      const spec = ctx.lookup(names!.get(i + 1));
      if (spec instanceof PDFDict) out.push([text(names!.lookup(i)), spec]);
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; i < (kids?.size() ?? 0); i++) { const k = kids!.lookup(i); if (k instanceof PDFDict) visit(k, depth + 1); }
  };
  visit(root, 0);
  return out;
}

const embeddedTree = (doc: PDFDocument) => doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict);

/** The embedded file stream of a file specification (/EF /F, or /UF). */
function fileStream(spec: PDFDict): PDFStream | undefined {
  const ef = spec.lookupMaybe(PDFName.of('EF'), PDFDict);
  const s = ef?.lookup(PDFName.of('F')) ?? ef?.lookup(PDFName.of('UF'));
  return s instanceof PDFStream ? s : undefined;
}

function info(name: string, spec: PDFDict): AttachmentInfo {
  const s = fileStream(spec);
  const params = s?.dict.lookupMaybe(PDFName.of('Params'), PDFDict);
  const size = params?.lookup(PDFName.of('Size'));
  const subtype = s?.dict.get(PDFName.of('Subtype'));
  const mod = text(params?.lookup(PDFName.of('ModDate')));
  const m = /^D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?/.exec(mod);
  return {
    name: text(spec.lookup(PDFName.of('UF'))) || text(spec.lookup(PDFName.of('F'))) || name,
    size: size instanceof PDFNumber ? size.asNumber() : null,
    description: text(spec.lookup(PDFName.of('Desc'))),
    // /Subtype is a name like /application#2Fpdf; pdf-lib decodes the #2F
    mimeType: subtype ? subtype.toString().slice(1).replace(/#2F/gi, '/') : '',
    modified: m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))) : null,
  };
}

export async function listAttachments(pdf: Pdf, opts: { password?: string } = {}): Promise<AttachmentInfo[]> {
  const doc = await loadDoc(pdf, opts);
  return walkNames(embeddedTree(doc), doc.context).filter(([, spec]) => fileStream(spec)).map(([name, spec]) => info(name, spec));
}

/** The bytes of one attached file, by its name in the list. */
export async function readAttachment(pdf: Pdf, name: string, opts: { password?: string } = {}): Promise<Uint8Array> {
  const doc = await loadDoc(pdf, opts);
  const hit = walkNames(embeddedTree(doc), doc.context).find(([n, spec]) => info(n, spec).name === name || n === name);
  const s = hit && fileStream(hit[1]);
  if (!s) throw new DocEditError(`There is no attached file called “${name}”.`, 'NOT_FOUND');
  return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
}

/** Attach a file (pdf-lib writes the file specification and the name tree). Same name: the old one is replaced. */
export async function addAttachment(doc: PDFDocument, a: { name: string; bytes: Uint8Array; description?: string; mimeType?: string }) {
  const name = a.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 200) || 'attachment';
  removeAttachment(doc, name, true);
  await doc.attach(a.bytes, name, { mimeType: a.mimeType || 'application/octet-stream', description: a.description, creationDate: new Date(), modificationDate: new Date() });
}

/** Remove an attached file by name, from every level of the name tree. */
export function removeAttachment(doc: PDFDocument, name: string, quiet = false) {
  const root = embeddedTree(doc);
  let removed = 0;
  const seen = new Set<PDFDict>();
  const prune = (node: PDFDict | undefined, depth: number) => {
    if (!node || seen.has(node) || depth > 32) return;
    seen.add(node);
    const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (names) {
      const keep: PDFObject[] = [];
      for (let i = 0; i + 1 < names.size(); i += 2) {
        const spec = doc.context.lookup(names.get(i + 1));
        const shown = spec instanceof PDFDict ? info(text(names.lookup(i)), spec).name : '';
        if (text(names.lookup(i)) === name || shown === name) { removed++; continue; }
        keep.push(names.get(i), names.get(i + 1));
      }
      node.set(PDFName.of('Names'), doc.context.obj(keep));
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; i < (kids?.size() ?? 0); i++) { const k = kids!.lookup(i); if (k instanceof PDFDict) prune(k, depth + 1); }
  };
  prune(root, 0);
  // the catalog's /AF list (PDF 2.0 associated files) may also point at it
  if (!removed && !quiet) throw new DocEditError(`There is no attached file called “${name}”.`, 'NOT_FOUND');
}
