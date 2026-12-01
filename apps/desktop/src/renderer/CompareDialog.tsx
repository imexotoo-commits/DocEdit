import { useEffect, useRef, useState } from 'react';
import { compareReport, countChanges, diffWords, type PageComparison } from './compare.js';
import { loadSource, type LoadedSource } from './pdf.js';

/** Pages are drawn this wide (CSS pixels) to compare how they look. */
const VISUAL_WIDTH = 400;

async function pageText(src: LoadedSource, i: number): Promise<string> {
  const tc = await (await src.doc.getPage(i + 1)).getTextContent();
  return tc.items.map((t) => ('str' in t ? t.str + (t.hasEOL ? '\n' : ' ') : '')).join('');
}

/** The page drawn at a fixed width, as RGBA pixels. */
async function pagePixels(src: LoadedSource, i: number): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  const page = await src.doc.getPage(i + 1);
  const unit = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: VISUAL_WIDTH / unit.width });
  const c = document.createElement('canvas');
  c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
  const ctx = c.getContext('2d', { alpha: false, willReadFrequently: true })!;
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvas: null, canvasContext: ctx, viewport: vp, intent: 'print' }).promise;
  const img = ctx.getImageData(0, 0, c.width, c.height);
  c.width = 0; c.height = 0;
  return { data: img.data, width: img.width, height: img.height };
}

/** Share of pixels that differ clearly between two drawings (a different size counts every non-overlapping pixel). */
function pixelDifference(a: { data: Uint8ClampedArray; width: number; height: number }, b: typeof a): number {
  const w = Math.max(a.width, b.width), h = Math.max(a.height, b.height);
  let diff = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inA = x < a.width && y < a.height, inB = x < b.width && y < b.height;
    if (!inA || !inB) { diff++; continue; }
    const oa = (y * a.width + x) * 4, ob = (y * b.width + x) * 4;
    if (Math.abs(a.data[oa]! - b.data[ob]!) + Math.abs(a.data[oa + 1]! - b.data[ob + 1]!) + Math.abs(a.data[oa + 2]! - b.data[ob + 2]!) > 96) diff++;
  }
  return diff / (w * h);
}

/** Compare with another version: text changes and visual changes, page by page, with a report to save. */
export function CompareDialog({ current, title, onGoToPage, onClose }: {
  current: LoadedSource; title: string; onGoToPage(index: number): void; onClose(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const [other, setOther] = useState<{ name: string; src: LoadedSource } | null>(null);
  const [results, setResults] = useState<PageComparison[] | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<number | null>(null);
  const cancel = useRef(false);
  useEffect(() => () => { void other?.src.doc.loadingTask.destroy(); }, [other]);

  async function choose() {
    setError('');
    try {
      const files = await window.docedit.openDialog(false);
      const f = files?.[0];
      if (!f) return;
      const src = await loadSource(f.bytes, f.name);
      setOther({ name: f.name, src });
      void run(src);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  async function run(b: LoadedSource) {
    cancel.current = false;
    setResults(null);
    const n = Math.max(current.pages.length, b.pages.length);
    const out: PageComparison[] = [];
    try {
      for (let i = 0; i < n && !cancel.current; i++) {
        setStatus(`Comparing page ${i + 1} of ${n}…`);
        const inA = i < current.pages.length, inB = i < b.pages.length;
        const ops = diffWords(inA ? await pageText(current, i) : '', inB ? await pageText(b, i) : '');
        const visual = inA && inB ? pixelDifference(await pagePixels(current, i), await pagePixels(b, i)) : null;
        out.push({ left: inA ? i + 1 : null, right: inB ? i + 1 : null, ...countChanges(ops), visual, ops });
      }
      setResults(out);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setStatus(null); }
  }

  const differing = (results ?? []).filter((p) => p.added || p.removed || (p.visual ?? 0) > 0.002 || p.left === null || p.right === null);
  async function saveReport() {
    if (!results || !other) return;
    const text = compareReport(title, other.name, results);
    const res = await window.docedit.saveExport({ kind: 'txt', files: [{ name: `${title.replace(/\.pdf$/i, '')} compared.txt`, bytes: new TextEncoder().encode(text) }] });
    if (!res.ok && !res.cancelled) setError(res.message);
  }

  return (
    <dialog ref={ref} className="modal xwide compare-dialog" aria-labelledby="compare-title" onCancel={(e) => { e.preventDefault(); cancel.current = true; onClose(); }}>
      <h2 id="compare-title">Compare with another version</h2>
      <p className="muted small">Compares “{title}” as it was opened with another PDF, page by page: the words that changed, and how much of each page looks different.</p>
      <div className="row">
        <button onClick={() => void choose()} disabled={!!status}>{other ? 'Choose another file…' : 'Choose the other version…'}</button>
        {other && <span className="small">Compared with: <strong>{other.name}</strong></span>}
      </div>
      {status && <p className="small" role="status">{status} <button onClick={() => { cancel.current = true; }}>Stop</button></p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {results && (
        <>
          <p className="small"><strong>{differing.length ? `${differing.length} of ${results.length} page${results.length === 1 ? '' : 's'} differ.` : 'No differences found.'}</strong></p>
          <ul className="compare-list">
            {differing.map((p) => {
              const k = (p.left ?? p.right)!;
              return (
                <li key={k}>
                  <div className="row">
                    <button className="link" onClick={() => setOpen(open === k ? null : k)} aria-expanded={open === k}>
                      {p.left === null ? `Page ${p.right} (only in the other file)` : p.right === null ? `Page ${p.left} (only in this document)` : `Page ${p.left}`}
                    </button>
                    <span className="small muted">{p.added} added · {p.removed} removed{p.visual !== null ? ` · ${(p.visual * 100).toFixed(1)}% looks different` : ''}</span>
                    {p.left !== null && <button onClick={() => { onGoToPage(p.left! - 1); }}>Go to page</button>}
                  </div>
                  {open === k && (
                    <p className="compare-diff">
                      {p.ops.map((o, i) => (o.kind === 'same'
                        ? <span key={i}>{o.words.length > 24 ? `${o.words.slice(0, 8).join(' ')} … ${o.words.slice(-8).join(' ')}` : o.words.join(' ')} </span>
                        : <span key={i} className={o.kind === 'added' ? 'diff-added' : 'diff-removed'}>{o.words.join(' ')} </span>))}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div className="modal-buttons">
        {results && <button onClick={() => void saveReport()}>Save report…</button>}
        <button className="primary" onClick={() => { cancel.current = true; onClose(); }}>Close</button>
      </div>
    </dialog>
  );
}
