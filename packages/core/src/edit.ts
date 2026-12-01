/**
 * Content edits applied in one pass: load once, apply an ordered list, save once.
 * Page indices refer to the document being edited (0-based). Text uses an embedded font when one is
 * given (full Unicode coverage of that font), otherwise Helvetica (Western European only).
 *
 * Positions of page furniture (watermarks, headers, footers) are given relative to the page as it is
 * displayed - after /Rotate and within the crop box - so a header stays at the visual top of a turned page.
 */
import {
  PDFArray, PDFDocument, PDFFont, PDFHexString, PDFName, PDFNumber, PDFOperator, PDFPage, PDFRef, PDFString, StandardFonts,
  appendBezierCurve, beginText, closePath, degrees, endText, fill, lineTo, moveTo, popGraphicsState, pushGraphicsState,
  rgb, setFillingRgbColor, setFontAndSize, setGraphicsState, setLineWidth, setStrokingRgbColor, showText, stroke,
  PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, LineCapStyle, PDFDict, type PDFObject,
  setTextRenderingMode, TextRenderingMode, setCharacterSqueeze, setTextMatrix,
} from '@cantoo/pdf-lib';
import fontkit from '@cantoo/fontkit';
import { loadDoc, saveDoc } from './document.js';
import { DocEditError, PageRangeError } from './errors.js';
import { drawImageFitted, type ImageBytes } from './stamp.js';
import type { Color, Metadata, Pdf, Rect } from './types.js';
import { assertImageSize } from './guard.js';
import { addAttachment, removeAttachment } from './attachments.js';

export type Corner = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';

/** Header/footer text may use {page} (number in this document), {total}, {date}, {bates}. */
export interface FurnitureText { position: Corner; text: string }

export type AnnotationSpec =
  | { kind: 'highlight' | 'underline' | 'strikeout'; /** one rectangle per line, user space */ rects: Rect[]; color?: Color; opacity?: number; note?: string }
  | { kind: 'note'; at: { x: number; y: number }; text: string; color?: Color }
  | { kind: 'freetext'; rect: Rect; text: string; size?: number; color?: Color }
  | { kind: 'square' | 'circle'; rect: Rect; color?: Color; width?: number; note?: string }
  | { kind: 'ink'; /** strokes of points, user space */ paths: Array<Array<{ x: number; y: number }>>; color?: Color; width?: number; note?: string }
  /** a rubber stamp: a bordered word (APPROVED, DRAFT…) fitted to the box */
  | { kind: 'stamp'; rect: Rect; label: string; color?: Color; note?: string }
  /** a reply to a comment already on the page, shown in that comment's thread */
  | { kind: 'reply'; inReplyTo: AnnotationMatch; text: string };

/** A fill-and-sign mark drawn into the page content (not an annotation), like ink on paper. */
export type MarkSpec =
  | { shape: 'check' | 'cross' | 'dot' | 'box'; /** user space */ rect: Rect }
  | { shape: 'line'; from: { x: number; y: number }; to: { x: number; y: number } };

export interface OutlineEntry { title: string; /** 0-based page index */ page: number; children?: OutlineEntry[] }

/**
 * An annotation already in the file, found again by its type and rectangle on its page. Object numbers cannot be used:
 * saving after page changes rebuilds the document and renumbers them, while type and rectangle are kept.
 */
export interface AnnotationMatch { subtype: string; rect: [number, number, number, number] }

/**
 * A form field to add: a text box (one line or several), a tick box, a drop-down or list box of choices, or one radio
 * button (`option` is its value; buttons that share a name form one group, where one can be chosen).
 */
export interface NewFieldSpec { kind: 'text' | 'checkbox' | 'dropdown' | 'list' | 'radio'; name: string; options?: string[]; multiline?: boolean; multiselect?: boolean; option?: string }

/** A recognised word for a searchable text layer: its box in user space, and the direction its text runs (0, 90, 180, 270). */
export interface OcrTextWord { text: string; rect: Rect; angle: 0 | 90 | 180 | 270 }

/** How a range of pages is numbered: D 1 2 3, R I II III, r i ii iii, A A B C, a a b c, or none (prefix only). */
export type PageLabelStyle = 'D' | 'R' | 'r' | 'A' | 'a' | null;
/** A numbering range that starts at a page (0-based) and runs until the next range starts. */
export interface PageLabelRange { start: number; style: PageLabelStyle; prefix?: string; /** the first number of the range, default 1 */ first?: number }

export type DocEdit =
  | { type: 'metadata'; meta: Metadata }
  | { type: 'fill'; values: Record<string, string | boolean | string[]> }
  | { type: 'flatten' }
  | { type: 'watermark'; pages: number[]; text: string; size?: number; color?: Color; opacity?: number; angle?: number }
  | {
    type: 'furniture'; pages: number[]; items: FurnitureText[]; size?: number; margin?: number; color?: Color;
    /** {page} starts at this number for the first page of the document */ startPage?: number;
    /** {bates}: prefix + zero-padded number, counted over the pages it is applied to, in order */ bates?: { prefix?: string; start?: number; digits?: number; suffix?: string };
    /** text used for {date} */ date?: string;
  }
  | { type: 'image'; page: number; rect: Rect; image: ImageBytes; opacity?: number }
  /** an image centred on each page as displayed: `scale` is its width as a fraction of the page width (default 0.5) */
  | { type: 'image-watermark'; pages: number[]; image: ImageBytes; scale?: number; opacity?: number; angle?: number }
  /** add a fillable form field on a page (a name already used gets a number) */
  | { type: 'add-field'; page: number; rect: Rect; field: NewFieldSpec }
  /** attach a file to the document (an attachment of the same name is replaced) */
  | { type: 'add-attachment'; name: string; bytes: Uint8Array; description?: string; mimeType?: string }
  /** remove an attached file by name */
  | { type: 'remove-attachment'; name: string }
  /** an invisible text layer over a scanned page (from OCR), so its words can be searched, selected and copied */
  | { type: 'text-layer'; page: number; words: OcrTextWord[] }
  /** remove an annotation or link that is already in the file (with its pop-up note) */
  | { type: 'remove-annotation'; page: number; match: AnnotationMatch }
  /** change an existing annotation: its note text, its colour, or (links) where it goes */
  | { type: 'update-annotation'; page: number; match: AnnotationMatch; contents?: string; color?: Color; target?: { page: number } | { url: string } }
  /** the page numbers viewers show (/PageLabels); an empty list removes them */
  | { type: 'page-labels'; ranges: PageLabelRange[] }
  | { type: 'signature'; page: number; rect: Rect; image?: ImageBytes; typedName?: string; caption?: string }
  | { type: 'annotation'; page: number; annotation: AnnotationSpec; author?: string }
  | { type: 'outline'; entries: OutlineEntry[] }
  | { type: 'mark'; page: number; mark: MarkSpec; color?: Color }
  | { type: 'link'; page: number; rect: Rect; target: { page: number } | { url: string } };

