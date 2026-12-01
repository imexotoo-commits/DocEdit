import { useEffect, useRef, useState } from 'react';

type Op = 'watermark' | 'page-numbers' | 'flatten' | 'sanitize' | 'protect';
const OPS: Array<[Op, string, string]> = [
  ['page-numbers', 'Add page numbers', 'At the bottom centre of every page.'],
  ['watermark', 'Add a watermark', 'Faint diagonal text across every page.'],
  ['flatten', 'Flatten forms', 'Form fields become plain page content, as filled in.'],
  ['sanitize', 'Remove hidden information', 'Metadata, attachments, comments, scripts, form data and earlier versions. A file is skipped if anything is still found afterwards.'],
  ['protect', 'Add a password', 'Each file needs this password to open (AES-256).'],
];

interface Row { name: string; path: string; status: 'waiting' | 'working' | 'done' | 'failed'; note?: string; bytes?: Uint8Array }

/**
 * Batch processing: one operation over many PDFs. Each file is processed in the document worker, one after another, and
 * the results are saved into a folder chosen at the end (files of the same name there: keep both or replace). A file
 * that fails (password-protected, damaged) is skipped with the reason; the others go on.
 */
export function BatchDialog({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  const [rows, setRows] = useState<Row[]>([]);
  const [op, setOp] = useState<Op>('page-numbers');
  const [text, setText] = useState('Page {page} of {total}');
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState('');
  const cancel = useRef(false);

  const param = op === 'watermark' ? 'Watermark text' : op === 'page-numbers' ? 'Text ({page} and {total} are filled in)' : op === 'protect' ? 'Password' : null;
  function choose(kind: Op) {
    setOp(kind);
    setText(kind === 'watermark' ? 'COPY' : kind === 'page-numbers' ? 'Page {page} of {total}' : '');
  }

  async function addFiles() {
    const picked = await window.docedit.pickFiles('pdfs');
    if (!picked?.length) return;
    setRows((old) => [...old, ...picked.filter((p) => !old.some((o) => o.path === p.path)).map((p): Row => ({ name: p.name, path: p.path, status: 'waiting' }))]);
  }

  async function run() {
    if (param && !text.trim()) { setMessage(`Enter the ${param.toLowerCase().replace(/ \(.*\)$/, '')}.`); return; }
    setMessage('');
    setRunning(true);
    cancel.current = false;
    const list = rows.map((r) => ({ ...r, status: 'waiting' as const, note: undefined, bytes: undefined }));
    setRows(list);
    const opArg = op === 'watermark' ? { kind: op, text } : op === 'page-numbers' ? { kind: op, format: text } : op === 'protect' ? { kind: op, password: text } : { kind: op };
    for (let i = 0; i < list.length && !cancel.current; i++) {
      setRows((rs) => rs.map((r, k) => (k === i ? { ...r, status: 'working' } : r)));
      try {
        const bytes = await window.docedit.batchOne(await window.docedit.readPickedPdf(list[i]!.path), opArg as never);
        setRows((rs) => rs.map((r, k) => (k === i ? { ...r, status: 'done', bytes } : r)));
      } catch (e) {
        const msg = (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': /, '').replace(/^\w*Error: /, '');
        setRows((rs) => rs.map((r, k) => (k === i ? { ...r, status: 'failed', note: msg } : r)));
      }
    }
    setRunning(false);
  }

  async function saveAll() {
    const done = rows.filter((r) => r.status === 'done' && r.bytes);
    if (!done.length) return;
    const res = await window.docedit.saveExport({ kind: 'any', files: done.map((r) => ({ name: r.name, bytes: r.bytes! })) });
    if (res.ok) setMessage(`Saved ${res.paths.length} file${res.paths.length === 1 ? '' : 's'}.`);
    else if (!res.cancelled) setMessage(res.message);
  }

  const done = rows.filter((r) => r.status === 'done').length, failed = rows.filter((r) => r.status === 'failed').length;
  return (
    <dialog ref={ref} className="modal wide batch-dialog" aria-labelledby="batch-title" onCancel={(e) => { e.preventDefault(); if (running) cancel.current = true; else onClose(); }}>
      <h2 id="batch-title">Batch process</h2>
      <fieldset disabled={running}>
        <legend>Do this to every file</legend>
        {OPS.map(([k, label, note]) => (
          <label key={k} className="check-row"><input type="radio" checked={op === k} onChange={() => choose(k)} /><span><strong>{label}</strong> <span className="small muted">{note}</span></span></label>
        ))}
        {param && <label className="stack">{param}<input type={op === 'protect' ? 'password' : 'text'} value={text} maxLength={200} onChange={(e) => setText(e.target.value)} autoComplete="off" /></label>}
      </fieldset>
      <div className="row"><button onClick={() => void addFiles()} disabled={running}>Add PDFs…</button>{rows.length > 0 && !running && <button onClick={() => setRows([])}>Clear list</button>}<span className="small muted">{rows.length} file{rows.length === 1 ? '' : 's'}</span></div>
      {rows.length > 0 && (
        <ul className="batch-list">
          {rows.map((r) => (
            <li key={r.path} className={r.status}>
              <span className="batch-name" title={r.path}>{r.name}</span>
              <span className="small">{r.status === 'waiting' ? '' : r.status === 'working' ? 'Working…' : r.status === 'done' ? '✓ Done' : `✗ ${r.note}`}</span>
            </li>
          ))}
        </ul>
      )}
      {(done > 0 || failed > 0) && !running && <p className="small" role="status">{done} done{failed ? `, ${failed} skipped` : ''}. The originals are not changed; save the results into a folder.</p>}
      {message && <p className="small" role="alert">{message}</p>}
      <div className="modal-buttons">
        {running ? <button onClick={() => { cancel.current = true; }}>Stop</button> : <button onClick={onClose}>Close</button>}
        {done > 0 && !running && <button onClick={() => void saveAll()}>Save results…</button>}
        <button className="primary" onClick={() => void run()} disabled={running || !rows.length}>Run</button>
      </div>
    </dialog>
  );
}
