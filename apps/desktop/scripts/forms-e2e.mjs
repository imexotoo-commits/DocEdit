// End-to-end test of filling a form on the page, in the real app: real mouse clicks and key presses, then the saved file is
// read back. Run after `npm run build -w @docedit/core && npm run build -w @docedit/desktop`:
//
//   node apps/desktop/scripts/forms-e2e.mjs [screenshot.png]
//
// Exit code 1 when any check fails. Writes only under a temporary folder.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName, StandardFonts } from '@cantoo/pdf-lib';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const electronBin = createRequire(import.meta.url)('electron');
const core = await import(new URL('../../../packages/core/dist/index.js', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), 'oakq-forms-'));
const file = join(tmp, 'application form.pdf');

// a small application form
const doc = await PDFDocument.create();
const font = await doc.embedFont(StandardFonts.Helvetica);
const page = doc.addPage([612, 792]);
const form = doc.getForm();
const label = (t, x, y) => page.drawText(t, { x, y, size: 11, font });
const text = (name, x, y, w, h) => { const f = form.createTextField(name); f.addToPage(page, { x, y, width: w, height: h }); return f; };
label('Street Address', 72, 712); text('address', 72, 688, 300, 20);
label('City', 72, 668); text('city', 72, 644, 200, 20);
label('ZIP', 300, 668); const zip = form.createTextField('zip'); zip.setMaxLength(5); zip.addToPage(page, { x: 300, y: 644, width: 72, height: 20 });
label('Notes', 72, 624); const notes = form.createTextField('notes'); notes.enableMultiline(); notes.addToPage(page, { x: 72, y: 566, width: 300, height: 52 });
form.createCheckBox('agree').addToPage(page, { x: 72, y: 534, width: 16, height: 16 }); label('I agree', 96, 537);
const radio = form.createRadioGroup('contact');
radio.addOptionToPage('Email', page, { x: 72, y: 506, width: 14, height: 14 }); label('Email', 92, 508);
radio.addOptionToPage('Phone', page, { x: 150, y: 506, width: 14, height: 14 }); label('Phone', 170, 508);
label('State', 72, 486); const dd = form.createDropdown('state'); dd.addOptions(['CA', 'NY', 'TX']); dd.addToPage(page, { x: 72, y: 460, width: 90, height: 20 });
label('Sign here (use the Pen)', 72, 420); page.drawLine({ start: { x: 72, y: 380 }, end: { x: 372, y: 380 }, thickness: 0.8 });
writeFileSync(file, await doc.save());