export interface ApplyEditsOptions { font?: Uint8Array }

export async function applyEdits(pdf: Pdf, edits: DocEdit[], opts: ApplyEditsOptions = {}): Promise<Pdf> {
  const doc = await loadDoc(pdf);
  const fonts = new FontCache(doc, opts.font);
  const n = doc.getPageCount();
  const page = (i: number) => {
    if (!Number.isInteger(i) || i < 0 || i >= n) throw new PageRangeError(`Page ${i + 1} is outside 1-${n}`);
    return doc.getPage(i);
  };
  for (const e of edits) {
    switch (e.type) {
      case 'metadata': applyMetadata(doc, e.meta); break;
      case 'fill': fillForm(doc, e.values); break;
      case 'flatten': doc.getForm().flatten(); break;
      case 'watermark': for (const i of e.pages) await watermark(page(i), e, await fonts.get(e.text, true)); break;
      case 'furniture': await furniture(doc, e, page, fonts); break;
      case 'image': drawImageFitted(page(e.page), await embedImage(doc, e.image), e.rect, e.opacity ?? 1); break;
      case 'image-watermark': { const img = await embedImage(doc, e.image); for (const i of e.pages) imageWatermark(page(i), img, e); break; }
      case 'page-labels': writePageLabels(doc, e.ranges, n); break;
      case 'text-layer': await textLayer(page(e.page), e.words, fonts); break;
      case 'add-attachment': await addAttachment(doc, e); break;
      case 'add-field': addField(doc, page(e.page), e.rect, e.field); break;
      case 'remove-attachment': removeAttachment(doc, e.name); break;
      case 'remove-annotation': removeAnnotation(doc, page(e.page), e.match); break;
      case 'update-annotation': updateAnnotation(doc, page(e.page), e, n); break;
      case 'signature': await signature(doc, page(e.page), e, fonts); break;
      case 'annotation': await annotate(doc, page(e.page), e.annotation, e.author, fonts); break;
      case 'outline': writeOutline(doc, e.entries); break;
      case 'link': addLink(doc, page(e.page), e.rect, e.target, n); break;
      case 'mark': drawMark(page(e.page), e.mark, e.color); break;
    }
  }
  return saveDoc(doc);
}

// ---------------------------------------------------------------- fonts

class FontCache {
  private std = new Map<string, PDFFont>();
  private custom: PDFFont | null = null;
  constructor(private doc: PDFDocument, private bytes?: Uint8Array) {}
  /** Helvetica when the text is plain Western European and no font was given, otherwise the embedded font. */
  async get(text: string, bold = false): Promise<PDFFont> {
    if (this.bytes && !isWinAnsi(text)) {
      if (!this.custom) { this.doc.registerFontkit(fontkit); this.custom = await this.doc.embedFont(this.bytes, { subset: true }); }
      return this.custom;
    }
    const name = bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica;
    let f = this.std.get(name);
    if (!f) { f = await this.doc.embedFont(name); this.std.set(name, f); }
    return f;
  }
}

/** Characters the standard fonts can encode (WinAnsi). */
function isWinAnsi(s: string): boolean {
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || (c > 0x7e && c < 0xa0 && c !== 0x80) || (c > 0xff && !'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'.includes(ch))) return false;
  }
  return true;
}

// ---------------------------------------------------------------- displayed frame

/** Size of the page as displayed, and a mapping from displayed coordinates (origin bottom-left, y up) to user space. */
export function displayFrame(page: PDFPage): { width: number; height: number; rotation: number; toUser(x: number, y: number): { x: number; y: number } } {
  const box = page.getCropBox();
  const x0 = box.x, y0 = box.y, x1 = box.x + box.width, y1 = box.y + box.height;
  const r = ((page.getRotation().angle % 360) + 360) % 360;
  const turned = r === 90 || r === 270;
  return {
    width: turned ? box.height : box.width,
    height: turned ? box.width : box.height,
    rotation: r,
    toUser(X, Y) {
      switch (r) {
        case 90: return { x: x1 - Y, y: y0 + X };
        case 180: return { x: x1 - X, y: y1 - Y };
        case 270: return { x: x0 + Y, y: y1 - X };
        default: return { x: x0 + X, y: y0 + Y };
      }
    },
  };
}

/** The inverse of displayFrame().toUser: user space to displayed coordinates. */
function toDisplayed(page: PDFPage, x: number, y: number): { x: number; y: number } {
  const box = page.getCropBox();
  const x0 = box.x, y0 = box.y, x1 = box.x + box.width, y1 = box.y + box.height;
  switch (((page.getRotation().angle % 360) + 360) % 360) {
    case 90: return { x: y - y0, y: x1 - x };
    case 180: return { x: x1 - x, y: y1 - y };
    case 270: return { x: y1 - y, y: x - x0 };
    default: return { x: x - x0, y: y - y0 };
  }
}

/** Check and cross strokes in a unit square, y up, as the page is displayed. */
const MARK_STROKES: Record<'check' | 'cross', Array<[number, number, number, number]>> = {
  check: [[0.1, 0.5, 0.38, 0.16], [0.38, 0.16, 0.9, 0.86]],
  cross: [[0.14, 0.14, 0.86, 0.86], [0.14, 0.86, 0.86, 0.14]],
};

