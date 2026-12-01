/**
 * Form data in and out of a PDF's fields, as JSON, CSV or XFDF (the XML exchange format for PDF form data, ISO 19444-1).
 * Pure text conversions: reading fields and filling them are done by forms.ts.
 */
import type { FieldInfo } from './forms.js';

export type FormValue = string | boolean | string[];
export type FormDataFormat = 'json' | 'csv' | 'xfdf';

/** The values worth exporting: fillable fields only (no push buttons or signatures). */
function fillable(fields: FieldInfo[]): FieldInfo[] {
  return fields.filter((f) => f.kind === 'text' || f.kind === 'checkbox' || f.kind === 'radio' || f.kind === 'dropdown' || f.kind === 'list');
}
const asList = (v: FieldInfo['value']): string[] => (Array.isArray(v) ? v : v == null || v === '' ? [] : [String(v)]);

export function exportFormData(fields: FieldInfo[], format: FormDataFormat, sourceName = 'document.pdf'): string {
  const list = fillable(fields);
  if (format === 'json') {
    const o: Record<string, FormValue | null> = {};
    for (const f of list) o[f.name] = f.value;
    return JSON.stringify(o, null, 2) + '\n';
  }
  if (format === 'csv') {
    const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
    const rows = list.map((f) => `${cell(f.name)},${cell(f.kind === 'checkbox' ? (f.value ? 'Yes' : 'Off') : asList(f.value).join('; '))}`);
    return ['field,value', ...rows].join('\r\n') + '\r\n';
  }
  // XFDF: fields nested by the parts of their names ("address.city" is <field name="address"><field name="city">)
  type Node = { kids: Map<string, Node>; value?: string[] };
  const root: Node = { kids: new Map() };
  for (const f of list) {
    let n = root;
    for (const part of f.name.split('.')) { if (!n.kids.has(part)) n.kids.set(part, { kids: new Map() }); n = n.kids.get(part)!; }
    n.value = f.kind === 'checkbox' ? [f.value ? 'Yes' : 'Off'] : asList(f.value);
  }
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const write = (n: Node, indent: string): string => [...n.kids].map(([name, k]) =>
    `${indent}<field name="${x(name)}">\n${(k.value ?? []).map((v) => `${indent}  <value>${x(v)}</value>\n`).join('')}${write(k, indent + '  ')}${indent}</field>\n`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<xfdf xmlns="http://ns.adobe.com/xfdf/" xml:space="preserve">\n  <f href="${x(sourceName)}"/>\n  <fields>\n${write(root, '    ')}  </fields>\n</xfdf>\n`;
}

/** Which format a text is in, from its first character. */
export function detectFormDataFormat(text: string): FormDataFormat {
  const t = text.replace(/^﻿/, '').trimStart();
  return t.startsWith('<') ? 'xfdf' : t.startsWith('{') ? 'json' : 'csv';
}

/** Raw name → values from a JSON, CSV or XFDF text (format detected when not given). */
export function parseFormData(text: string, format: FormDataFormat = detectFormDataFormat(text)): Map<string, FormValue | null> {
  const out = new Map<string, FormValue | null>();
  const t = text.replace(/^﻿/, '');
  if (format === 'json') {
    let o: unknown;
    try { o = JSON.parse(t); } catch { throw new Error('This is not valid JSON form data.'); }
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('JSON form data must be an object of field names and values.');
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' || typeof v === 'boolean' || v === null) out.set(k, v);
      else if (typeof v === 'number') out.set(k, String(v));
      else if (Array.isArray(v) && v.every((s) => typeof s === 'string')) out.set(k, v);
    }
    return out;
  }
  if (format === 'csv') {
    const rows = parseCsv(t);
    const start = rows[0] && /^field$/i.test(rows[0][0]?.trim() ?? '') ? 1 : 0;
    for (const r of rows.slice(start)) if (r[0]?.trim()) out.set(r[0].trim(), r[1] ?? '');
    return out;
  }
  // XFDF: walk <field name="…"> nesting and collect each field's <value> children
  const tokens = t.matchAll(/<(\/?)(field|value)\b([^>]*?)(\/?)>|([^<]+)/g);
  const names: string[] = [];
  let inValue = false, buf = '';
  const values = new Map<string, string[]>();
  for (const m of tokens) {
    const [, close, tag, attrs, selfClose, textPart] = m;
    if (textPart !== undefined) { if (inValue) buf += textPart; continue; }
    if (tag === 'field') {
      if (close) names.pop();
      else {
        const nm = /\bname\s*=\s*"([^"]*)"/.exec(attrs ?? '')?.[1] ?? /\bname\s*=\s*'([^']*)'/.exec(attrs ?? '')?.[1];
        names.push(unxml(nm ?? ''));
        if (selfClose) names.pop();
      }
    } else if (tag === 'value') {
      if (close) {
        const full = names.filter(Boolean).join('.');
        if (full) values.set(full, [...(values.get(full) ?? []), unxml(buf)]);
        inValue = false; buf = '';
      } else if (!selfClose) { inValue = true; buf = ''; }
    }
  }
  for (const [k, v] of values) out.set(k, v.length === 1 ? v[0]! : v);
  return out;
}

/**
 * Values to fill, from imported data, matched to the document's fields: tick boxes take yes/on/true/1/x, lists take
 * "a; b" or several values, choices must be one of the field's options. Names that match no fillable field, and
 * values that fit no option, are returned separately so the user can be told.
 */
export function matchFormData(fields: FieldInfo[], data: Map<string, FormValue | null>): { values: Record<string, FormValue>; unknown: string[]; rejected: string[] } {
  const byName = new Map(fillable(fields).map((f) => [f.name, f]));
  const values: Record<string, FormValue> = {};
  const unknown: string[] = [], rejected: string[] = [];
  for (const [name, raw] of data) {
    const f = byName.get(name);
    if (!f) { unknown.push(name); continue; }
    if (f.readOnly) { rejected.push(name); continue; }
    const items = raw === null ? [] : Array.isArray(raw) ? raw : typeof raw === 'boolean' ? [raw ? 'Yes' : 'Off'] : raw.split(/\s*;\s*/).filter((s, i, a) => s !== '' || a.length === 1);
    switch (f.kind) {
      case 'text': values[name] = Array.isArray(raw) ? raw.join('\n') : raw === null ? '' : String(raw); break;
      case 'checkbox': values[name] = typeof raw === 'boolean' ? raw : /^(yes|on|true|1|x|checked)$/i.test(String(items[0] ?? '').trim()); break;
      case 'radio': case 'dropdown': {
        const v = String(items[0] ?? '');
        if (v && f.options && !f.options.includes(v)) { rejected.push(name); break; }
        values[name] = f.kind === 'dropdown' ? (v ? [v] : []) : v;
        break;
      }
      case 'list': {
        const bad = items.filter((v) => f.options && !f.options.includes(v));
        if (bad.length) { rejected.push(name); break; }
        values[name] = items;
        break;
      }
    }
  }
  return { values, unknown, rejected };
}

function unxml(s: string): string {
  return s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/** RFC 4180 CSV: quoted cells may hold commas, quotes ("") and line breaks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c !== ''));
}
