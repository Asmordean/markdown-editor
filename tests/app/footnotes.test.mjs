// Footnotes in Rendered mode, tables, canvas cards, print, HTML export and Word export.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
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
  const lines = () => ev(`return [...document.querySelectorAll('#pane-a .cm-line')].map((l)=>l.textContent)`);

  const caret = (pos) => ev(`window.forgePad.view.dispatch({selection:{anchor:arguments[0]}})`, pos);
  const head = () => ev(`return window.forgePad.view.state.selection.main.head`);
  const key = (k, code, mod = {}) => ev(`document.querySelector('#pane-a .cm-content').dispatchEvent(new KeyboardEvent('keydown',{key:arguments[0],code:arguments[1],bubbles:true,cancelable:true,...arguments[2]}))`, k, code, mod);
  const note = 'First[^1] and named[^why], none[^x].\n\n[^1]: The *first* one.\n[^why]: Because.\n\n    Second paragraph.\n\nAfter, again[^1].';

  await show(note);
  let l = await lines();
  ok('marks show as numbers, in the order they are used', l[0].startsWith('First1 and named2'), l);
  ok('a mark with no footnote stays as text', l[0].endsWith('none[^x].'), l);
  ok('footnotes show their number and text', l.includes('1.The first one.↩\ufe0e') && l.includes('2.Because.'), l);
  ok('only the first has a line above it', await ev(`return [...document.querySelectorAll('#pane-a .cm-lp-fnfirst')].map((x)=>x.textContent[0]).join()`) === '1');
  ok('a second paragraph has no spaces before it, and is part of the footnote', await ev(`return [...document.querySelectorAll('#pane-a .cm-lp-fndef')].some((x)=>x.textContent.startsWith('Second paragraph.'))`), l);
  ok('text after it is not', await ev(`return ![...document.querySelectorAll('#pane-a .cm-lp-fndef')].some((x)=>x.textContent.startsWith('After'))`), l);
  await caret(note.indexOf('^1') + 1); await nap(60);
  ok('the caret in a mark shows its Markdown', (await lines())[0].startsWith('First[^1] and named2'), await lines());
  await key('Enter', 'Enter', { ctrlKey: true });
  ok('Ctrl+Enter goes to the footnote', await until(async () => (await head()) === note.indexOf('[^1]:'), 'there', 3000).catch(() => false), await head());
  await caret(note.indexOf('[^1]:') + 2);
  await key('Enter', 'Enter', { ctrlKey: true });
  ok('and from there back to its line', await until(async () => (await head()) === 0, 'back', 3000).catch(() => false), await head());
  // The arrow after the second footnote, then a real Ctrl+click on its number.
  await caret(note.length); await nap(60);
  await ev(`[...document.querySelectorAll('#pane-a .cm-lp-fnback')][1].dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0}))`);
  ok('the arrow goes back to the text', await until(async () => (await head()) === 0, 'arrow', 3000).catch(() => false), await head());
  await caret(note.length); await nap(60);
  await ev(`const e=document.querySelectorAll('#pane-a .cm-lp-fnref')[1],b=e.getBoundingClientRect();e.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0,ctrlKey:true,clientX:b.left+b.width/2,clientY:b.top+b.height/2}))`);
  ok('Ctrl+click on a number goes to its footnote', await until(async () => (await head()) === note.indexOf('[^why]:'), 'click', 3000).catch(() => false), await head());
  await ev(`window.forgePad.view.dispatch({changes:{from:0,insert:'Before[^why]. '}})`); await nap(100);
  ok('using a footnote earlier numbers them again', (await lines())[0].startsWith('Before1. First2 and named1'), await lines());
  await show(note);
  await ev(`const v=window.forgePad.view,i=v.state.doc.toString().indexOf('[^why]:');v.dispatch({changes:{from:i,to:i+8},selection:{anchor:v.state.doc.length-8}})`); await nap(100);
  ok('deleting a footnote turns its mark back into text', (await lines())[0].includes('named[^why]'), await lines());
  await show('|a|\n|-|\n|cell[^1] [^x]|\n\n[^1]: In a table.');
  ok('marks in a table', await ev(`const td=document.querySelector('#pane-a .cm-lp-block td');return td.querySelector('sup')?.textContent==='1'&&td.textContent==='cell1 [^x]'`));
  await show('see[^1]\n\n[^1]: note');
  ok('a one-word footnote is not a link', await ev(`return document.querySelectorAll('#pane-a .cm-lp-link').length`) === 0);
  await show(note);
  ok('drawing leaves the note as it was', (await ev(`return window.forgePad.view.state.doc.toString()`)).trim() === note);

  // ---- HTML (print and PDF use the same page)
  const wait = (script, ...args) => call('POST', `/session/${sid}/execute/async`, { script: `const d=arguments[arguments.length-1];(async()=>{${script}})().then(d,(e)=>d('error: '+e))`, args });
  const html = await wait(`return window.forgePad.standaloneHtml(arguments[0],'md','n',{})`, note);
  const page = await ev(`const p=new DOMParser().parseFromString(arguments[0],'text/html'),a=[...p.querySelectorAll('.footnote-ref a')];return {marks:a.map((x)=>x.textContent),work:a.every((x)=>p.getElementById(x.getAttribute('href').slice(1))),notes:[...p.querySelectorAll('.footnotes li')].map((x)=>x.textContent.replace(/\\s+/g,' ').trim()),back:[...p.querySelectorAll('.footnote-backref')].every((x)=>p.getElementById(x.getAttribute('href').slice(1)))}`, html);
  ok('HTML: numbered marks, a used one twice', JSON.stringify(page.marks) === '["1","2","1"]', page);
  ok('HTML: the footnotes are at the end, whole', page.notes.length === 2 && page.notes[0].startsWith('The first one.') && page.notes[1].includes('Second paragraph.'), page);
  ok('HTML: links to them and back work', page.work && page.back, page);

  // ---- Word
  const chunks = readdirSync(repo + '/dist/assets').filter((x) => /^docx.*\.js$/.test(x));
  const b64 = await wait(`for (const c of arguments[2]) { const m = await import('/assets/' + c); if (m.markdownToDocx) return m.markdownToDocx(arguments[0], { title: 'n', path: arguments[1] }); } return 'error: no Word export in the build'`, note, f, chunks);
  const zip = Buffer.from(b64, 'base64'), files = {};
  for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0 && zip.readUInt32LE(at) === 0x02014b50;) {
    const size = zip.readUInt32LE(at + 20), nl = zip.readUInt16LE(at + 28), from = zip.readUInt32LE(at + 42);
    const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28), raw = zip.subarray(start, start + size);
    files[zip.toString('utf8', at + 46, at + 46 + nl)] = zip.readUInt16LE(at + 10) ? inflateRawSync(raw) : raw;
    at += 46 + nl + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  const text = files['word/document.xml']?.toString() || '', feet = files['word/footnotes.xml']?.toString() || '';
  ok('Word: real footnotes, one mark each', (text.match(/<w:footnoteReference /g) || []).length === 2 && feet.includes('Because.') && feet.includes('Second paragraph.'), { b64: String(b64).slice(0, 200), feet: feet.slice(-600) });
  ok('Word: they are not repeated in the text', !text.includes('Because.'));

  // ---- canvas cards
  const cv = vault + '/notes/c.canvas';
  writeFileSync(cv, JSON.stringify({ nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: 240, height: 200, text: 'Card[^1]\n\n[^1]: Its note.' }], edges: [] }));
  await ev(`void window.forgePad.openPaths([arguments[0]])`, cv);
  const card = await until(() => ev(`const b=document.querySelector('[data-id=a] .cv-body');return b&&{sup:b.querySelector('sup')?.textContent,note:b.querySelector('.footnotes li')?.textContent.trim(),links:b.querySelectorAll('a').length}`), 'card').catch(() => ({}));
  ok('canvas: a card shows its footnotes', card.sup === '1' && card.note === 'Its note.' && card.links === 0, card);
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