function drawMark(page: PDFPage, m: MarkSpec, c: Color = [0.08, 0.08, 0.1]) {
  const color = rgb(...c);
  if (m.shape === 'line') { page.drawLine({ start: m.from, end: m.to, thickness: 1.5, color, lineCap: LineCapStyle.Round }); return; }
  const { x, y, width: w, height: h } = m.rect;
  const s = Math.min(w, h);
  if (!(s > 0)) return;
  if (m.shape === 'box') { page.drawRectangle({ x, y, width: w, height: h, borderColor: color, borderWidth: Math.max(0.75, s * 0.06) }); return; }
  if (m.shape === 'dot') { page.drawEllipse({ x: x + w / 2, y: y + h / 2, xScale: s * 0.32, yScale: s * 0.32, color }); return; }
  // upright as displayed, whatever the page's /Rotate
  const a = toDisplayed(page, x, y), b = toDisplayed(page, x + w, y + h);
  const X = Math.min(a.x, b.x), Y = Math.min(a.y, b.y), W = Math.abs(a.x - b.x), H = Math.abs(a.y - b.y);
  const f = displayFrame(page);
  for (const [u1, v1, u2, v2] of MARK_STROKES[m.shape]) {
    page.drawLine({ start: f.toUser(X + u1 * W, Y + v1 * H), end: f.toUser(X + u2 * W, Y + v2 * H), thickness: Math.max(1, s * 0.12), color, lineCap: LineCapStyle.Round });
  }
}

/** Draw a line of text whose baseline starts at displayed (X, Y), reading left to right as displayed. */
function drawDisplayedText(page: PDFPage, text: string, X: number, Y: number, size: number, font: PDFFont, color: Color, opacity = 1, extraAngle = 0) {
  const f = displayFrame(page);
  const p = f.toUser(X, Y);
  page.drawText(text, { x: p.x, y: p.y, size, font, color: rgb(...color), opacity, rotate: degrees(f.rotation + extraAngle) });
}

// ---------------------------------------------------------------- edits

function applyMetadata(doc: PDFDocument, m: Metadata) {
  if (m.title !== undefined) doc.setTitle(m.title, { showInWindowTitleBar: !!m.title });
  if (m.author !== undefined) doc.setAuthor(m.author);
  if (m.subject !== undefined) doc.setSubject(m.subject);
  if (m.keywords !== undefined) doc.setKeywords([m.keywords.join(', ')]);
  if (m.creator !== undefined) doc.setCreator(m.creator);
  if (m.producer !== undefined) doc.setProducer(m.producer);
  if (m.creationDate) doc.setCreationDate(m.creationDate);
  doc.setModificationDate(m.modificationDate ?? new Date());
}

function fillForm(doc: PDFDocument, values: Record<string, string | boolean | string[]>) {
  const form = doc.getForm();
  for (const [name, v] of Object.entries(values)) {
    const f = form.getFieldMaybe(name);
    if (!f) throw new DocEditError(`No form field named "${name}"`, 'NO_SUCH_FIELD');
    if (f instanceof PDFTextField) f.setText(String(v));
    else if (f instanceof PDFCheckBox) (v ? f.check() : f.uncheck());
    else if (f instanceof PDFRadioGroup) f.select(radioOption(f, String(v)));
    else if (f instanceof PDFDropdown) f.select(String(v));
    else if (f instanceof PDFOptionList) f.select(Array.isArray(v) ? v : [String(v)]);
    else throw new DocEditError(`Field "${name}" cannot be filled`, 'UNFILLABLE');
  }
  form.updateFieldAppearances();
}

/** A radio choice given either as its option name or as the on-state name of one of its buttons. */
function radioOption(f: PDFRadioGroup, v: string): string {
  const options = f.getOptions();
  if (options.includes(v)) return v;
  const widgets = f.acroField.getWidgets();
  const i = widgets.findIndex((w) => w.getOnValue()?.decodeText() === v);
  if (i >= 0 && options[i] !== undefined) return options[i]!;
  throw new DocEditError(`“${v}” is not a choice of ${f.getName()} (choices: ${options.join(', ')})`, 'BAD_VALUE');
}

async function watermark(page: PDFPage, o: Extract<DocEdit, { type: 'watermark' }>, font: PDFFont) {
  const f = displayFrame(page);
  const angle = o.angle ?? 45;
  // shrink so the text fits within the page diagonal
  let size = o.size ?? 60;
  const rad = (angle * Math.PI) / 180;
  const reach = Math.abs(Math.cos(rad)) * f.width + Math.abs(Math.sin(rad)) * f.height;
  while (size > 8 && font.widthOfTextAtSize(o.text, size) > reach * 0.85) size -= 2;
  const tw = font.widthOfTextAtSize(o.text, size), th = size * 0.7;
  // start point so the text box centre is the page centre (displayed coordinates)
  const X = f.width / 2 - (tw / 2) * Math.cos(rad) + (th / 2) * Math.sin(rad);
  const Y = f.height / 2 - (tw / 2) * Math.sin(rad) - (th / 2) * Math.cos(rad);
  drawDisplayedText(page, o.text, X, Y, size, font, o.color ?? [0.55, 0.55, 0.55], o.opacity ?? 0.3, angle);
}

/** An image centred on the page as displayed, turned with the page and by `angle`, at `scale` of the page width. */
function imageWatermark(page: PDFPage, img: Awaited<ReturnType<PDFDocument['embedPng']>>, o: Extract<DocEdit, { type: 'image-watermark' }>) {
  const f = displayFrame(page);
  const scale = Math.min(1, Math.max(0.05, Number.isFinite(o.scale) ? o.scale! : 0.5));
  let w = f.width * scale, h = (w * img.height) / img.width;
  if (h > f.height * 0.95) { h = f.height * 0.95; w = (h * img.width) / img.height; } // tall images: fit the height
  const rad = ((o.angle ?? 0) * Math.PI) / 180;
  // the image's lower-left corner such that its centre is the page centre, before rotation
  const X = f.width / 2 - ((w / 2) * Math.cos(rad) - (h / 2) * Math.sin(rad));
  const Y = f.height / 2 - ((w / 2) * Math.sin(rad) + (h / 2) * Math.cos(rad));
  const p = f.toUser(X, Y);
  page.drawImage(img, { x: p.x, y: p.y, width: w, height: h, opacity: Math.min(1, Math.max(0.02, o.opacity ?? 0.3)), rotate: degrees(f.rotation + (o.angle ?? 0)) });
}

