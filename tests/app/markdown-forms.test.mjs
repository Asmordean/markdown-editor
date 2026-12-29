// Standard Markdown as other tools write it: every way to write a picture, reference links, escapes,
// quotes and brackets, in Rendered mode, tables, canvas cards, print, HTML export and Word export.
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
  const PIC = `[...document.querySelectorAll('#pane-a .cm-content img:not(.cm-widgetBuffer)')]`;
  const pics = () => ev(`return ${PIC}.map((i)=>({w:i.naturalWidth,alt:i.alt,title:i.title}))`);
  const lines = () => ev(`return [...document.querySelectorAll('#pane-a .cm-line')].map((l)=>l.textContent)`);
  const drawn = async (name, text, want = {}) => {
    await show(text);
    let p = [];
    await until(async () => { p = await pics(); return p.length && p.every((x) => x.w > 0); }, name, 4000).catch(() => {});
    ok(name, p.length === (want.n || 1) && p.every((x) => x.w > 0) && (want.alt == null || p[0].alt === want.alt) && (want.title == null || p[0].title === want.title), { p, lines: await lines() });
  };

  // ---- pictures in Rendered mode
  await drawn('picture with a title', '![alt](here.png "My title")', { alt: 'alt', title: 'My title' });
  await drawn('picture by reference', '![alt][Pic]\n\n[pic]: here.png "Ref title"', { alt: 'alt', title: 'Ref title' });
  await drawn('picture by its own name', '![Logo][]\n\n[logo]: here.png', { alt: 'Logo' });
  await drawn('picture by its own name, short', '![Logo]\n\n[logo]: here.png', { alt: 'Logo' });
  await drawn('picture in a link', '[![alt](here.png)](https://example.com)', { alt: 'alt' });
  ok('picture in a link: no Markdown around it', (await lines())[0] === '', await lines());
  await drawn('picture from the top of the vault', '![r](/images/top.png)');
  await drawn('picture in the folder above', '![r](../images/top.png)');
  await drawn('picture with spaces in its name', '![r](<sub/in sub.png>)');
  await drawn('picture with %20 in its name', '![r](sub/in%20sub.png)');
  await drawn('picture with brackets in its name and text', '![a [b] c](a(1).png)', { alt: 'a [b] c' });
  await drawn('pictures in a table, by reference and from the vault', '|a|\n|-|\n|![x][p] ![y](/images/top.png)|\n\n[p]: here.png "T"', { n: 2, title: 'T' });
  await show(`![far](${home}/outside/far.png)`);
  ok('a full path outside the vault still asks', await until(() => ev(`return !!document.querySelector('#pane-a .cm-lp-picask')`), 'asks', 4000).catch(() => false), await lines());
  await show('![x][p] text');
  ok('a picture naming a missing label stays as text', (await lines())[0] === '![x][p] text', await lines());
  await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:v.state.doc.length,insert:'[p]: here.png\\n'},selection:{anchor:v.state.doc.length}})`);
  ok('and is drawn once the label is written', await until(async () => (await pics())[0]?.w > 0, 'drawn', 4000).catch(() => false), await lines());

  await ev(`const v=window.forgePad.view,t=v.state.doc.toString(),i=t.indexOf('[p]: ');v.dispatch({changes:{from:i,to:i+4}})`);
  ok('and is text again when the label goes', await until(async () => (await lines())[0] === '![x][p] text', 'text', 4000).catch(() => false), await lines());

  // ---- text in Rendered mode
  const reads = async (name, text, want) => { await show(text); const l = await lines(); ok(name, JSON.stringify(l.slice(0, want.length)) === JSON.stringify(want), l); };
  await reads('brackets that are no link keep them', 'list[0] and [x] and [a][b]', ['list[0] and [x] and [a][b]']);
  ok('and look like the text around them', await ev(`return [...document.querySelectorAll('#pane-a .cm-lp-plain, #pane-a .cm-lp-plain *')].every((x)=>{const c=getComputedStyle(x);return c.color===getComputedStyle(x.closest('.cm-line')).color&&c.textDecorationLine==='none'})&&document.querySelectorAll('#pane-a .cm-lp-plain').length>=3`));
  await reads('reference links show their text', '[text][1] [One]\n\n[1]: https://e.co\n[one]: https://e.co', ['text One']);
  await reads('bold and code in a link', '[**b** `c`](https://e.co)', ['b c']);
  await reads('escapes and entities', '\\*not\\* 1\\. &copy; &amp;', ['*not* 1. © &']);
  await reads('address in angle brackets', 'at <https://e.co>', ['at https://e.co']);
  await reads('line ended with a backslash', 'one\\\ntwo', ['one', 'two']);
  await reads('code in a quote', '> ```js\n> let a;\n> ```', ['jsCopy', 'let a;']);
  await show('> one\n> > two');
  ok('a quote in a quote is marked as one', await ev(`return document.querySelectorAll('#pane-a .cm-lp-quotein').length`) === 1);
  const src = 'a \\* [0] &copy; ![x](here.png "T")';
  await show(src);
  ok('drawing leaves the note as it was', (await ev(`return window.forgePad.view.state.doc.toString()`)).trim() === src);

  // ---- print: the page is put together, and the system's print window kept from opening
  const all = '# Größe\n\n![a](here.png "T") ![b](../images/top.png) ![c](/images/top.png) ![d][p]\n\n|l|r|\n|:-|-:|\n|1|2|\n\n3. three\n4. four\n\n[p]: <sub/in sub.png>';
  await show(all);
  await ev(`const raf=window.requestAnimationFrame.bind(window);window.requestAnimationFrame=(f)=>/requestAnimationFrame/.test(String(f))?0:raf(f);void window.forgePad.run('file.print')`);
  const printed = await until(() => ev(`const i=[...document.querySelectorAll('#print-root img')];return i.length&&i.every((x)=>x.complete)&&i.map((x)=>x.naturalWidth)`), 'printed page', 6000).catch(() => []);
  ok('print: all four pictures load', printed.length === 4 && printed.every((w) => w > 0), printed);
  ok('print: columns keep their alignment', await ev(`return document.querySelector('#print-root td:last-child')?.getAttribute('align')`) === 'right');
  await ev(`document.getElementById('print-root').innerHTML=''`);

  // ---- HTML export: addresses that work from where the file is saved
  const wait = (script, ...args) => call('POST', `/session/${sid}/execute/async`, { script: `const d=arguments[arguments.length-1];(async()=>{${script}})().then(d,(e)=>d('error: '+e))`, args });
  const exported = (out) => wait(`return window.forgePad.standaloneHtml(arguments[0],'md','n',{path:arguments[1],out:arguments[2]})`, all, f, out);
  const srcs = (html) => [...html.matchAll(/<img[^>]* src="([^"]*)"/g)].map((m) => m[1]);
  let html = await exported(vault + '/notes/n.html');
  ok('HTML beside the note: addresses as written', JSON.stringify(srcs(html)) === JSON.stringify(['here.png', '../images/top.png', '../images/top.png', 'sub/in%20sub.png']), srcs(html));
  ok('HTML: heading ids match links to them', html.includes('id="größe"'), html.match(/<h1[^>]*>/)?.[0]);
  html = await exported(home + '/out/n.html');
  ok('HTML elsewhere: addresses lead back to the pictures', JSON.stringify(srcs(html)) === JSON.stringify(['../vault/notes/here.png', '../vault/images/top.png', '../vault/images/top.png', '../vault/notes/sub/in%20sub.png']), srcs(html));

  // ---- Word export
  const chunks = readdirSync(repo + '/dist/assets').filter((x) => /^docx.*\.js$/.test(x));
  const b64 = await wait(`for (const c of arguments[2]) { const m = await import('/assets/' + c); if (m.markdownToDocx) return m.markdownToDocx(arguments[0], { title: 'n', path: arguments[1] }); } return 'error: no Word export in the build'`, all, f, chunks);
  const zip = Buffer.from(b64, 'base64'), files = {};
  for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0 && zip.readUInt32LE(at) === 0x02014b50;) {
    const size = zip.readUInt32LE(at + 20), nl = zip.readUInt16LE(at + 28), from = zip.readUInt32LE(at + 42);
    const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28), raw = zip.subarray(start, start + size);
    files[zip.toString('utf8', at + 46, at + 46 + nl)] = zip.readUInt16LE(at + 10) ? inflateRawSync(raw) : raw;
    at += 46 + nl + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  const text = files['word/document.xml']?.toString() || '';
  ok('Word: all four pictures are in the document', (text.match(/<w:drawing>/g) || []).length === 4 && !text.includes('[image:'), { b64: String(b64).slice(0, 200), files: Object.keys(files) });
  ok('Word: the list starts at 3', /<w:start w:val="3"/.test(files['word/numbering.xml']?.toString() || ''));

  // ---- canvas cards
  const cv = vault + '/notes/c.canvas';
  writeFileSync(cv, JSON.stringify({ nodes: ['![a](here.png "T")', '![b](/images/top.png)', '[![c][p]](https://e.co)\n\n[p]: ../images/top.png', '![gone](gone.png)'].map((text, i) => ({ id: 'n' + i, type: 'text', x: i * 260, y: 0, width: 240, height: 120, text })), edges: [] }));
  await ev(`void window.forgePad.openPaths([arguments[0]])`, cv);
  const cards = await until(() => ev(`const i=[...document.querySelectorAll('.cv-body img')];return i.length===3&&i.every((x)=>x.complete)&&i.map((x)=>x.naturalWidth)`), 'cards', 6000).catch(() => []);
  ok('canvas: pictures on cards load', cards.length === 3 && cards.every((w) => w > 0), cards);
  ok('canvas: a missing picture says so', await ev(`return document.querySelector('[data-id=n3] .cv-body').textContent.includes('not found')`));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
