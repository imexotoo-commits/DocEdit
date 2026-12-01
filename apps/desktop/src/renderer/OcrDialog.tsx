import { useEffect, useRef, useState } from 'react';
import type { OcrTextWord } from '@docedit/core';
import type { PageItem } from './model.js';
import type { LoadedSource } from './pdf.js';

/** Pages are rendered at this resolution for recognition, capped so a very large page stays within memory. */
const OCR_DPI = 300;
const MAX_PIXELS = 36_000_000;

export interface OcrPageResult { pageId: string; words: OcrTextWord[] }

/**
 * Make Searchable: recognises the text of scanned pages and adds it as an invisible layer (when the document is saved),
 * so the words can be searched, selected and copied. Pages are rendered here with pdf.js, recognised in the document
 * worker, and each word's box is turned back into page coordinates with pdf.js's own viewport, so rotated and cropped
 * pages line up. Pages that already have text are skipped unless chosen.
 */
export function OcrDialog({ pages, loaded, current, onDone, onClose }: {
  pages: PageItem[]; loaded: LoadedSource[]; current: number;
  onDone(results: OcrPageResult[]): void; onClose(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const [scope, setScope] = useState<'no-text' | 'all' | 'current'>('no-text');
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState('');
  const cancel = useRef(false);

  /** whether a page already has text (then it is skipped unless all pages were asked for) */
  async function hasText(item: Extract<PageItem, { kind: 'page' }>): Promise<boolean> {
    const tc = await (await loaded[item.source]!.doc.getPage(item.page + 1)).getTextContent();
    return tc.items.some((t) => 'str' in t && t.str.trim().length > 0);
  }

  async function recognise(item: Extract<PageItem, { kind: 'page' }>): Promise<OcrTextWord[]> {
    const page = await loaded[item.source]!.doc.getPage(item.page + 1);
    const rotation = ((page.rotate % 360) + 360) % 360 as 0 | 90 | 180 | 270;
    // upright as the page is shown in the file, so the text reads left to right for the engine
    let scale = OCR_DPI / 72;
    const unit = page.getViewport({ scale: 1, rotation });
    if (unit.width * unit.height * scale * scale > MAX_PIXELS) scale = Math.sqrt(MAX_PIXELS / (unit.width * unit.height));
    const vp = page.getViewport({ scale, rotation });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
    try {
      const ctx = canvas.getContext('2d', { alpha: false })!;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas: null, canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
      const blob = await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('The page could not be prepared.'))), 'image/png'));
      const words = await window.docedit.ocrImage(new Uint8Array(await blob.arrayBuffer()));
      return words.map((w) => {
        const [x1, y1] = vp.convertToPdfPoint(w.left, w.top) as [number, number];
        const [x2, y2] = vp.convertToPdfPoint(w.left + w.width, w.top + w.height) as [number, number];
        return { text: w.text, rect: { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }, angle: rotation };
      });
    } finally { canvas.width = 0; canvas.height = 0; }
  }

  async function start() {
    setError('');
    cancel.current = false;
    const chosen = (scope === 'current' ? [pages[current]] : pages).filter((p): p is Extract<PageItem, { kind: 'page' }> => p?.kind === 'page');
    const results: OcrPageResult[] = [];
    let skipped = 0, failed = 0;
    try {
      for (const [k, item] of chosen.entries()) {
        if (cancel.current) break;
        setRunning(`Checking page ${pages.indexOf(item) + 1}…`);
        if (scope === 'no-text' && await hasText(item)) { skipped++; continue; }
        setRunning(`Recognising page ${pages.indexOf(item) + 1} (${k + 1} of ${chosen.length})…`);
        try {
          const words = await recognise(item);
          if (words.length) results.push({ pageId: item.id, words });
        } catch (e) { failed++; setError(`Page ${pages.indexOf(item) + 1}: ${e instanceof Error ? e.message : String(e)}`); }
      }
    } finally { setRunning(null); }
    if (cancel.current && !results.length) return;
    if (!results.length) {
      setError(skipped && !failed ? 'All the chosen pages already have text. Choose "All pages" to recognise them anyway.' : failed ? `No text could be recognised (${failed} page${failed === 1 ? '' : 's'} failed).` : 'No text was found on the chosen pages.');
      return;
    }
    onDone(results);
    onClose();
  }

  return (
    <dialog ref={ref} className="modal" aria-labelledby="ocr-title" onCancel={(e) => { e.preventDefault(); if (running) cancel.current = true; else onClose(); }}>
      <h2 id="ocr-title">Make searchable</h2>
      <p className="muted small">Recognises the text of scanned pages and adds it as invisible text over the page, so you can search, select and copy it. The page itself looks the same. This happens on your computer; nothing is uploaded.</p>
      <fieldset disabled={!!running}>
        <legend>Pages</legend>
        <label><input type="radio" checked={scope === 'no-text'} onChange={() => setScope('no-text')} /> Pages without text (scans)</label>
        <label><input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} /> All pages</label>
        <label><input type="radio" checked={scope === 'current'} onChange={() => setScope('current')} /> This page only (page {current + 1})</label>
      </fieldset>
      <p className="small">Language: English</p>
      {running && <p className="small" role="status">{running}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-buttons">
        {running ? <button onClick={() => { cancel.current = true; }}>Stop</button> : <button onClick={onClose}>Cancel</button>}
        <button className="primary" onClick={() => void start()} disabled={!!running}>Recognise text</button>
      </div>
    </dialog>
  );
}