/**
 * Invisible text (rendering mode 3) over the words of a scanned page: each word set at the height of its box and
 * squeezed or stretched to its width, along the direction its text runs, so searching, selecting and copying find it
 * where it is shown. Characters the standard font cannot encode use the embedded Unicode font.
 */
async function textLayer(page: PDFPage, words: OcrTextWord[], fonts: FontCache) {
  const clean = words.filter((w) => w.text.trim() && [w.rect.x, w.rect.y, w.rect.width, w.rect.height].every(Number.isFinite) && w.rect.width > 0 && w.rect.height > 0 && [0, 90, 180, 270].includes(w.angle));
  if (!clean.length) return;
  const font = await fonts.get(clean.map((w) => w.text).join(' '));
  const key = page.node.newFontDictionary(font.name, font.ref);
  const ops: PDFOperator[] = [pushGraphicsState(), beginText(), setTextRenderingMode(TextRenderingMode.Invisible)];
  for (const w of clean) {
    const { x, y, width, height } = w.rect;
    // the word's box measured along its text: run length, and height across it
    const turned = w.angle === 90 || w.angle === 270;
    const run = turned ? height : width, across = turned ? width : height;
    const size = across * 0.85;
    const natural = font.widthOfTextAtSize(w.text, size);
    // baseline a little above the box's lower edge (as the text runs), at its start
    const lift = across * 0.18;
    const [ox, oy] = w.angle === 0 ? [x, y + lift] : w.angle === 90 ? [x + width - lift, y] : w.angle === 180 ? [x + width, y + height - lift] : [x + lift, y + height];
    const r = (w.angle * Math.PI) / 180;
    ops.push(
      setFontAndSize(key, size),
      setCharacterSqueeze(natural > 0 ? Math.min(400, Math.max(10, (run / natural) * 100)) : 100),
      setTextMatrix(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), ox, oy),
      showText(font.encodeText(w.text)),
    );
  }
  ops.push(endText(), popGraphicsState());
  page.pushOperators(...ops);
}

/** Adds a form field with its widget on the page, turned with the page so it reads upright. Returns the name used. */
function addField(doc: PDFDocument, page: PDFPage, rect: Rect, f: NewFieldSpec): string {
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 4 || rect.height < 4) throw new DocEditError('A form field needs a box of at least 4 points.', 'BAD_FIELD');
  const form = doc.getForm();
  const base = f.name.replace(/[.\u0000-\u001f]/g, '_').trim().slice(0, 100) || (f.kind === 'checkbox' ? 'Check' : f.kind === 'radio' ? 'Option' : f.kind === 'text' ? 'Text' : 'Choice');
  const place = { x: rect.x, y: rect.y, width: rect.width, height: rect.height, rotate: degrees(displayFrame(page).rotation) };
  if (f.kind === 'radio') {
    // a radio button joins the group of its name, which is made the first time
    const value = (f.option ?? '').trim().slice(0, 100);
    if (!value) throw new DocEditError('A radio button needs a value.', 'BAD_FIELD');
    let group = form.getFieldMaybe(base);
    let name = base;
    if (group && !(group instanceof PDFRadioGroup)) { for (let n = 2; form.getFieldMaybe(name); n++) name = `${base} ${n}`; group = undefined; }
    const radio = (group as PDFRadioGroup | undefined) ?? form.createRadioGroup(name);
    if (radio.getOptions().includes(value)) throw new DocEditError(`The group “${name}” already has a button “${value}”.`, 'BAD_FIELD');
    radio.addOptionToPage(value, page, place);
    return name;
  }
  let name = base;
  for (let n = 2; form.getFieldMaybe(name); n++) name = `${base} ${n}`;
  if (f.kind === 'text') {
    const t = form.createTextField(name);
    if (f.multiline) t.enableMultiline();
    t.addToPage(page, place);
  } else if (f.kind === 'checkbox') {
    form.createCheckBox(name).addToPage(page, place);
  } else {
    const options = (f.options ?? []).map((o) => o.trim()).filter(Boolean).slice(0, 500);
    if (!options.length) throw new DocEditError('A list of choices needs at least one choice.', 'BAD_FIELD');
    if (f.kind === 'list') {
      const l = form.createOptionList(name);
      l.addOptions(options);
      if (f.multiselect) l.enableMultiselect();
      l.addToPage(page, place);
    } else {
      const d = form.createDropdown(name);
      d.addOptions(options);
      d.addToPage(page, place);
    }
  }
  return name;
}

/** The annotation on this page with that type and rectangle (to within half a point), and where it is in /Annots. */
function findAnnotation(doc: PDFDocument, page: PDFPage, m: AnnotationMatch): { dict: PDFDict; index: number; annots: PDFArray } {
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  let corner: { dict: PDFDict; index: number; annots: PDFArray } | undefined;
  for (let i = 0; i < (annots?.size() ?? 0); i++) {
    const a = doc.context.lookup(annots!.get(i));
    if (!(a instanceof PDFDict) || a.get(PDFName.of('Subtype'))?.toString() !== `/${m.subtype}`) continue;
    const r = a.lookupMaybe(PDFName.of('Rect'), PDFArray)?.asArray().map((v) => (v instanceof PDFNumber ? v.asNumber() : NaN));
    if (!r || r.length !== 4) continue;
    const [x1, y1, x2, y2] = [Math.min(r[0]!, r[2]!), Math.min(r[1]!, r[3]!), Math.max(r[0]!, r[2]!), Math.max(r[1]!, r[3]!)];
    const [mx1, my1, mx2, my2] = [Math.min(m.rect[0], m.rect[2]), Math.min(m.rect[1], m.rect[3]), Math.max(m.rect[0], m.rect[2]), Math.max(m.rect[1], m.rect[3])];
    if ([x1 - mx1, y1 - my1, x2 - mx2, y2 - my2].every((d) => Math.abs(d) <= 0.5)) return { dict: a, index: i, annots: annots! };
    // a sticky note is shown as a fixed-size icon at its top-left corner, and viewers report that icon's box: match the corner
    if (m.subtype === 'Text' && Math.abs(x1 - mx1) <= 0.5 && Math.abs(y2 - my2) <= 0.5) corner ??= { dict: a, index: i, annots: annots! };
  }
  if (corner) return corner;
  throw new DocEditError(`The ${m.subtype} annotation to change was not found on its page.`, 'NOT_FOUND');
}

