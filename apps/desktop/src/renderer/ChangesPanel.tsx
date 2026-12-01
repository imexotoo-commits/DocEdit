import type { PendingEdit } from './edits.js';
import type { PageItem } from './model.js';

/** An annotation or link that is already in the file (read with pdf.js), on a page of the editor. */
export interface ExistingAnnotation {
  key: string; pageId: string; subtype: string; rect: [number, number, number, number];
  contents: string; url?: string; destPage?: number;
}
const KIND_NAMES: Record<string, string> = { Text: 'Note', FreeText: 'Text box', Highlight: 'Highlight', Underline: 'Underline', StrikeOut: 'Strikeout', Squiggly: 'Squiggle', Square: 'Rectangle', Circle: 'Ellipse', Line: 'Line', Polygon: 'Polygon', PolyLine: 'Polyline', Ink: 'Drawing', Stamp: 'Stamp', Link: 'Link', FileAttachment: 'Attachment', Caret: 'Insert mark' };
export const existingKind = (subtype: string) => KIND_NAMES[subtype] ?? subtype;
/** Notes and markups carry a comment that can be changed; links a target; a text box's words are part of its drawing. */
export const canEditExisting = (a: ExistingAnnotation) => (a.subtype === 'Link' ? a.url !== undefined || a.destPage !== undefined : a.subtype !== 'FreeText' && a.subtype !== 'FileAttachment');

/** Every pending content edit, so the user can review, revisit, edit or remove them before saving. */
export function ChangesPanel({ edits, pages, selected, onSelect, onEditText, onDelete, existing = [], onShowExisting, onEditExisting, onRemoveExisting, onReplyExisting }: {
  edits: PendingEdit[]; pages: PageItem[]; selected: string | null;
  onSelect(e: PendingEdit): void; onEditText(e: PendingEdit): void; onDelete(e: PendingEdit): void;
  /** annotations and links already in the file, not yet marked for removal */
  existing?: ExistingAnnotation[]; onShowExisting?(a: ExistingAnnotation): void; onEditExisting?(a: ExistingAnnotation): void; onRemoveExisting?(a: ExistingAnnotation): void; onReplyExisting?(a: ExistingAnnotation): void;
}) {
  const pageOf = (id: string) => { const i = pages.findIndex((p) => p.id === id); return i < 0 ? 'removed page' : `page ${i + 1}`; };
  const inFile = existing.length > 0 && (
    <section className="changes-existing" aria-label="Comments and links in this file">
      <h3 className="changes-head">In this file ({existing.length})</h3>
      <ul className="changes">
        {existing.map((a) => (
          <li key={a.key}>
            <button className="change-main" onClick={() => onShowExisting?.(a)}>
              <span className="change-kind">{existingKind(a.subtype)}</span>
              {(a.contents || a.url) && <span className="change-text">{a.contents || a.url}</span>}
              <span className="muted small">{pageOf(a.pageId)}</span>
            </button>
            {a.subtype !== 'Link' && <button onClick={() => onReplyExisting?.(a)} aria-label={`Reply to ${existingKind(a.subtype)}`}>Reply</button>}
            {canEditExisting(a) && <button onClick={() => onEditExisting?.(a)} aria-label={`Edit ${existingKind(a.subtype)}`}>Edit</button>}
            <button onClick={() => onRemoveExisting?.(a)} aria-label={`Delete ${existingKind(a.subtype)}`} title="Delete when saving">×</button>
          </li>
        ))}
      </ul>
    </section>
  );
  if (!edits.length) return <>{<div className="panel-empty">No unsaved changes to the page content. Use the Review tools to comment, highlight, draw or sign.</div>}{inFile}</>;
  return (
    <>
    <h3 className="changes-head">Unsaved changes ({edits.length})</h3>
    <ul className="changes" aria-label="Unsaved content changes">
      {edits.map((e) => {
        const d = describe(e);
        const where = 'pageId' in e ? pageOf(e.pageId) : 'pages' in e ? (e.pages === 'all' ? 'all pages' : `${e.pages.length} page${e.pages.length === 1 ? '' : 's'}`) : 'document';
        const editable = e.type === 'annotation' && (e.annotation.kind === 'note' || e.annotation.kind === 'freetext');
        return (
          <li key={e.id} className={e.id === selected ? 'selected' : ''}>
            <button className="change-main" onClick={() => onSelect(e)}>
              <span className="change-kind">{d.kind}</span>
              {d.text && <span className="change-text">{d.text}</span>}
              <span className="muted small">{where}</span>
            </button>
            {editable && <button onClick={() => onEditText(e)} aria-label={`Edit ${d.kind}`}>Edit</button>}
            <button onClick={() => onDelete(e)} aria-label={`Remove ${d.kind}`}>×</button>
          </li>
        );
      })}
    </ul>
    {inFile}
    </>
  );
}

