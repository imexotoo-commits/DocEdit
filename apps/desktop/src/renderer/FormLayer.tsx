/**
 * Typing straight into a form: real controls laid exactly over the form fields of a page, in the Select tool. What is
 * typed is the same pending "fill" change the Forms panel makes, so it shows in the panel, can be undone (one step per
 * sitting in a field) and is written into the file's own fields on save.
 */
import { useRef, type CSSProperties } from 'react';
import { widgetsOnPage, type FieldValue, type FormField } from './formModel.js';
import { toScreenRect } from './textGeometry.js';

interface Props {
  fields: FormField[];
  /** page in the source document */
  page: number;
  view: number[];
  rotation: number;
  scale: number;
  /** values changed in this session, by field name */
  pending: Record<string, FieldValue>;
  /** `merge`: changes with the same key are one undo step */
  onChange(name: string, value: FieldValue, merge?: string): void;
}

const TYPABLE = new Set<FormField['type']>(['text', 'checkbox', 'radiobutton', 'combobox', 'listbox']);
let sittings = 0;

export function FormLayer({ fields, page, view, rotation, scale, pending, onChange }: Props) {
  const sitting = useRef(new Map<string, string>());
  const items = widgetsOnPage(fields, page).filter((x) => !x.field.readOnly && TYPABLE.has(x.field.type));
  if (!items.length) return null;
  return (
    <div className="form-layer">
      {items.map(({ field, widget, index }) => {
        const [x0, y0, x1, y1] = widget.rect;
        const r = toScreenRect({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, view, rotation, scale);
        // on a turned page the control is laid out upright and then turned with the page
        const quarter = rotation % 180 !== 0;
        const w = quarter ? r.height : r.width, h = quarter ? r.width : r.height;
        const oneLine = field.type === 'text' ? !field.multiline : field.type === 'combobox';
        const style: CSSProperties = {
          left: r.x + (r.width - w) / 2, top: r.y + (r.height - h) / 2, width: w, height: h,
          transform: rotation ? `rotate(${rotation}deg)` : undefined,
          fontSize: Math.max(6, oneLine ? Math.min(h * 0.68, 12 * scale) : 11 * scale),
        };
        const key = `${field.name}#${index}`;
        const value = field.name in pending ? pending[field.name]! : field.value;
        const common = { style, 'data-form-field': field.name, 'aria-label': field.name, onFocus: () => { sitting.current.set(key, `field:${key}:${++sittings}`); } };
        const typed = (v: FieldValue) => onChange(field.name, v, sitting.current.get(key));
        const leave = (e: React.KeyboardEvent<HTMLElement>) => { if (e.key === 'Escape') (e.currentTarget as HTMLElement).blur(); };

        if (field.type === 'checkbox') {
          return <input key={key} {...common} type="checkbox" className="form-widget form-check" checked={value === true} onChange={(e) => onChange(field.name, e.target.checked)} onKeyDown={leave} />;
        }
        if (field.type === 'radiobutton') {
          return <input key={key} {...common} type="radio" className="form-widget form-radio" name={`page-radio-${page}-${field.name}`} aria-label={`${field.name}: ${widget.onValue}`}
            checked={value === widget.onValue} onChange={() => onChange(field.name, widget.onValue)} onKeyDown={leave} />;
        }
        if (field.type === 'combobox' || field.type === 'listbox') {
          const multiple = field.type === 'listbox' && field.multiple;
          const chosen = Array.isArray(value) ? value : [String(value)];
          return (
            <select key={key} {...common} className="form-widget" multiple={multiple} size={field.type === 'listbox' ? Math.max(2, field.options.length) : undefined}
              value={multiple ? chosen : chosen[0] ?? ''} onKeyDown={leave}
              onChange={(e) => onChange(field.name, multiple ? [...e.target.selectedOptions].map((o) => o.value) : e.target.value)}>
              {field.type === 'combobox' && <option value="" />}
              {field.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          );
        }
        const text = typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : '';
        return field.multiline
          ? <textarea key={key} {...common} className="form-widget" value={text} maxLength={field.maxLength || undefined} spellCheck={false} onChange={(e) => typed(e.target.value)} onKeyDown={leave} />
          : <input key={key} {...common} type="text" className="form-widget" value={text} maxLength={field.maxLength || undefined} spellCheck={false} autoComplete="off"
              onChange={(e) => typed(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); else leave(e); }} />;
      })}
    </div>
  );
}