/** Removes an annotation (never a form field's widget) and its pop-up note. */
function removeAnnotation(doc: PDFDocument, page: PDFPage, m: AnnotationMatch) {
  if (m.subtype === 'Widget' || m.subtype === 'Popup') throw new DocEditError('Form fields and pop-ups are not removed this way.', 'UNSUPPORTED');
  const { dict, annots } = findAnnotation(doc, page, m);
  const popup = dict.get(PDFName.of('Popup'));
  const keep: PDFObject[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const ref = annots.get(i);
    const d = doc.context.lookup(ref);
    if (d === dict || (popup && (ref === popup || d === doc.context.lookup(popup)))) continue;
    keep.push(ref);
  }
  if (keep.length) page.node.set(PDFName.of('Annots'), doc.context.obj(keep));
  else page.node.delete(PDFName.of('Annots'));
}

/** Changes an annotation's note text and colour, or a link's target. */
function updateAnnotation(doc: PDFDocument, page: PDFPage, e: Extract<DocEdit, { type: 'update-annotation' }>, pageCount: number) {
  const { dict } = findAnnotation(doc, page, e.match);
  if (e.contents !== undefined) {
    if (e.match.subtype === 'FreeText') throw new DocEditError('The text of a text box is part of its drawing; delete it and add a new one instead.', 'UNSUPPORTED');
    dict.set(PDFName.of('Contents'), PDFHexString.fromText(e.contents));
    dict.set(PDFName.of('M'), PDFString.fromDate(new Date()));
    dict.delete(PDFName.of('RC')); // rich text would otherwise win over the new plain text
  }
  if (e.color) dict.set(PDFName.of('C'), doc.context.obj(e.color.map((c) => Math.min(1, Math.max(0, c)))));
  if (e.target) {
    if (e.match.subtype !== 'Link') throw new DocEditError('Only links have a target.', 'UNSUPPORTED');
    dict.delete(PDFName.of('Dest'));
    if ('url' in e.target) {
      if (!/^(https?:|mailto:)/i.test(e.target.url)) throw new DocEditError('A link can go to a web or email address only.', 'BAD_LINK');
      dict.set(PDFName.of('A'), doc.context.obj({ S: 'URI', URI: PDFString.of(e.target.url) }));
    } else {
      const p = e.target.page;
      if (!Number.isInteger(p) || p < 0 || p >= pageCount) throw new PageRangeError(`Page ${p + 1} is outside 1-${pageCount}`);
      dict.delete(PDFName.of('A'));
      dict.set(PDFName.of('Dest'), doc.context.obj([doc.getPage(p).ref, PDFName.of('Fit')]));
    }
  }
}

/** Writes /PageLabels: ranges sorted by first page, the first one starting at page 1 (it is added when missing). */
export function writePageLabels(doc: PDFDocument, ranges: PageLabelRange[], pageCount: number) {
  const ctx = doc.context;
  if (!ranges.length) { doc.catalog.delete(PDFName.of('PageLabels')); return; }
  const seen = new Set<number>();
  const clean = ranges.map((r) => {
    if (!Number.isInteger(r.start) || r.start < 0 || r.start >= pageCount) throw new PageRangeError(`A page label range starts at page ${r.start + 1}, outside 1-${pageCount}`);
    if (seen.has(r.start)) throw new PageRangeError(`Two page label ranges start at page ${r.start + 1}`);
    seen.add(r.start);
    if (r.style !== null && !['D', 'R', 'r', 'A', 'a'].includes(r.style)) throw new DocEditError('Unknown page number style', 'BAD_LABELS');
    const first = r.first ?? 1;
    if (!Number.isInteger(first) || first < 1) throw new DocEditError('Page numbering must start at 1 or more', 'BAD_LABELS');
    return { ...r, first, prefix: (r.prefix ?? '').slice(0, 64) };
  }).sort((a, b) => a.start - b.start);
  if (clean[0]!.start !== 0) clean.unshift({ start: 0, style: 'D', first: 1, prefix: '' });
  const nums: PDFObject[] = [];
  for (const r of clean) {
    const d = ctx.obj({}) as PDFDict;
    if (r.style) d.set(PDFName.of('S'), PDFName.of(r.style));
    if (r.prefix) d.set(PDFName.of('P'), PDFHexString.fromText(r.prefix));
    if (r.first !== 1) d.set(PDFName.of('St'), ctx.obj(r.first));
    nums.push(ctx.obj(r.start), d);
  }
  doc.catalog.set(PDFName.of('PageLabels'), ctx.obj({ Nums: nums }));
}

/** The label a viewer shows for page `index` (0-based) under these ranges. */
export function pageLabelFor(index: number, ranges: PageLabelRange[]): string {
  const r = [...ranges].sort((a, b) => a.start - b.start).filter((x) => x.start <= index).pop();
  if (!r) return String(index + 1);
  const n = (r.first ?? 1) + index - r.start;
  const roman = (v: number) => { const t: Array<[number, string]> = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]; let s = ''; for (const [k, c] of t) while (v >= k) { s += c; v -= k; } return s; };
  const letters = (v: number) => String.fromCharCode(65 + ((v - 1) % 26)).repeat(Math.floor((v - 1) / 26) + 1);
  const body = r.style === 'D' ? String(n) : r.style === 'R' ? roman(n) : r.style === 'r' ? roman(n).toLowerCase() : r.style === 'A' ? letters(n) : r.style === 'a' ? letters(n).toLowerCase() : '';
  return (r.prefix ?? '') + body;
}

