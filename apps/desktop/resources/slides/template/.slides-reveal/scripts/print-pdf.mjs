// Print a reveal.js deck to PDF with headless Chrome, one page per slide at the deck's size.
// Uses the Chrome DevTools Protocol directly (no npm packages): node print-pdf.mjs <url> <out.pdf>
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [url, out] = process.argv.slice(2);
if (!url || !out) { console.error('usage: node print-pdf.mjs <url> <out.pdf>'); process.exit(1); }
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, '--no-first-run',
  `--user-data-dir=${mkdtempSync(join(tmpdir(), 'deckpdf-'))}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

let ws;
for (let i = 0; i < 50 && !ws; i++) {
  try {
    const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
  } catch { await sleep(200); }
}
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0; const pending = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });

await send('Page.enable');
await send('Page.navigate', { url });
// wait until reveal has laid out the print view and fonts and images are in
for (let i = 0; i < 120; i++) {
  const r = await send('Runtime.evaluate', { expression:
    `!!(window.Reveal && Reveal.isReady() && document.querySelector('.pdf-page')) && document.fonts.status === 'loaded' && [...document.images].every(i => i.complete)`,
    returnByValue: true });
  if (r.result?.result?.value) break;
  await sleep(250);
}
await sleep(1500);
const pdf = await send('Page.printToPDF', { preferCSSPageSize: true, printBackground: true });
if (!pdf.result) { console.error('print failed:', JSON.stringify(pdf.error)); chrome.kill(); process.exit(1); }
writeFileSync(out, Buffer.from(pdf.result.data, 'base64'));
console.log('wrote ' + out);
ws.close(); chrome.kill();