function describe(e: PendingEdit): { kind: string; text?: string } {
  switch (e.type) {
    case 'metadata': return { kind: 'Properties', text: Object.entries(e.meta).filter(([, v]) => v !== undefined).map(([k]) => k).join(', ') };
    case 'fill': return { kind: 'Form values', text: `${Object.keys(e.values).length} field${Object.keys(e.values).length === 1 ? '' : 's'}` };
    case 'watermark': return { kind: 'Watermark', text: e.text };
    case 'add-field': return { kind: ({ checkbox: 'New tick box', dropdown: 'New drop-down', list: 'New list box', radio: 'New radio button', text: 'New text field' } as const)[e.field.kind], text: e.field.kind === 'radio' ? `${e.field.name}: ${e.field.option}` : e.field.name };
    case 'add-attachment': return { kind: 'Attach file', text: e.name };
    case 'remove-attachment': return { kind: 'Remove attached file', text: e.name };
    case 'text-layer': return { kind: 'Searchable text (OCR)', text: `${e.words.length} word${e.words.length === 1 ? '' : 's'}: ${e.words.slice(0, 6).map((w) => w.text).join(' ')}${e.words.length > 6 ? '…' : ''}` };
    case 'remove-annotation': return { kind: `Delete ${e.label.toLowerCase()}` };
    case 'update-annotation': return { kind: `Change ${e.label.toLowerCase()}`, text: e.contents ?? (e.target && 'url' in e.target ? e.target.url : e.target ? 'to another page' : undefined) };
    case 'image-watermark': return { kind: 'Image watermark', text: `${Math.round((e.scale ?? 0.5) * 100)}% of the page width` };
    case 'page-labels': return { kind: 'Page labels', text: e.ranges.length ? `${e.ranges.length} range${e.ranges.length === 1 ? '' : 's'}` : 'removed' };
    case 'furniture': return { kind: 'Header/footer', text: e.items.map((i) => i.text).join(' · ') };
    case 'signature': return { kind: 'Visual signature', text: e.typedName };
    case 'link': return { kind: 'Link', text: 'url' in e.target ? e.target.url : 'to a page' };
    case 'redact': return { kind: 'Redaction mark (pending)', text: e.text };
    case 'mark': return { kind: { check: 'Tick', cross: 'Cross', dot: 'Dot', box: 'Box', line: 'Line' }[e.mark.shape] };
    case 'annotation': {
      const a = e.annotation;
      const names = { highlight: 'Highlight', underline: 'Underline', strikeout: 'Strikeout', note: 'Note', freetext: 'Text box', square: 'Rectangle', circle: 'Ellipse', ink: 'Drawing', stamp: 'Stamp', reply: 'Reply' } as const;
      return { kind: names[a.kind], text: a.kind === 'note' || a.kind === 'freetext' || a.kind === 'reply' ? a.text : a.kind === 'stamp' ? a.label : 'note' in a ? a.note : undefined };
    }
  }
}