export function formatBates(n: number, b: NonNullable<Extract<DocEdit, { type: 'furniture' }>['bates']>): string {
  return `${b.prefix ?? ''}${String(n).padStart(b.digits ?? 6, '0')}${b.suffix ?? ''}`;
}

async function furniture(doc: PDFDocument, o: Extract<DocEdit, { type: 'furniture' }>, page: (i: number) => PDFPage, fonts: FontCache) {
  const size = o.size ?? 10, margin = o.margin ?? 28, color = o.color ?? [0, 0, 0];
  const total = doc.getPageCount();
  const sorted = [...new Set(o.pages)].sort((a, b) => a - b);
  for (const [k, i] of sorted.entries()) {
    const p = page(i);
    const f = displayFrame(p);
    for (const item of o.items) {
      const text = item.text
        .replaceAll('{page}', String((o.startPage ?? 1) + i))
        .replaceAll('{total}', String(total))
        .replaceAll('{date}', o.date ?? new Date().toISOString().slice(0, 10))
        .replaceAll('{bates}', o.bates ? formatBates((o.bates.start ?? 1) + k, o.bates) : '');
      if (!text) continue;
      const font = await fonts.get(text);
      const tw = font.widthOfTextAtSize(text, size);
      const X = item.position.endsWith('left') ? margin : item.position.endsWith('right') ? f.width - margin - tw : (f.width - tw) / 2;
      const Y = item.position.startsWith('top') ? f.height - margin - size * 0.75 : margin;
      drawDisplayedText(p, text, X, Y, size, font, color);
    }
  }
}

async function embedImage(doc: PDFDocument, image: ImageBytes) {
  assertImageSize(image.bytes);
  return image.format === 'png' ? doc.embedPng(image.bytes) : doc.embedJpg(image.bytes);
}

async function signature(doc: PDFDocument, page: PDFPage, s: Extract<DocEdit, { type: 'signature' }>, fonts: FontCache) {
  if (!s.image && !s.typedName) throw new DocEditError('A signature needs an image or a typed name', 'BAD_SIGNATURE');
  const captionH = s.caption ? 10 : 0;
  const box = { ...s.rect, y: s.rect.y + captionH, height: s.rect.height - captionH };
  if (s.image) drawImageFitted(page, await embedImage(doc, s.image), box);
  else if (s.typedName) {
    const font = isWinAnsi(s.typedName) ? await doc.embedFont(StandardFonts.TimesRomanItalic) : await fonts.get(s.typedName);
    let size = box.height * 0.7;
    while (size > 6 && font.widthOfTextAtSize(s.typedName, size) > box.width) size -= 1;
    page.drawText(s.typedName, { x: box.x, y: box.y + (box.height - size) / 2, size, font, color: rgb(0.05, 0.1, 0.45) });
  }
  if (s.caption) {
    const font = await fonts.get(s.caption);
    page.drawLine({ start: { x: s.rect.x, y: s.rect.y + captionH }, end: { x: s.rect.x + s.rect.width, y: s.rect.y + captionH }, thickness: 0.5, color: rgb(0.3, 0.3, 0.3) });
    page.drawText(s.caption, { x: s.rect.x, y: s.rect.y + 1, size: 7, font, color: rgb(0.3, 0.3, 0.3) });
  }
}

// ---------------------------------------------------------------- annotations (ISO 32000 12.5)

const op = (name: string, ...args: Array<number | PDFName>) => PDFOperator.of(name as never, args.map((a) => (typeof a === 'number' ? PDFNumber.of(a) : a)));
const pdfText = (s: string) => PDFHexString.fromText(s);
const pdfDate = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return PDFString.of(`D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`);
};

function union(rects: Rect[], pad = 0): [number, number, number, number] {
  const x0 = Math.min(...rects.map((r) => r.x)) - pad, y0 = Math.min(...rects.map((r) => r.y)) - pad;
  const x1 = Math.max(...rects.map((r) => r.x + r.width)) + pad, y1 = Math.max(...rects.map((r) => r.y + r.height)) + pad;
  return [x0, y0, x1, y1];
}

