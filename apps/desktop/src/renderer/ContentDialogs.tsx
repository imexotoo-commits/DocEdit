import { pageLabelFor, type PageLabelStyle } from '@docedit/core';
import { useEffect, useRef, useState } from 'react';
import type { Corner } from '@docedit/core';
import type { PageItem } from './model.js';
import { toSlots } from './model.js';
import { newId } from './model.js';
import { resolveEdits, type PageScope, type PendingEdit, type Base64Image, type PageLabelSpec } from './edits.js';
import { loadSource, type LoadedSource } from './pdf.js';
import { PageCanvas } from './PageCanvas.js';
import { parsePageRange } from '@docedit/core/page-range';

function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return ref;
}

// ---------------------------------------------------------------- document properties

export interface Meta { title: string; author: string; subject: string; keywords: string }

export function PropertiesDialog({ current, onApply, onClose }: { current: Meta; onApply(m: Meta): void; onClose(): void }) {
  const ref = useModal();
  const [m, setM] = useState<Meta>(current);
  const row = (k: keyof Meta, label: string, hint?: string) => (
    <label className="stack">{label}
      <input type="text" value={m[k]} onChange={(e) => setM({ ...m, [k]: e.target.value })} placeholder={hint} />
    </label>
  );
  const changed = (Object.keys(m) as Array<keyof Meta>).filter((k) => m[k] !== current[k]);
  return (
    <dialog ref={ref} className="modal wide" aria-labelledby="props-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2 id="props-title">Document properties</h2>
      <fieldset>
        {row('title', 'Title')}{row('author', 'Author')}{row('subject', 'Subject')}{row('keywords', 'Keywords', 'separated by commas')}
      </fieldset>
      <div className="callout">
        <p><strong>Will be saved:</strong></p>
        {changed.length === 0 ? <p className="muted">No changes.</p> : (
          <table className="kv"><tbody>{changed.map((k) => (
            <tr key={k}><th>{k}</th><td>{m[k] ? `“${m[k]}”` : <em>(removed)</em>}</td></tr>
          ))}</tbody></table>
        )}
        <p className="muted">The modification date is set to the time of saving.</p>
      </div>
      <div className="modal-buttons">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" disabled={!changed.length} onClick={() => { onApply(m); onClose(); }}>Apply</button>
      </div>
    </dialog>
  );
}

// ---------------------------------------------------------------- headers, footers, watermark, Bates

const CORNERS: Corner[] = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
const CORNER_LABEL: Record<Corner, string> = { 'top-left': 'Header left', 'top-center': 'Header centre', 'top-right': 'Header right', 'bottom-left': 'Footer left', 'bottom-center': 'Footer centre', 'bottom-right': 'Footer right' };

interface FurnitureProps {
  pages: PageItem[];
  sources: Uint8Array[];
  selection: Set<string>;
  onApply(edits: PendingEdit[]): void;
  onClose(): void;
}