const PORT = 9300 + Math.floor(Math.random() * 500);
const app = spawn(electronBin, ['.', file, `--remote-debugging-port=${PORT}`], { cwd: desktop, stdio: 'ignore', env: { ...process.env, DOCEDIT_TEST_USER_DATA: join(tmp, 'profile'), DOCEDIT_TEST_BACKGROUND: '1' } });
process.on('exit', () => { try { app.kill(); } catch {} });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 60 && !target; i++) { await sleep(500); try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page' && t.url.includes('index.html')); } catch {} }
if (!target) { console.error('The app did not start.'); process.exit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const waiting = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
const cdp = (method, params = {}) => new Promise((r) => { const n = ++id; waiting.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const js = async (expression) => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.result.value;
const until = async (expression, ms = 15000) => { for (let t = 0; t < ms; t += 250) { const v = await js(expression); if (v) return v; await sleep(250); } return null; };

const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, buttons: type === 'mouseReleased' ? 0 : 1 });
async function click(selector) {
  const p = await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const b = e.getBoundingClientRect(); const x = b.x + b.width / 2, y = b.y + b.height / 2; const top = document.elementFromPoint(x, y); return { x, y, hit: top === e || e.contains(top) }; })()`);
  if (!p) return false;
  await mouse('mousePressed', p.x, p.y); await mouse('mouseReleased', p.x, p.y); await sleep(150);
  return p.hit; // false when something else lies over the control, so a user's click would not reach it
}
const type = async (s) => { for (const ch of s) await cdp('Input.insertText', { text: ch }); await sleep(250); };
const key = async (k, code, vk) => { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk }); await sleep(200); };
const field = (name) => `[data-form-field="${name}"]`;
const valueOf = (name) => js(`document.querySelector('${field(name)}')?.value`);
const button = (label) => `button[aria-label="${label}"]`;

let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };

const count = await until(`document.querySelectorAll('.form-widget').length >= 8 && document.querySelectorAll('.form-widget').length`);
check('every field of the form has a control on the page', count === 8, `${count} controls`);

check('a click on the street address field reaches it', await click(field('address')));
await type('12 Maple Street');
check('typing appears in the field', (await valueOf('address')) === '12 Maple Street', await valueOf('address'));
await key('Tab', 'Tab', 9);
check('Tab moves to the next field in reading order', (await js(`document.activeElement?.dataset.formField`)) === 'city', await js(`document.activeElement?.dataset.formField`));
await type('Springfield');
await click(field('zip')); await type('123456789');
check('the field keeps to its length limit', (await valueOf('zip')) === '12345', await valueOf('zip'));
await click(field('notes')); await type('First line'); await key('Enter', 'Enter', 13);
await cdp('Input.dispatchKeyEvent', { type: 'char', text: '\r' }); await sleep(150); await type('Second line');
check('a tick box can be clicked', await click(field('agree')) && (await js(`document.querySelector('${field('agree')}').checked`)) === true);
const phone = `input[aria-label="contact: Phone"]`;
check('a radio button can be chosen', await click(phone) && (await js(`document.querySelector('${phone}').checked`)) === true);
await js(`(() => { const s = document.querySelector('${field('state')}'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'NY'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
await sleep(250);
check('the drop-down takes a choice', (await valueOf('state')) === 'NY');

// one sitting of typing is one undo step
await click(field('city')); await key('End', 'End', 35); await type(' West');
check('further typing is added', (await valueOf('city')) === 'Springfield West', await valueOf('city'));
await js(`document.activeElement.blur()`); await sleep(150);
await click(button('Undo')); await sleep(300);
check('one Undo takes back the whole of that sitting, not one letter', (await valueOf('city')) === 'Springfield', await valueOf('city'));
await click(button('Redo')); await sleep(300);
check('Redo puts it back', (await valueOf('city')) === 'Springfield West');

// handwriting with the pen: three strokes on the signature line, one of them a dot
const penShown = await js(`(() => { const b = [...document.querySelectorAll('button[title^="Write on the page with a pen"], button[title^="Pen:"]')][0]; if (!b) return false; b.click(); return true; })()`);
check('there is a Pen tool', penShown);
await sleep(400);
check('with the Pen chosen the typing controls step aside', (await js(`document.querySelectorAll('.form-widget').length`)) === 0);
const box = await js(`(() => { const b = document.querySelector('.viewer-page .edit-layer').getBoundingClientRect(); return { x: b.x, y: b.y, s: b.width / 612 }; })()`);
const at = (px, py) => ({ x: box.x + px * box.s, y: box.y + (792 - py) * box.s });
for (const stroke of [[[90, 392], [105, 405], [120, 388], [135, 402]], [[150, 388], [170, 404], [190, 390]], [[205, 398]]]) {
  const first = at(...stroke[0]);
  await mouse('mousePressed', first.x, first.y);
  for (const pt of stroke.slice(1)) { const p = at(...pt); await mouse('mouseMoved', p.x, p.y); await sleep(20); }
  const last = at(...stroke.at(-1));
  await mouse('mouseReleased', last.x, last.y); await sleep(250);
}
check('each pen stroke is kept, the single dot too', (await js(`document.querySelectorAll('.edit-layer polyline').length`)) >= 3, `${await js(`document.querySelectorAll('.edit-layer polyline').length`)} strokes drawn`);
check('the typed values stay visible while writing', (await js(`[...document.querySelectorAll('.edit-layer .field-mark text')].some((t) => t.textContent === '12 Maple Street')`)) === true);

if (process.argv[2]) {
  await js(`(() => { const b = document.querySelector('button[title^="Select text and pending changes"]') ?? [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === 'Select'); b?.click(); })()`);
  await sleep(600);
  const shot = await cdp('Page.captureScreenshot', { format: 'png' });
  writeFileSync(process.argv[2], Buffer.from(shot.result.data, 'base64'));
}

// save, then read the file back with the core library
await click(button('Save'));
let saved; for (let i = 0; i < 40; i++) { await sleep(300); const bytes = new Uint8Array(readFileSync(file)); const f = await core.listFormFields(bytes).catch(() => []); if (f.find((x) => x.name === 'address')?.value) { saved = { bytes, f }; break; } }
check('Save writes the file', !!saved);
if (saved) {
  const v = Object.fromEntries(saved.f.map((f) => [f.name, f.value]));
  check('the text fields hold what was typed, in the file’s own fields', v.address === '12 Maple Street' && v.city === 'Springfield West' && v.zip === '12345', JSON.stringify([v.address, v.city, v.zip]));
  check('the multi-line field keeps both lines', /First line[\r\n]+Second line/.test(String(v.notes)), JSON.stringify(v.notes));
  check('the tick box, radio choice and drop-down are saved', v.agree === true && v.contact === 'Phone' && [v.state].flat()[0] === 'NY', JSON.stringify([v.agree, v.contact, v.state]));
  const out = await PDFDocument.load(saved.bytes);
  const annots = out.getPage(0).node.Annots()?.asArray() ?? [];
  const inks = annots.filter((r) => String(out.context.lookup(r).get(PDFName.of('Subtype'))) === '/Ink').length;
  check('the handwriting is saved as ink on the page', inks >= 3, `${inks} ink annotations`);
}

ws.close(); app.kill(); await sleep(400);
rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