async function annotate(doc: PDFDocument, page: PDFPage, a: AnnotationSpec, author: string | undefined, fonts: FontCache) {
  const ctx = doc.context;
  const color = ('color' in a ? a.color : undefined) ?? (a.kind === 'highlight' ? [1, 0.85, 0.1] : a.kind === 'note' ? [1, 0.8, 0.2] : [0.85, 0.1, 0.1]);
  const [r, g, b] = color;
  const dict: Record<string, unknown> = {
    Type: 'Annot', F: 4, C: [r, g, b], M: pdfDate(new Date()), NM: pdfText(`docedit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`), P: page.ref,
  };
  if (author) dict.T = pdfText(author);
  let bbox: [number, number, number, number];
  let ops: PDFOperator[] = [];
  const resources: Record<string, unknown> = {};

  switch (a.kind) {
    case 'highlight': case 'underline': case 'strikeout': {
      if (!a.rects.length) throw new DocEditError('Nothing to mark', 'BAD_ANNOTATION');
      dict.Subtype = a.kind === 'highlight' ? 'Highlight' : a.kind === 'underline' ? 'Underline' : 'StrikeOut';
      // QuadPoints order per quad: upper-left, upper-right, lower-left, lower-right
      dict.QuadPoints = a.rects.flatMap((q) => [q.x, q.y + q.height, q.x + q.width, q.y + q.height, q.x, q.y, q.x + q.width, q.y]);
      if (a.note) dict.Contents = pdfText(a.note);
      bbox = union(a.rects, 1);
      if (a.kind === 'highlight') {
        const opacity = a.opacity ?? 1;
        dict.CA = opacity;
        resources.ExtGState = { GS0: { BM: 'Multiply', ca: opacity, CA: opacity } };
        ops = [setGraphicsState('GS0'), setFillingRgbColor(r, g, b)];
        for (const q of a.rects) ops.push(op('re', q.x, q.y, q.width, q.height));
        ops.push(fill());
      } else {
        ops = [setStrokingRgbColor(r, g, b)];
        for (const q of a.rects) {
          const w = Math.max(0.5, q.height / 14);
          const y = a.kind === 'underline' ? q.y + w : q.y + q.height * 0.48;
          ops.push(setLineWidth(w), moveTo(q.x, y), lineTo(q.x + q.width, y), stroke());
        }
      }
      break;
    }
    case 'note': {
      dict.Subtype = 'Text';
      dict.Contents = pdfText(a.text);
      dict.Name = 'Comment';
      dict.Open = false;
      const s = 20;
      bbox = [a.at.x, a.at.y - s, a.at.x + s, a.at.y];
      const [x, y] = [bbox[0], bbox[1]];
      // a small speech bubble
      ops = [setFillingRgbColor(r, g, b), setStrokingRgbColor(0.25, 0.25, 0.25), setLineWidth(1),
        moveTo(x + 2, y + 6), lineTo(x + 18, y + 6), lineTo(x + 18, y + 18), lineTo(x + 2, y + 18), closePath(), op('B'),
        moveTo(x + 5, y + 6), lineTo(x + 4, y + 1), lineTo(x + 10, y + 6), op('B'),
        setStrokingRgbColor(0.25, 0.25, 0.25), moveTo(x + 5, y + 14), lineTo(x + 15, y + 14), moveTo(x + 5, y + 10), lineTo(x + 13, y + 10), stroke()];
      break;
    }
    case 'freetext': {
      dict.Subtype = 'FreeText';
      dict.Contents = pdfText(a.text);
      const size = a.size ?? 12;
      dict.DA = PDFString.of(`/Helv ${size} Tf ${r} ${g} ${b} rg`);
      bbox = [a.rect.x, a.rect.y, a.rect.x + a.rect.width, a.rect.y + a.rect.height];
      const font = await fonts.get(a.text);
      resources.Font = { F1: font.ref };
      const lines = wrapText(a.text, font, size, a.rect.width - 4);
      ops = [beginText(), setFillingRgbColor(r, g, b), setFontAndSize('F1', size)];
      let ty = a.rect.y + a.rect.height - size - 2;
      for (const line of lines) {
        if (ty < a.rect.y) break;
        ops.push(op('Tm', 1, 0, 0, 1, a.rect.x + 2, ty), showText(font.encodeText(line)));
        ty -= size * 1.2;
      }
      ops.push(endText());
      break;
    }
    case 'square': case 'circle': {
      dict.Subtype = a.kind === 'square' ? 'Square' : 'Circle';
      if (a.note) dict.Contents = pdfText(a.note);
      const w = a.width ?? 2;
      dict.BS = { W: w, S: 'S' };
      bbox = [a.rect.x, a.rect.y, a.rect.x + a.rect.width, a.rect.y + a.rect.height];
      const { x, y, width, height } = { x: a.rect.x + w / 2, y: a.rect.y + w / 2, width: a.rect.width - w, height: a.rect.height - w };
      ops = [setStrokingRgbColor(r, g, b), setLineWidth(w)];
      if (a.kind === 'square') ops.push(op('re', x, y, width, height), stroke());
      else ops.push(...ellipse(x, y, width, height), stroke());
      break;
    }
    case 'stamp': {
      const label = a.label.trim().slice(0, 40);
      if (!label) throw new DocEditError('A stamp needs a word', 'BAD_ANNOTATION');
      dict.Subtype = 'Stamp';
      // the standard stamp names where the word is one of them, otherwise the word itself
      const STANDARD: Record<string, string> = { APPROVED: 'Approved', 'NOT APPROVED': 'NotApproved', DRAFT: 'Draft', FINAL: 'Final', CONFIDENTIAL: 'Confidential', 'FOR COMMENT': 'ForComment', EXPIRED: 'Expired', 'AS IS': 'AsIs', SOLD: 'Sold', 'TOP SECRET': 'TopSecret', DEPARTMENTAL: 'Departmental', EXPERIMENTAL: 'Experimental' };
      dict.Name = PDFName.of(STANDARD[label.toUpperCase()] ?? (label.replace(/[^A-Za-z0-9]/g, '') || 'Stamp'));
      dict.Contents = pdfText(a.note ?? label);
      bbox = [a.rect.x, a.rect.y, a.rect.x + a.rect.width, a.rect.y + a.rect.height];
      const font = await fonts.get(label, true);
      resources.Font = { F1: font.ref };
      const { x, y, width, height } = a.rect;
      const bw = Math.max(1.5, Math.min(width, height) * 0.06);
      let size = height * 0.55;
      while (size > 4 && font.widthOfTextAtSize(label, size) > width - bw * 6) size -= 0.5;
      const tw = font.widthOfTextAtSize(label, size);
      ops = [setStrokingRgbColor(r, g, b), setLineWidth(bw), ...roundedRect(x + bw / 2, y + bw / 2, width - bw, height - bw, Math.min(width, height) * 0.15), stroke(),
        beginText(), setFillingRgbColor(r, g, b), setFontAndSize('F1', size), op('Tm', 1, 0, 0, 1, x + (width - tw) / 2, y + (height - size * 0.72) / 2), showText(font.encodeText(label)), endText()];
      break;
    }
    case 'reply': {
      if (!a.text.trim()) throw new DocEditError('A reply needs text', 'BAD_ANNOTATION');
      const parent = findAnnotation(doc, page, a.inReplyTo);
      const parentRef = parent.annots.get(parent.index);
      if (!(parentRef instanceof PDFRef)) throw new DocEditError('That comment cannot be replied to.', 'UNSUPPORTED');
      dict.Subtype = 'Text';
      dict.IRT = parentRef;
      dict.RT = PDFName.of('R');
      dict.Contents = pdfText(a.text.trim());
      dict.Name = 'Comment';
      dict.Open = false;
      // placed with the comment it answers; viewers show it in that comment's thread
      const [px1, , , py2] = a.inReplyTo.rect;
      bbox = [Math.min(px1, a.inReplyTo.rect[2]), Math.max(py2, a.inReplyTo.rect[1]) - 20, Math.min(px1, a.inReplyTo.rect[2]) + 20, Math.max(py2, a.inReplyTo.rect[1])];
      ops = [];
      break;
    }
    case 'ink': {
      const pts = a.paths.flat();
      if (!pts.length) throw new DocEditError('Nothing drawn', 'BAD_ANNOTATION');
      dict.Subtype = 'Ink';
      if (a.note) dict.Contents = pdfText(a.note);
      const w = a.width ?? 2;
      dict.BS = { W: w, S: 'S' };
      dict.InkList = a.paths.map((path) => path.flatMap((p) => [p.x, p.y]));
      bbox = union(pts.map((p) => ({ x: p.x, y: p.y, width: 0, height: 0 })), w);
      ops = [setStrokingRgbColor(r, g, b), setLineWidth(w), op('J', 1), op('j', 1)];
      for (const path of a.paths) {
        if (!path.length) continue;
        ops.push(moveTo(path[0]!.x, path[0]!.y));
        for (const p of path.slice(1)) ops.push(lineTo(p.x, p.y));
        if (path.length === 1) ops.push(lineTo(path[0]!.x + 0.01, path[0]!.y));
      }
      ops.push(stroke());
      break;
    }
  }

  dict.Rect = bbox;
  const ap = ctx.formXObject([pushGraphicsState(), ...ops, popGraphicsState()], { BBox: bbox, Resources: resources as never });
  dict.AP = { N: ctx.register(ap) };
  const ref = ctx.register(ctx.obj(dict as never));
  addAnnot(page, ref);
}

