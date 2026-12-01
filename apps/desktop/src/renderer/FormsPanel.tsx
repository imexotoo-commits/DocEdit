import { useEffect, useState } from 'react';
import type { PDFDocumentProxy } from './pdf.js';
import { buildFields, collectWidgets, type FormField, type FormInfo } from './formModel.js';

export type { FormField, FormInfo } from './formModel.js';

export async function loadForm(doc: PDFDocumentProxy, bytes: Uint8Array): Promise<FormInfo> {
  const [widgets, md, core] = await Promise.all([collectWidgets(doc), doc.getMetadata().catch(() => null), window.docedit.listFormFields(bytes).catch(() => [])]);
  const xfa = !!(md?.info as Record<string, unknown> | undefined)?.IsXFAPresent;
  return { fields: buildFields(core, widgets), xfa };
}

interface Props {
  form: FormInfo | null;
  /** values changed in this session (pending), by field name */
  pending: Record<string, string | boolean | string[]>;
  onChange(name: string, value: string | boolean | string[]): void;
  onReveal(field: FormField): void;
  onSaveFlattened(): void;
  /** export the current values (JSON, CSV or XFDF) */
  onExportData(format: 'json' | 'csv' | 'xfdf'): void;
  /** fill the fields from a JSON, CSV or XFDF file */
  onImportData(): void;
}

export function FormsPanel({ form, pending, onChange, onReveal, onSaveFlattened, onExportData, onImportData }: Props) {
  if (!form) return <div className="panel-empty">Reading form…</div>;
  const fillable = form.fields.filter((f) => f.type !== 'signature' && f.type !== 'button' && f.type !== 'other');
  return (
    <div className="forms-panel">
      {form.xfa && <div className="callout small"><p>This document also contains an XFA form. XFA forms are not supported; only the standard form fields below can be filled, and other programs may show the XFA version instead.</p></div>}
      {!fillable.length && <div className="panel-empty">This document has no fillable form fields.</div>}
      <form className="fields" onSubmit={(e) => e.preventDefault()}>
        {fillable.map((f) => <FieldInput key={f.name} field={f} value={f.name in pending ? pending[f.name]! : f.value} onChange={(v) => onChange(f.name, v)} onFocus={() => onReveal(f)} />)}
      </form>
      {fillable.length > 0 && (
        <div className="forms-footer">
          <button onClick={onSaveFlattened} title="Save a copy where the fields become plain page content">Save flattened copy…</button>
          <div className="row small">
            <button onClick={onImportData} title="Fill the fields from a JSON, CSV or XFDF file">Import data…</button>
            <span>Export data as</span>
            <button onClick={() => onExportData('json')} title="Field names and values as JSON">JSON</button>
            <button onClick={() => onExportData('csv')} title="One row per field, for spreadsheets">CSV</button>
            <button onClick={() => onExportData('xfdf')} title="The standard exchange format for PDF form data">XFDF</button>
          </div>
        </div>
      )}
    </div>
  );
}

function FieldInput({ field: f, value, onChange, onFocus }: { field: FormField; value: FormField['value']; onChange(v: FormField['value']): void; onFocus(): void }) {
  const [text, setText] = useState(typeof value === 'string' ? value : '');
  useEffect(() => { if (typeof value === 'string') setText(value); }, [value]);
  const label = <span className="field-name">{f.name}{f.readOnly ? ' (read-only)' : ''}</span>;
  if (f.type === 'checkbox') {
    return <label className="field check-field" data-field={f.name}><input type="checkbox" checked={value === true} disabled={f.readOnly} onFocus={onFocus} onChange={(e) => onChange(e.target.checked)} /> {label}</label>;
  }
  if (f.type === 'radiobutton') {
    return (
      <fieldset className="field" data-field={f.name} disabled={f.readOnly}>
        <legend>{label}</legend>
        {f.onValues.map((v) => <label key={v}><input type="radio" name={`radio-${f.name}`} checked={value === v} onFocus={onFocus} onChange={() => onChange(v)} /> {v}</label>)}
      </fieldset>
    );
  }
  if (f.type === 'combobox' || f.type === 'listbox') {
    const multiple = f.type === 'listbox' && f.multiple;
    return (
      <label className="field" data-field={f.name}>{label}
        <select multiple={multiple} disabled={f.readOnly} onFocus={onFocus}
          value={multiple ? (Array.isArray(value) ? value : [String(value)]) : Array.isArray(value) ? value[0] ?? '' : String(value)}
          onChange={(e) => onChange(multiple ? [...e.target.selectedOptions].map((o) => o.value) : e.target.value)}>
          {!multiple && <option value="">—</option>}
          {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
    );
  }
  const commit = () => { if (text !== value) onChange(text); };
  return (
    <label className="field" data-field={f.name}>{label}
      {f.multiline
        ? <textarea rows={3} value={text} disabled={f.readOnly} onFocus={onFocus} onChange={(e) => setText(e.target.value)} onBlur={commit} />
        : <input type="text" value={text} maxLength={f.maxLength || undefined} disabled={f.readOnly} onFocus={onFocus} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />}
    </label>
  );
}
