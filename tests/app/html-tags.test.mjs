// HTML tags in Rendered mode, tables and canvas cards: what's drawn, what stays as source, and that
// nothing in a note's HTML runs or restyles the app.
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
  const q = (sel, prop = 'textContent') => ev(`return [...document.querySelectorAll('#pane-a '+arguments[0])].map((x)=>x[arguments[1]])`, sel, prop);
  const count = async (sel) => (await q(sel)).length;

  await show('H<sub>2</sub>O and x<sup>2</sup>, <kbd>Ctrl</kbd>, <mark>lit</mark>, <u>under</u>, <b>bold *both*</b>');
  let l = await lines();
  ok('tags around text are hidden', l[0] === 'H2O and x2, Ctrl, lit, under, bold both', l[0]);
  ok('and their text gets its look', JSON.stringify([await q('.cm-lp-sub'), await q('.cm-lp-sup'), await q('.cm-lp-kbd'), await q('.cm-lp-hl'), await q('.cm-lp-u')]) === '[["2"],["2"],["Ctrl"],["lit"],["under"]]');
  await caret(3);
  l = await lines();
  ok('the caret in one shows its tags', l[0].startsWith('H<sub>2</sub>O'), l[0]);

  await show('one<br>two<br/>three');
  ok('<br> breaks the line', await count('.cm-line br') >= 2 && (await lines())[0] === 'onetwothree', await lines());

  await show('a <sub>never closed, a < b > c, <custom>x</custom> and `<sub>x</sub>`');
  l = await lines();
  ok('unclosed and unknown tags, and code, stay as typed', l[0].includes('<sub>never closed') && l[0].includes('<custom>x</custom>') && l[0].endsWith('<sub>x</sub>'), l[0]);

  await show('before <!-- a remark --> after');
  l = await lines();
  ok('a comment still shows as source', l[0] === 'before <!-- a remark --> after', l[0]);

  await show('Pic <img src="here.png" width="50" alt="a pic"> end\n\n<img src="here.png" width="40%">\n\n- <img src="here.png" width="30">');
  await until(async () => await count('img.cm-lp-img') === 3, 'three pictures');
  ok('<img> shows with its width', JSON.stringify(await ev(`return [...document.querySelectorAll('#pane-a img.cm-lp-img')].map((i)=>i.style.width)`)) === '["50px","40%","30px"]', await ev(`return [...document.querySelectorAll('#pane-a img.cm-lp-img')].map((i)=>i.outerHTML)`));

  await show('<img src="https://example.com/a.png" width="50">\n\ntext <img src="https://example.com/b.png">');
  ok('web pictures follow the note\'s setting', await count('img:not(.cm-widgetBuffer)') === 0 && await count('.cm-lp-remote, .cm-lp-imgalt') >= 2, await q('.cm-line, .cm-lp-html', 'outerHTML'));

  await show('<div align="center">\n  <h2>Title</h2>\n  <p>Some <b>bold</b><br>text</p>\n</div>\n\nafter');
  ok('a block of HTML is drawn', JSON.stringify(await q('.cm-lp-html h2')) === '["Title"]' && await count('.cm-lp-html b') === 1, await q('.cm-lp-html', 'innerHTML'));
  ok('centred', await ev(`return getComputedStyle(document.querySelector('#pane-a .cm-lp-html h2')).textAlign`) === 'center');
  ok('without blank lines between its tags', await ev(`const b=document.querySelector('#pane-a .cm-lp-html'),h=(s)=>b.querySelector(s).getBoundingClientRect();return h('p').top-h('h2').bottom<30&&b.getBoundingClientRect().height<140`), await ev(`return document.querySelector('#pane-a .cm-lp-html').getBoundingClientRect().height`));
  await caret(8);
  ok('the caret in it shows its source', await count('.cm-lp-html') === 0 && (await lines())[0] === '<div align="center">', await lines());

  // One block's tags closed in a later one: drawn halves would mislead.
  await show('<details>\n<summary>More</summary>\n\n**inside**\n\n</details>');
  l = await lines();
  ok('a block closed further on stays as source', await count('.cm-lp-html') === 0 && l.includes('<details>') && l.includes('</details>'), l);
  await show('<details>\n<summary>More</summary>\nhidden text\n</details>');
  ok('a whole one is drawn, closed', await ev(`return document.querySelector('#pane-a .cm-lp-html details')?.open`) === false);

  // Nothing runs, and nothing reaches the app's own look.
  await show('<div onclick="window.pwned=1" style="position:fixed;inset:0" class="app" id="x">hi<img src="nope.png" onerror="window.pwned=2"></div>\n\nx <img src="nope2.png" onerror="window.pwned=3"> <b onclick="window.pwned=4" style="position:fixed">y</b>\n\n<div><a href="javascript:window.pwned=5">link</a></div>');
  await nap(300);
  const html = (await q('.cm-lp-html', 'innerHTML')).join('');
  ok('handlers, styles, classes and script links are dropped', html.includes('hi') && !/onclick|onerror|position|class="app"|id="x"|javascript:/i.test(html), html);
  ok('and nothing ran', await ev(`return window.pwned === undefined`));
  for (const bad of ['<script>window.pwned=6</script>', '<style>body{display:none}</style>', '<iframe src="https://example.com"></iframe>', '<div><svg onload="window.pwned=7"></svg></div>', '<form action="https://example.com"><input name="a"></form>']) {
    await show(bad);
    ok(`${bad.slice(0, 9)}… stays as source`, await count('.cm-lp-html') === 0 && (await lines())[0] === bad, await lines());
  }
  await nap(100);
  ok('still nothing ran', await ev(`return window.pwned === undefined`));

  await show('| A | B |\n|---|---|\n| H<sub>2</sub>O<br>two | <kbd>Tab</kbd> <img src="here.png" width="20"> |');
  await until(async () => await count('.cm-lp-block td img') === 1, 'picture in the table');
  ok('tags work in tables', JSON.stringify([await q('td sub'), await q('td kbd'), await ev(`return document.querySelector('#pane-a td img').style.width`)]) === '[["2"],["Tab"],"20px"]', await q('table', 'innerHTML'));

  // Links go through the app.
  await ev(`window.links=[];window.addEventListener('fp-link',(e)=>{window.links.push(e.detail.url);e.stopImmediatePropagation()},true)`);
  await show('<div><a href="https://example.com/x">site</a></div>');
  const href = await ev(`return location.href`);
  await ev(`const a=document.querySelector('#pane-a .cm-lp-html a');for(const t of ['mousedown','mouseup','click'])a.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,ctrlKey:true,button:0}))`);
  ok('Ctrl+click on a link in a block goes through the app', JSON.stringify(await ev(`return window.links`)) === '["https://example.com/x"]' && await ev(`return location.href`) === href, await ev(`return window.links`));

  if (process.env.KEEP_SHOT) {
    await show('# HTML in a note\n\nWater is H<sub>2</sub>O and area is m<sup>2</sup>. Press <kbd>Ctrl</kbd>+<kbd>S</kbd>, <mark>marked</mark>, <u>underlined</u>, <small>small</small>.\nFirst line<br>second line\n\n<div align="center">\n  <h2>Centred</h2>\n  <p>With <b>bold</b> text</p>\n</div>\n\n<details>\n<summary>More</summary>\nhidden\n</details>\n\n| A | B |\n|---|---|\n| H<sub>2</sub>O | <kbd>Tab</kbd> |');
    await nap(300);
    writeFileSync(process.env.KEEP_SHOT, Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64'));
  }

  // Text is never changed by drawing it.
  const src = 'a<br>b <sub>c</sub>\n\n<div>d</div>\n\n\n\n';
  await show(src.trimEnd());
  ok('the note\'s text is untouched', await ev(`return window.forgePad.view.state.doc.toString()`) === src.trimEnd() + '\n\n\n');

  // ---- Word
  const chunks = readdirSync(repo + '/dist/assets').filter((x) => /^docx.*\.js$/.test(x));
  const word = async (note) => {
    const b64 = await call('POST', `/session/${sid}/execute/async`, { script: `const d=arguments[arguments.length-1];(async()=>{for(const c of arguments[2]){const m=await import('/assets/'+c);if(m.markdownToDocx)return m.markdownToDocx(arguments[0],{title:'n',path:arguments[1]})}return 'error: no Word export in the build'})().then(d,(e)=>d('error: '+(e?.stack||e)))`, args: [note, f, chunks] });
    if (b64.startsWith('error')) throw Error(b64);
    const zip = Buffer.from(b64, 'base64'), files = {};
    for (let at = zip.indexOf('PK\x01\x02', 0, 'latin1'); at >= 0 && zip.readUInt32LE(at) === 0x02014b50;) {
      const size = zip.readUInt32LE(at + 20), nl = zip.readUInt16LE(at + 28), from = zip.readUInt32LE(at + 42);
      const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28), raw = zip.subarray(start, start + size);
      files[zip.toString('utf8', at + 46, at + 46 + nl)] = zip.readUInt16LE(at + 10) ? inflateRawSync(raw) : raw;
      at += 46 + nl + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
    if (process.env.KEEP_DOCX) writeFileSync(process.env.KEEP_DOCX, zip);
    return files['word/document.xml'].toString();
  };
  /** The runs (or paragraphs) of a document holding some text. */
  const part = (xml, tag, text) => (xml.match(new RegExp(`<w:${tag}>.*?</w:${tag}>`, 'gs')) || []).filter((x) => x.includes(text)).join('');
  let doc = await word('H<sub>low</sub> m<sup>high</sup> <u>under</u> <kbd>Key</kbd> <mark>lit</mark> <b>fat</b> <i>lean</i> <s>gone</s> a<br>b plain\n\nPic <img src="here.png" width="200"> and <a href="https://example.com/w">site</a>\n\n<div align="center">Middle <b>strong</b><img src="here.png" width="50%"></div>\n\nBack left');
  ok('Word: tags around text', part(doc, 'r', 'low<').includes('"subscript"') && part(doc, 'r', 'high<').includes('"superscript"') && part(doc, 'r', 'under<').includes('<w:u ') && part(doc, 'r', 'Key<').includes('Consolas') && part(doc, 'r', 'lit<').includes('FFF0A6') && part(doc, 'r', 'fat<').includes('<w:b/>') && part(doc, 'r', 'lean<').includes('<w:i/>') && part(doc, 'r', 'gone<').includes('<w:strike/>'), doc.slice(-3500));
  ok('Word: and only them', !/subscript|w:u |<w:b\/>|<w:strike\/>/.test(part(doc, 'r', 'plain<')), part(doc, 'r', 'plain<'));
  ok('Word: pictures at their size', JSON.stringify([...doc.matchAll(/<wp:extent cx="(\d+)"/g)].map((m) => m[1] / 9525)) === '[200,288]', [...doc.matchAll(/<wp:extent[^>]*>/g)].map((m) => m[0]));
  ok('Word: a link in HTML', /<w:hyperlink .*?site.*?<\/w:hyperlink>/.test(doc));
  ok('Word: a centred block, and what follows it is not', part(doc, 'p', 'Middle').includes('<w:jc w:val="center"/>') && !part(doc, 'p', 'Back left').includes('w:jc'), part(doc, 'p', 'Middle'));
  doc = await word('<div align="center">\n\n## Wrapped\n\ncentred **too**\n\n</div>\n\nleft again\n\n<ul><li>one</li><li>two<ol><li>deep</li></ol></li></ul>\n\n<table><tr><th>H</th></tr><tr><td align="right">cell</td></tr></table>\n\n<!-- secret > remark -->\n\n<script>alert(1)</script>\n\n<details><summary>More</summary>hidden</details>\n\nthe end');
  ok('Word: Markdown inside a <div align> is aligned until it closes', part(doc, 'p', 'Wrapped').includes('"center"') && part(doc, 'p', 'too<').includes('"center"') && !part(doc, 'p', 'left again').includes('w:jc'));
  ok('Word: lists and tables in HTML', ['one<', 'two<', 'deep<'].every((x) => part(doc, 'p', x).includes('<w:numPr>')) && doc.includes('<w:tbl>') && part(doc, 'p', 'cell<').includes('"right"'), doc.slice(-3500));
  ok('Word: <details> is written out, comments and scripts are not', doc.includes('More<') && doc.includes('hidden<') && doc.includes('the end<') && !/secret|remark|alert/.test(doc));
  if (process.env.WORD_NOTE) await word(process.env.WORD_NOTE);

  // ---- canvas cards
  const cv = vault + '/notes/c.canvas';
  writeFileSync(cv, JSON.stringify({ nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: 300, height: 200, text: 'H<sub>2</sub>O <kbd>Tab</kbd> <img src="notes/here.png" width="25"> <b onclick="window.pwned=8">b</b> <script>window.pwned=9</script>' }], edges: [] }));
  await ev(`void window.forgePad.openPaths([arguments[0]])`, cv);
  const card = await until(() => ev(`const k=[...document.querySelectorAll('kbd')].find((x)=>x.offsetParent&&!x.closest('.cm-editor'));if(!k)return null;const c=k.parentElement;return {sub:c.querySelector('sub')?.textContent,width:c.querySelector('img')?.style.width,html:c.innerHTML}`), 'card');
  ok('canvas cards draw the tags too', card.sub === '2' && card.width === '25px', card);
  ok('safely', !card.html.includes('onclick') && !card.html.includes('<script') && await ev(`return window.pwned === undefined`), card);
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
