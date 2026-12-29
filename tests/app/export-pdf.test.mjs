// Export as PDF: the file is written directly, with the note's look and the paper and margins from
// Preferences. Reads the PDFs back with pdftotext and pdfinfo (poppler).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { bin, repo, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault + '/notes/sub', vault + '/images', home + '/outside', conf]) mkdirSync(d, { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
for (const f of [vault + '/notes/here.png', vault + '/images/top.png', vault + '/notes/sub/in sub.png', vault + '/notes/a(1).png', home + '/outside/far.png']) writeFileSync(f, png);
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'rendered', checkUpdates: false, historyEnabled: false, remoteImages: 'deny', templatePlacesAsked: { [vault]: true } }));
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise((r) => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const f = vault + '/notes/n.md';
  writeFileSync(f, 'start\n');
  await ev(`void window.forgePad.openPaths([arguments[0]])`, f);
  await until(() => ev(`return window.forgePad.view.state.doc.toString()==='start\\n'`), 'note open');
  await ev(`void window.forgePad.run('view.rendered')`);
  // The caret goes to an empty last line, so nothing shows its Markdown.
  const show = async (text) => {
    await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:arguments[0]},selection:{anchor:arguments[0].length}})`, text + '\n\n\n');
    await nap(60);
  };
  const wait = (script, ...args) => call('POST', `/session/${sid}/execute/async`, { script: `const d=arguments[arguments.length-1];(async()=>{${script}})().then(()=>d('ok'),(e)=>d('error: '+(e?.message||e)))`, args });
  const pdf = (path) => wait('await window.forgePad.exportPdf(arguments[0])', path);
  const tool = (name, ...args) => { const r = spawnSync(name, args, { encoding: 'utf8' }); if (r.error) throw Error(name + ' is needed for this test (poppler)'); return r.stdout; };
  const set = (o) => ev(`const f=window.forgePad;Object.assign(f.settings,arguments[0]);f.run('view.zoomReset')`, o);
  /** Text boxes of the first page, in inches from its left and top. */
  const box = (file) => {
    const w = [...tool('pdftotext', '-bbox', '-l', '1', file, '-').matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)"/g)].map((m) => m.slice(1).map((n) => n / 72));
    return { left: Math.min(...w.map((x) => x[0])), top: Math.min(...w.map((x) => x[1])), right: Math.max(...w.map((x) => x[2])) };
  };
  const size = (file) => tool('pdfinfo', file).match(/Page size:\s+([\d.]+) x ([\d.]+)/).slice(1).map((n) => Math.round(n));

  writeFileSync(vault + '/notes/icon.png', readFileSync(repo + '/src-tauri/icons/128x128.png'));
  const long = Array.from({ length: 90 }, (_, i) => `Paragraph ${i + 1} ` + 'with enough words to fill its line and wrap on to the next one. '.repeat(3)).join('\n\n');
  await show('# Printed title\n\nSome **bold** text[^1].\n\n![pic](icon.png)\n\n' + long + '\n\nThe very end.\n\n[^1]: A footnote.');
  const out = home + '/My export é.pdf';
  const r = await pdf(out);
  ok('the PDF is written, with no print window to answer', r === 'ok' && existsSync(out) && readFileSync(out).subarray(0, 5).toString() === '%PDF-', r);
  const text = tool('pdftotext', '-layout', out, '-');
  ok('it holds the whole note', text.includes('Printed title') && text.includes('Paragraph 90') && text.includes('The very end.') && text.includes('A footnote.'), text.slice(0, 300));
  ok('and none of the app around it', !/Rendered|Outline|OUTLINE|UTF-8/.test(text), text.slice(0, 300));
  ok('over several pages', +tool('pdfinfo', out).match(/Pages:\s+(\d+)/)[1] >= 4, tool('pdfinfo', out));
  ok('with its picture', tool('pdfimages', '-list', out).split('\n').length > 3, tool('pdfimages', '-list', out));
  ok('Letter paper', JSON.stringify(size(out)) === '[612,792]', size(out));
  let b = box(out);
  ok('0.75 inch margins', Math.abs(b.left - 0.75) < 0.06 && b.top > 0.7 && b.top < 1.05 && b.right <= 7.8 && b.right > 7.2, b);
  ok('nothing is left behind', !readdirSync(home).some((x) => x.endsWith('.part')) && await ev(`return document.getElementById('print-root').innerHTML===''`), readdirSync(home));

  // Paper and margins from Preferences.
  await set({ printPaper: 'a4', printMargin: 'wide' });
  const a4 = home + '/a4.pdf';
  await pdf(a4);
  b = box(a4);
  ok('A4 paper', Math.abs(size(a4)[0] - 595) <= 1 && Math.abs(size(a4)[1] - 842) <= 1, size(a4));
  ok('1 inch margins', Math.abs(b.left - 1) < 0.06 && b.top > 0.95 && b.right <= 7.32, b);

  if (process.env.KEEP_PDF) writeFileSync(process.env.KEEP_PDF, readFileSync(out));

  // An older PDF is replaced; one that can't be is left as it was.
  await show('Short now');
  await pdf(a4);
  ok('exporting again replaces the file', tool('pdftotext', a4, '-').trim() === 'Short now', tool('pdftotext', a4, '-').slice(0, 200));
  const bad = await pdf(home + '/no such folder/x.pdf');
  ok('a folder that is not there gives an error', bad.startsWith('error: '), bad);
  mkdirSync(home + '/taken.pdf');
  const taken = await pdf(home + '/taken.pdf');
  ok('so does a name that is taken by a folder, with nothing left over', taken.startsWith('error: ') && !readdirSync(home).some((x) => x.endsWith('.part')), [taken, readdirSync(home)]);
  await pdf(out);
  ok('and exporting still works after errors', tool('pdftotext', out, '-').trim() === 'Short now');
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
