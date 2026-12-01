/**
 * Text recognition for scanned pages, run in the document worker (coreworker.ts) so a long job never blocks a window.
 * Uses the Tesseract OCR engine compiled to WebAssembly (tesseract.js-core, Apache-2.0) with the English "best"
 * integer model (tessdata, Apache-2.0), both shipped with the app in dist/main/ocr; nothing is downloaded.
 * The engine is started once and kept for later pages.
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

/** A recognised word: its box in the image's pixels (top-left origin), confidence 0-100, and the line it belongs to. */
export interface OcrWord { text: string; left: number; top: number; width: number; height: number; conf: number; line: string }

export const OCR_LANGUAGES = ['eng'] as const;
export type OcrLanguage = (typeof OCR_LANGUAGES)[number];

/** Words below this confidence are mostly specks and edges; they would only add noise to search. */
const MIN_CONFIDENCE = 15;

interface TessApi { Init(path: null, lang: string, oem: number): number; SetVariable(k: string, v: string): boolean; SetImageFile(exif: number, angle: number): number; Recognize(m: null): number; GetTSVText(): string; Clear(): void; End(): void }
interface TessModule { FS: { writeFile(p: string, d: Uint8Array): void; unlink(p: string): void }; TessBaseAPI: new () => TessApi }

/** Where the engine and language data are: dist/main/ocr, unpacked from the app archive in installed builds. */
export function ocrDir(base = dirname(fileURLToPath(import.meta.url))): string {
  // the engine loads its .wasm with plain file reads, so it is kept outside app.asar (see asarUnpack in package.json)
  return join(base, 'ocr').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

let engine: Promise<{ api: TessApi; module: TessModule }> | null = null;

function start(dir: string, lang: OcrLanguage) {
  return (async () => {
    const js = join(dir, 'tesseract-core-simd-lstm.cjs'); // CommonJS, whatever the package type
    if (!existsSync(js)) throw new Error('The text recognition engine is missing from this installation.');
    const factory = createRequire(js)(js) as (o: { locateFile(f: string): string }) => Promise<TessModule>;
    const module = await factory({ locateFile: (f) => join(dir, f) });
    module.FS.writeFile(`/${lang}.traineddata`, gunzipSync(readFileSync(join(dir, `${lang}.traineddata.gz`))));
    const api = new module.TessBaseAPI();
    if (api.Init(null, lang, 1) !== 0) throw new Error('The text recognition engine could not start.'); // 1: LSTM only
    return { api, module };
  })();
}

/** Recognises the words in a PNG or JPEG image (a page rendered at about 300 dpi). */
export async function ocrImage(image: Uint8Array, lang: OcrLanguage = 'eng', dir = ocrDir()): Promise<OcrWord[]> {
  if (!(image instanceof Uint8Array) || image.length < 8 || image.length > 200 * 1024 * 1024) throw new Error('That is not an image of a page.');
  if (!OCR_LANGUAGES.includes(lang)) throw new Error(`Text recognition for "${lang}" is not installed.`);
  engine ??= start(dir, lang);
  let e: Awaited<typeof engine>;
  try { e = await engine; } catch (err) { engine = null; throw err; }
  e.module.FS.writeFile('/input', image);
  try {
    e.api.SetVariable('tessedit_pageseg_mode', '3'); // fully automatic page layout
    e.api.SetVariable('user_defined_dpi', '300');
    if (e.api.SetImageFile(1, 0) !== 0) throw new Error('The page image could not be read.');
    e.api.Recognize(null);
    return parseTsv(e.api.GetTSVText());
  } finally {
    e.api.Clear();
    try { e.module.FS.unlink('/input'); } catch { /* already gone */ }
  }
}

/** Tesseract's TSV: level, page, block, paragraph, line, word, left, top, width, height, confidence, text. Words are level 5. */
export function parseTsv(tsv: string): OcrWord[] {
  const out: OcrWord[] = [];
  for (const row of tsv.split('\n')) {
    const c = row.split('\t');
    if (c[0] !== '5' || c.length < 12) continue;
    const text = c.slice(11).join('\t').trim();
    const [left, top, width, height, conf] = c.slice(6, 11).map(Number) as [number, number, number, number, number];
    if (!text || !(width > 0 && height > 0) || !(conf >= MIN_CONFIDENCE)) continue;
    out.push({ text, left, top, width, height, conf, line: `${c[2]}.${c[3]}.${c[4]}` });
  }
  return out;
}
