import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ocrDir, ocrImage, parseTsv } from '../src/main/ocr.js';

const require = createRequire(import.meta.url);

/** The engine and English data laid out as the build does in dist/main/ocr. */
function engineDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oakq-ocr-'));
  const core = dirname(require.resolve('tesseract.js-core/package.json'));
  copyFileSync(join(core, 'tesseract-core-simd-lstm.js'), join(dir, 'tesseract-core-simd-lstm.cjs'));
  copyFileSync(join(core, 'tesseract-core-simd-lstm.wasm'), join(dir, 'tesseract-core-simd-lstm.wasm'));
  // as in the app: the folder belongs to a "type": "module" package, which is what broke a .js loader there
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  copyFileSync(join(dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int', 'eng.traineddata.gz'), join(dir, 'eng.traineddata.gz'));
  return dir;
}

async function textImage(lines: string[]): Promise<Uint8Array> {
  const { createCanvas } = await import('@napi-rs/canvas');
  const c = createCanvas(1400, 120 + lines.length * 110);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000'; g.font = '56px sans-serif';
  lines.forEach((l, i) => g.fillText(l, 50, 110 + i * 110));
  return new Uint8Array(c.toBuffer('image/png'));
}

describe('text recognition', () => {
  it('reads the words of an image with their boxes and lines', async () => {
    const dir = engineDir();
    try {
      const words = await ocrImage(await textImage(['Invoice number 4821', 'Total due 1,250.00']), 'eng', dir);
      expect(words.map((w) => w.text)).toEqual(['Invoice', 'number', '4821', 'Total', 'due', '1,250.00']);
      expect(words[0]!.line).not.toBe(words[3]!.line);
      expect(words[0]!.left).toBeLessThan(words[1]!.left);
      expect(words.every((w) => w.conf > 60 && w.height > 20)).toBe(true);
      // the engine is kept: a second page is recognised by the same one
      expect((await ocrImage(await textImage(['Second page']), 'eng', dir)).map((w) => w.text)).toEqual(['Second', 'page']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 60_000);

  it('keeps words, drops empty boxes and specks, and finds the unpacked folder in an installed app', () => {
    const tsv = ['level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
      '5\t1\t1\t1\t1\t1\t10\t20\t30\t40\t91.5\tHello', '5\t1\t1\t1\t1\t2\t50\t20\t5\t5\t3\t~', '5\t1\t1\t1\t1\t3\t60\t20\t0\t0\t90\t ', '4\t1\t1\t1\t1\t0\t10\t20\t80\t40\t-1\t'].join('\n');
    expect(parseTsv(tsv)).toEqual([{ text: 'Hello', left: 10, top: 20, width: 30, height: 40, conf: 91.5, line: '1.1.1' }]);
    expect(ocrDir(join('C:', 'Program Files', 'Oakqueill', 'resources', 'app.asar', 'dist', 'main'))).toBe(join('C:', 'Program Files', 'Oakqueill', 'resources', 'app.asar.unpacked', 'dist', 'main', 'ocr'));
  });
});
