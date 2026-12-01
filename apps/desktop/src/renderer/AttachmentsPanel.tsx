/** One attached file: in the document, or added in this session (not yet saved). */
export interface AttachmentRow { name: string; size: number | null; description: string; pending: boolean }

const sizeText = (n: number | null) => (n === null ? '' : n < 1024 ? `${n} bytes` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/**
 * Files attached to the document. They can be saved to disk, removed, or added; changes are kept until the document is
 * saved, like every other edit. Attached files are never opened from here: only saved, so nothing in them can run.
 */
export function AttachmentsPanel({ rows, loading, onAdd, onSave, onRemove }: {
  rows: AttachmentRow[]; loading: boolean;
  onAdd(): void; onSave(row: AttachmentRow): void; onRemove(row: AttachmentRow): void;
}) {
  return (
    <div className="attachments-panel">
      <div className="bm-actions"><button onClick={onAdd}>Attach a file…</button></div>
      {loading ? <div className="panel-empty">Reading attachments…</div>
        : !rows.length ? <div className="panel-empty">No files are attached to this document.</div>
        : (
          <ul className="changes" aria-label="Attached files">
            {rows.map((r) => (
              <li key={r.name}>
                <div className="change-main">
                  <span className="change-kind">{r.name}</span>
                  {r.description && <span className="change-text">{r.description}</span>}
                  <span className="muted small">{[sizeText(r.size), r.pending ? 'added, not saved yet' : ''].filter(Boolean).join(' · ')}</span>
                </div>
                <button onClick={() => onSave(r)} aria-label={`Save ${r.name}`} title="Save a copy of this file">Save…</button>
                <button onClick={() => onRemove(r)} aria-label={`Remove ${r.name}`} title="Remove from the document when saving">×</button>
              </li>
            ))}
          </ul>
        )}
      <p className="muted small attachments-note">Attached files are only saved from here, never opened, so nothing in them can run. Open a saved copy only if you trust where the document came from.</p>
    </div>
  );
}
