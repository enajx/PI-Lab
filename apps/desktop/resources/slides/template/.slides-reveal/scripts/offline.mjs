// Make an embed-resources render of the deck work without a network connection (used by export.sh):
//  - math: every \( \) and \[ \] formula is converted to SVG with the local MathJax 3 copy in
//    .slides-reveal/scripts/vendor/ (run in headless Chrome), and reveal.js's math plugin, which would load MathJax
//    from a CDN when the deck opens, is removed;
//  - background: the Paper Design shaders module imported from jsDelivr is replaced by the local
//    single-file bundle in .slides-reveal/scripts/vendor/ (paper-shaders@<version>.esm.js), embedded as a data: URL.
// Uses the Chrome DevTools Protocol directly (no npm packages): node offline.mjs <file.html>
// To add another shaders version: curl -L -o .slides-reveal/scripts/vendor/paper-shaders@<v>.esm.js \
//   "https://cdn.jsdelivr.net/npm/@paper-design/shaders@<v>/+esm"
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const [file] = process.argv.slice(2);
if (!file) { console.error('usage: node offline.mjs <file.html>'); process.exit(1); }
const VENDOR = join(dirname(fileURLToPath(import.meta.url)), 'vendor');
let html = readFileSync(file, 'utf8');
const fail = msg => { console.error('offline.mjs: ' + msg); process.exit(1); };

// --- background: local shaders bundle --------------------------------------------------------
html = html.replace(/(['"])https:\/\/cdn\.jsdelivr\.net\/npm\/@paper-design\/shaders@([\d.]+)\/dist\/index\.js\1/g, (m, q, v) => {
  const local = join(VENDOR, `paper-shaders@${v}.esm.js`);
  if (!existsSync(local)) fail(`no local copy of @paper-design/shaders@${v}: ${local} (see the comment at the top)`);
  return q + 'data:text/javascript;base64,' + readFileSync(local).toString('base64') + q;
});

// --- math: TeX to SVG --------------------------------------------------------------------------
const unescape = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const MATH = /<span class="math (inline|display)">\\[(\[]([\s\S]*?)\\[)\]]<\/span>/g;
const formulas = [...html.matchAll(MATH)].map(m => ({ display: m[1] === 'display', tex: unescape(m[2]) }));

if (formulas.length) {
  const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const port = 9300 + Math.floor(Math.random() * 500);
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, '--no-first-run',
    `--user-data-dir=${mkdtempSync(join(tmpdir(), 'deckmath-'))}`, 'about:blank'], { stdio: 'ignore' });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  try {
    let ws;
    for (let i = 0; i < 50 && !ws; i++) {
      try {
        const tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        ws = new WebSocket(tabs.find(t => t.type === 'page').webSocketDebuggerUrl);
      } catch { await sleep(200); }
    }
    if (!ws) fail('could not start Chrome');
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    let id = 0; const pending = new Map();
    ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
    const send = (method, params = {}) => new Promise(r => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
    const evaluate = async expression => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) fail('MathJax: ' + JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
      return r.result?.result?.value;
    };
    // fontCache 'none': each SVG carries its own glyph paths, so it renders on its own
    await evaluate(`window.MathJax = { tex: { inlineMath: [], displayMath: [] }, svg: { fontCache: 'none' }, startup: { typeset: false } }; true`);
    await evaluate(readFileSync(join(VENDOR, 'mathjax@3.2.2-tex-svg-full.js'), 'utf8') + '\n;true');
    await evaluate(`MathJax.startup.promise.then(() => true)`);
    const out = await evaluate(`(${JSON.stringify(formulas)}).map(f => MathJax.tex2svg(f.tex, { display: f.display }).outerHTML)`);
    const css = await evaluate(`MathJax.svgStylesheet().outerHTML`);
    let i = 0;
    html = html.replace(MATH, (m, kind) => `<span class="math ${kind}">${out[i++]}</span>`);
    html = html.replace(/<\/head>/i, css + '</head>');
  } finally { chrome.kill(); }
}
// reveal.js math plugin: would load MathJax 2 from a CDN on start-up; nothing is left for it to do
html = html.replace(/(plugins:\s*\[[^\]]*?)\bRevealMath,\s*/, '$1');

writeFileSync(file + '.tmp', html);
renameSync(file + '.tmp', file);
console.error(`offline: ${formulas.length} formulas as SVG, background library embedded`);