export function FurnitureDialog({ pages, sources, selection, onApply, onClose }: FurnitureProps) {
  const ref = useModal();
  const [scopeKind, setScopeKind] = useState<'all' | 'selected' | 'range'>('all');
  const [range, setRange] = useState('');
  const [wmText, setWmText] = useState('');
  const [wmOpacity, setWmOpacity] = useState(25);
  const [wmAngle, setWmAngle] = useState(45);
  const [wmImage, setWmImage] = useState<{ name: string; image: Base64Image } | null>(null);
  const [wmScale, setWmScale] = useState(50);
  const [texts, setTexts] = useState<Record<Corner, string>>({ 'top-left': '', 'top-center': '', 'top-right': '', 'bottom-left': '', 'bottom-center': 'Page {page} of {total}', 'bottom-right': '' });
  const [size, setSize] = useState(10);
  const [margin, setMargin] = useState(28);
  const [startPage, setStartPage] = useState(1);
  const [bates, setBates] = useState({ prefix: '', start: 1, digits: 6, suffix: '' });
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ src: LoadedSource; count: number } | null>(null);
  const [previewError, setPreviewError] = useState('');
  const usesBates = Object.values(texts).some((t) => t.includes('{bates}'));

  function scope(): PageScope {
    if (scopeKind === 'all') return 'all';
    if (scopeKind === 'selected') return pages.filter((p) => selection.has(p.id)).map((p) => p.id);
    return parsePageRange(range, pages.length, { unique: true }).map((i) => pages[i]!.id);
  }

  function build(): PendingEdit[] {
    const s = scope();
    if (Array.isArray(s) && !s.length) throw new Error('No pages chosen.');
    const out: PendingEdit[] = [];
    if (wmText.trim()) out.push({ id: newId(), type: 'watermark', pages: s, text: wmText.trim(), opacity: wmOpacity / 100, angle: wmAngle });
    if (wmImage) out.push({ id: newId(), type: 'image-watermark', pages: s, image: wmImage.image, scale: wmScale / 100, opacity: wmOpacity / 100, angle: wmText.trim() ? 0 : wmAngle });
    const items = CORNERS.filter((c) => texts[c].trim()).map((c) => ({ position: c, text: texts[c].trim() }));
    if (items.length) out.push({ id: newId(), type: 'furniture', pages: s, items, size, margin, startPage, bates: usesBates ? bates : undefined });
    return out;
  }

  // live preview: the first pages of the document with these settings, produced by the real code
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      try {
        const edits = build();
        const n = Math.min(4, pages.length);
        const first = pages.slice(0, n);
        const total = String(pages.length);
        // the preview has only n pages: write the real total into the text
        const fixed = edits.map((e) => (e.type === 'furniture' ? { ...e, items: e.items.map((it) => ({ ...it, text: it.text.replaceAll('{total}', total) })) } : e));
        const res = await window.docedit.previewEdits({ sources, slots: toSlots(first), edits: resolveEdits(first, fixed, null) });
        if (!live) return;
        if (!res.ok) { setPreviewError(res.message); return; }
        const src = await loadSource(res.bytes, 'preview');
        if (!live) { void src.doc.loadingTask.destroy(); return; }
        setPreview((old) => { void old?.src.doc.loadingTask.destroy(); return { src, count: n }; });
        setPreviewError('');
      } catch (e) { if (live) setPreviewError(e instanceof Error ? e.message : String(e)); }
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [wmText, wmOpacity, wmAngle, wmImage, wmScale, texts, size, margin, startPage, bates, scopeKind, range]); // eslint-disable-line react-hooks/exhaustive-deps

  async function chooseImage() {
    try {
      const files = await window.docedit.pickFiles('images');
      if (!files?.[0]) return;
      setWmImage({ name: files[0].name, image: await window.docedit.readImage(files[0].path) });
      setError('');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  useEffect(() => () => { void preview?.src.doc.loadingTask.destroy(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function apply() {
    try {
      const edits = build();
      if (!edits.length) { setError('Enter a watermark text, choose a watermark image, or fill in a header or footer.'); return; }
      onApply(edits);
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  return (
    <dialog ref={ref} className="modal xwide" aria-labelledby="furn-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2 id="furn-title">Headers, footers and watermark</h2>
      <div className="split-pane">
        <div>
          <fieldset>
            <legend>Apply to</legend>
            <label><input type="radio" checked={scopeKind === 'all'} onChange={() => setScopeKind('all')} /> All pages</label>
            <label><input type="radio" checked={scopeKind === 'selected'} onChange={() => setScopeKind('selected')} /> Selected pages ({selection.size})</label>
            <label className="inline"><input type="radio" checked={scopeKind === 'range'} onChange={() => setScopeKind('range')} /> Pages
              <input type="text" value={range} placeholder="e.g. 2-" onFocus={() => setScopeKind('range')} onChange={(e) => setRange(e.target.value)} /></label>
          </fieldset>
          <fieldset>
            <legend>Headers and footers</legend>
            <p className="muted small">Use {'{page}'}, {'{total}'}, {'{date}'} and {'{bates}'} in the text.</p>
            <div className="grid3">
              {CORNERS.map((c) => (
                <label key={c} className="stack small">{CORNER_LABEL[c]}
                  <input type="text" value={texts[c]} onChange={(e) => setTexts({ ...texts, [c]: e.target.value })} />
                </label>
              ))}
            </div>
            <div className="row">
              <label>Size <input type="number" min={6} max={36} value={size} onChange={(e) => setSize(Number(e.target.value) || 10)} /></label>
              <label>Margin (pt) <input type="number" min={6} max={144} value={margin} onChange={(e) => setMargin(Number(e.target.value) || 28)} /></label>
              <label>First page number <input type="number" value={startPage} onChange={(e) => setStartPage(parseInt(e.target.value, 10) || 1)} /></label>
            </div>
          </fieldset>
          {usesBates && (
            <fieldset>
              <legend>Bates numbering</legend>
              <div className="row">
                <label>Prefix <input type="text" value={bates.prefix} onChange={(e) => setBates({ ...bates, prefix: e.target.value })} style={{ width: 90 }} /></label>
                <label>Start <input type="number" min={0} value={bates.start} onChange={(e) => setBates({ ...bates, start: parseInt(e.target.value, 10) || 0 })} /></label>
                <label>Digits <input type="number" min={1} max={12} value={bates.digits} onChange={(e) => setBates({ ...bates, digits: Math.min(12, Math.max(1, parseInt(e.target.value, 10) || 6)) })} /></label>
                <label>Suffix <input type="text" value={bates.suffix} onChange={(e) => setBates({ ...bates, suffix: e.target.value })} style={{ width: 70 }} /></label>
              </div>
              <p className="muted small">Numbers count up over the chosen pages in document order.</p>
            </fieldset>
          )}
          <fieldset>
            <legend>Watermark</legend>
            <label className="stack">Text <input type="text" value={wmText} placeholder="e.g. DRAFT" onChange={(e) => setWmText(e.target.value)} /></label>
            <div className="row">
              <span className="small">Image</span>
              {wmImage ? <><span className="small muted">{wmImage.name}</span><button onClick={() => setWmImage(null)}>Remove</button></> : <button onClick={() => void chooseImage()}>Choose image…</button>}
              {wmImage && <label>Size <input type="range" min={10} max={100} value={wmScale} onChange={(e) => setWmScale(Number(e.target.value))} /> {wmScale}% of the page width</label>}
            </div>
            <div className="row">
              <label>Opacity <input type="range" min={5} max={100} value={wmOpacity} onChange={(e) => setWmOpacity(Number(e.target.value))} /> {wmOpacity}%</label>
              <label>Angle <input type="number" min={-90} max={90} value={wmAngle} onChange={(e) => setWmAngle(Number(e.target.value))} />°</label>
            </div>
          </fieldset>
        </div>
        <div className="preview-pane" aria-label="Preview">
          <div className="muted small">Preview of the first pages</div>
          {previewError && <p className="form-error">{previewError}</p>}
          <div className="preview-grid">
            {preview && Array.from({ length: preview.count }, (_, i) => {
              const g = preview.src.pages[i]!;
              const scale = 150 / Math.max(g.width, g.height);
              return <PageCanvas key={`${i}-${preview.src.doc.fingerprints[0]}`} doc={preview.src.doc} pageIndex={i} rotation={g.rotate} scale={scale} width={Math.round(g.width * scale)} height={Math.round(g.height * scale)} />;
            })}
          </div>
        </div>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-buttons">
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={apply}>Apply</button>
      </div>
    </dialog>
  );
}

const STYLE_NAMES: Array<[PageLabelStyle, string]> = [['D', '1, 2, 3'], ['r', 'i, ii, iii'], ['R', 'I, II, III'], ['a', 'a, b, c'], ['A', 'A, B, C'], [null, 'No number (prefix only)']];

/** Page numbering: ranges that each start at a page, with a style, a prefix and a first number. */
export function PageLabelsDialog({ pages, current, hasOwnLabels, onApply, onClose }: {
  pages: PageItem[]; current: PageLabelSpec[] | null; hasOwnLabels: boolean;
  onApply(ranges: PageLabelSpec[]): void; onClose(): void;
}) {
  const ref = useModal();
  type Row = { from: number; style: PageLabelStyle; prefix: string; first: number };
  const toRows = (specs: PageLabelSpec[]): Row[] => specs.flatMap((s) => { const i = pages.findIndex((p) => p.id === s.startPageId); return i < 0 ? [] : [{ from: i + 1, style: s.style, prefix: s.prefix ?? '', first: s.first ?? 1 }]; });
  const [rows, setRows] = useState<Row[]>(() => (current?.length ? toRows(current) : [{ from: 1, style: 'D', prefix: '', first: 1 }]));
  const [error, setError] = useState('');
  const set = (k: number, patch: Partial<Row>) => setRows(rows.map((r, i) => (i === k ? { ...r, ...patch } : r)));
  const asRanges = () => rows.map((r) => ({ start: r.from - 1, style: r.style, prefix: r.prefix, first: r.first }));
  const sample = (() => {
    try { const rs = asRanges(); if (rs.some((r) => !(r.start >= 0 && r.start < pages.length))) return ''; return pages.slice(0, 12).map((_, i) => pageLabelFor(i, rs.some((r) => r.start === 0) ? rs : [{ start: 0, style: 'D' }, ...rs])).join(', ') + (pages.length > 12 ? ', …' : ''); }
    catch { return ''; }
  })();
  function apply() {
    const seen = new Set<number>();
    for (const r of rows) {
      if (!Number.isInteger(r.from) || r.from < 1 || r.from > pages.length) { setError(`Each range must start on a page from 1 to ${pages.length}.`); return; }
      if (seen.has(r.from)) { setError(`Two ranges start on page ${r.from}.`); return; }
      if (!Number.isInteger(r.first) || r.first < 1) { setError('Numbering must start at 1 or more.'); return; }
      seen.add(r.from);
    }
    onApply(rows.map((r) => ({ startPageId: pages[r.from - 1]!.id, style: r.style, prefix: r.prefix.trim() || undefined, first: r.first })));
    onClose();
  }
  return (
    <dialog ref={ref} className="modal wide" aria-labelledby="labels-title" onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <h2 id="labels-title">Page labels</h2>
      <p className="muted small">The page numbers shown in the page box and in other PDF readers, for example i–iv for a preface and 1, 2, 3 after it. Each range runs until the next one starts.{hasOwnLabels ? ' Saving replaces the labels this document has now.' : ''}</p>
      <table className="labels-table">
        <thead><tr><th>From page</th><th>Style</th><th>Prefix</th><th>Start at</th><th /></tr></thead>
        <tbody>
          {rows.map((r, k) => (
            <tr key={k}>
              <td><input type="number" min={1} max={pages.length} value={r.from} onChange={(e) => set(k, { from: parseInt(e.target.value, 10) || 0 })} aria-label="From page" /></td>
              <td><select value={r.style ?? ''} onChange={(e) => set(k, { style: (e.target.value || null) as PageLabelStyle })} aria-label="Style">
                {STYLE_NAMES.map(([v, l]) => <option key={l} value={v ?? ''}>{l}</option>)}
              </select></td>
              <td><input type="text" value={r.prefix} maxLength={64} onChange={(e) => set(k, { prefix: e.target.value })} aria-label="Prefix" placeholder="e.g. A-" /></td>
              <td><input type="number" min={1} value={r.first} onChange={(e) => set(k, { first: parseInt(e.target.value, 10) || 0 })} aria-label="Start at" /></td>
              <td><button onClick={() => setRows(rows.filter((_, i) => i !== k))} aria-label="Remove range" disabled={rows.length === 1}>×</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="row"><button onClick={() => setRows([...rows, { from: Math.min(pages.length, (rows[rows.length - 1]?.from ?? 0) + 1), style: 'D', prefix: '', first: 1 }])}>Add range</button></div>
      {sample && <p className="small">Pages will read: <span className="muted">{sample}</span></p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-buttons">
        <button onClick={() => { onApply([]); onClose(); }} title="Save without page labels">Remove labels</button>
        <button onClick={onClose}>Cancel</button>
        <button className="primary" onClick={apply}>Apply</button>
      </div>
    </dialog>
  );
}