function addAnnot(page: PDFPage, ref: PDFRef) {
  const existing = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (existing) existing.push(ref);
  else page.node.set(PDFName.of('Annots'), page.doc.context.obj([ref]));
}

/** A rectangle with rounded corners (quarter circles of radius r, as Bezier arcs). */
function roundedRect(x: number, y: number, w: number, h: number, r: number): PDFOperator[] {
  const k = 0.5522848 * r;
  return [
    moveTo(x + r, y), lineTo(x + w - r, y), appendBezierCurve(x + w - r + k, y, x + w, y + r - k, x + w, y + r),
    lineTo(x + w, y + h - r), appendBezierCurve(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h),
    lineTo(x + r, y + h), appendBezierCurve(x + r - k, y + h, x, y + h - r + k, x, y + h - r),
    lineTo(x, y + r), appendBezierCurve(x, y + r - k, x + r - k, y, x + r, y), closePath(),
  ];
}

/** Four Bezier arcs approximating an ellipse inscribed in the rectangle. */
function ellipse(x: number, y: number, w: number, h: number): PDFOperator[] {
  const k = 0.5522848, rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry;
  return [
    moveTo(cx + rx, cy),
    appendBezierCurve(cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry),
    appendBezierCurve(cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy),
    appendBezierCurve(cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry),
    appendBezierCurve(cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy),
    closePath(),
  ];
}

export function wrapText(text: string, font: PDFFont, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of text.replace(/\r\n?/g, '\n').split('\n')) {
    let line = '';
    for (const word of para.split(/(?<=\s)/)) {
      if (font.widthOfTextAtSize(line + word, size) <= width || !line) line += word;
      else { out.push(line.trimEnd()); line = word.trimStart(); }
    }
    out.push(line.trimEnd());
  }
  return out;
}

// ---------------------------------------------------------------- outline and links

/** Replace the document outline (bookmarks) with the given tree. An empty list removes it. */
function writeOutline(doc: PDFDocument, entries: OutlineEntry[]) {
  const ctx = doc.context;
  const n = doc.getPageCount();
  if (!entries.length) { doc.catalog.delete(PDFName.of('Outlines')); return; }
  const root = ctx.nextRef();
  const count = (list: OutlineEntry[]): number => list.reduce((s, e) => s + 1 + count(e.children ?? []), 0);
  const build = (list: OutlineEntry[], parent: PDFRef): { first: PDFRef; last: PDFRef } => {
    const refs = list.map(() => ctx.nextRef());
    list.forEach((e, i) => {
      if (!Number.isInteger(e.page) || e.page < 0 || e.page >= n) throw new PageRangeError(`Bookmark “${e.title}” points to page ${e.page + 1}, outside 1-${n}`);
      const d: Record<string, unknown> = {
        Title: pdfText(e.title), Parent: parent,
        Dest: [doc.getPage(e.page).ref, PDFName.of('XYZ'), null, null, null],
      };
      if (i > 0) d.Prev = refs[i - 1];
      if (i < list.length - 1) d.Next = refs[i + 1];
      if (e.children?.length) {
        const kids = build(e.children, refs[i]!);
        d.First = kids.first; d.Last = kids.last; d.Count = -count(e.children); // closed by default
      }
      ctx.assign(refs[i]!, ctx.obj(d as never) as never);
    });
    return { first: refs[0]!, last: refs.at(-1)! };
  };
  const top = build(entries, root);
  ctx.assign(root, ctx.obj({ Type: 'Outlines', First: top.first, Last: top.last, Count: count(entries) }) as never);
  doc.catalog.set(PDFName.of('Outlines'), root);
}

function addLink(doc: PDFDocument, page: PDFPage, rect: Rect, target: { page: number } | { url: string }, n: number) {
  const ctx = doc.context;
  const d: Record<string, unknown> = { Type: 'Annot', Subtype: 'Link', Rect: [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height], Border: [0, 0, 0], F: 4, P: page.ref };
  if ('url' in target) {
    const u = new URL(target.url); // throws on malformed addresses
    if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) throw new DocEditError('Links may only point to web or email addresses', 'BAD_LINK');
    d.A = ctx.obj({ S: 'URI', URI: PDFString.of(u.href) });
  } else {
    if (!Number.isInteger(target.page) || target.page < 0 || target.page >= n) throw new PageRangeError(`Link target page ${target.page + 1} is outside 1-${n}`);
    d.Dest = [doc.getPage(target.page).ref, PDFName.of('XYZ'), null, null, null];
  }
  addAnnot(page, ctx.register(ctx.obj(d as never)));
}

