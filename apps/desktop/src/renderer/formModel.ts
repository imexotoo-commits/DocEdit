/**
 * The document's form fields, for the Forms panel and for typing straight into the fields on the page.
 *
 * The field list, kinds and values come from the core library (the one that fills them on save). Where each field is on its
 * pages comes from pdf.js's page annotations. pdf.js's own getFieldObjects() is not used: since pdf.js 6 it returns nothing
 * for ordinary forms.
 */
import type { PDFDocumentProxy } from './pdf.js';

export type FieldValue = string | boolean | string[];

export interface FieldWidget {
  /** page in the source document */
  page: number;
  /** rectangle in PDF user space [x0, y0, x1, y1] */
  rect: [number, number, number, number];
  /** for a checkbox or radio button: the value this particular button stands for */
  onValue: string;
}

/** A form field as the app needs it. */
export interface FormField {
  name: string;
  type: 'text' | 'checkbox' | 'radiobutton' | 'combobox' | 'listbox' | 'signature' | 'button' | 'other';
  value: FieldValue;
  options: Array<{ value: string; label: string }>;
  readOnly: boolean;
  multiline: boolean;
  multiple: boolean;
  /** 0 = no limit */
  maxLength: number;
  widgets: FieldWidget[];
  /** first widget (for showing where the field is) */
  page: number;
  rect: [number, number, number, number];
  /** for checkboxes and radio buttons: the value meaning "on" per widget */
  onValues: string[];
}

export interface FormInfo { fields: FormField[]; xfa: boolean }

/** The part of the core library's field description used here. */
export interface CoreField { name: string; kind: string; value: FieldValue | null; options?: string[]; readOnly: boolean }

/** The part of a pdf.js widget annotation used here. */
export interface WidgetAnnotation {
  subtype?: string; fieldName?: string; rect?: number[]; hidden?: boolean;
  readOnly?: boolean; multiLine?: boolean; multiSelect?: boolean; maxLen?: number | null;
  buttonValue?: string | null; exportValue?: string | null;
  options?: Array<{ exportValue: string; displayValue: string }>;
}

export interface PageWidget { page: number; annotation: WidgetAnnotation }

const TYPES: Record<string, FormField['type']> = { text: 'text', checkbox: 'checkbox', radio: 'radiobutton', dropdown: 'combobox', list: 'listbox', signature: 'signature', button: 'button' };

/** Every form widget on every page, in page order and in the order the file lists them. */
export async function collectWidgets(doc: PDFDocumentProxy): Promise<PageWidget[]> {
  const out: PageWidget[] = [];
  for (let i = 0; i < doc.numPages; i++) {
    const annots = await (await doc.getPage(i + 1)).getAnnotations({ intent: 'display' });
    for (const a of annots as WidgetAnnotation[]) if (a.subtype === 'Widget' && a.fieldName) out.push({ page: i, annotation: a });
  }
  return out;
}

export function buildFields(core: readonly CoreField[], widgets: readonly PageWidget[]): FormField[] {
  const byName = new Map<string, PageWidget[]>();
  for (const w of widgets) { const list = byName.get(w.annotation.fieldName!) ?? []; list.push(w); byName.set(w.annotation.fieldName!, list); }
  const fields = core.map((c): FormField => {
    const type = TYPES[c.kind] ?? 'other';
    const mine = byName.get(c.name) ?? [];
    const first = mine[0]?.annotation;
    const placed = mine.filter((w) => !w.annotation.hidden).map((w, i): FieldWidget => {
      const a = w.annotation;
      const button = a.buttonValue ?? undefined;
      // radio buttons: use the choice names the file defines (pdf.js can report internal button states instead)
      const onValue = type === 'radiobutton' ? (button && c.options?.includes(button) ? button : c.options?.[i] ?? button ?? '') : type === 'checkbox' ? a.exportValue ?? 'Yes' : '';
      const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = a.rect ?? [];
      return { page: w.page, rect: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)], onValue };
    });
    const labels = new Map((first?.options ?? []).map((o) => [o.exportValue, o.displayValue]));
    const value: FieldValue = type === 'checkbox' ? c.value === true : c.value ?? (type === 'listbox' ? [] : '');
    return {
      name: c.name, type, value,
      options: (c.options ?? []).map((v) => ({ value: v, label: labels.get(v) ?? v })),
      readOnly: c.readOnly || !!first?.readOnly,
      multiline: !!first?.multiLine,
      multiple: !!first?.multiSelect,
      maxLength: first?.maxLen && first.maxLen > 0 ? first.maxLen : 0,
      widgets: placed,
      page: placed[0]?.page ?? 0,
      rect: placed[0]?.rect ?? [0, 0, 0, 0],
      onValues: type === 'radiobutton' || type === 'checkbox' ? placed.map((w) => w.onValue) : [],
    };
  });
  // reading order: by page, then top to bottom, then left to right
  return fields.sort((a, b) => a.page - b.page || b.rect[3] - a.rect[3] || a.rect[0] - b.rect[0]);
}

/** The widgets to put on one page, in reading order (which is also the order Tab moves through them). */
export function widgetsOnPage(fields: readonly FormField[], page: number): Array<{ field: FormField; widget: FieldWidget; index: number }> {
  const out = fields.flatMap((field) => field.widgets.map((widget, index) => ({ field, widget, index }))).filter((x) => x.widget.page === page);
  return out.sort((a, b) => (Math.abs(b.widget.rect[3] - a.widget.rect[3]) > 4 ? b.widget.rect[3] - a.widget.rect[3] : a.widget.rect[0] - b.widget.rect[0]));
}
