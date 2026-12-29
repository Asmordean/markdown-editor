import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, remoteImages: false, templatePlacesAsked: { [vault]: true } }));
const f = vault + '/paste.md';
const T0 = '# Paste\n\nstart\n\n```js\nlet a = 1;\n```\n\nend\n';
writeFileSync(f, T0);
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
  const run = (x) => ev(`void window.forgePad.run(arguments[0])`, x);
  const doc = () => ev(`return window.forgePad.view.state.doc.toString()`);
  const settled = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];let n=30;const f=()=>n--?requestAnimationFrame(f):d(true);f()', args: [] });
  const show = async (f, text) => { await ev(`void window.forgePad.openPaths([arguments[0]])`, f); await until(async () => (await doc()) === text || (await ev(`return document.querySelector('.tab.active')?.textContent||''`)).includes(f.split('/').pop()), 'opened ' + f); await run('view.rendered'); };
  const chordUndo = () => call('POST', `/session/${sid}/actions`, { actions: [{ type: 'key', id: 'k', actions: [{ type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value: 'z' }, { type: 'keyUp', value: 'z' }, { type: 'keyUp', value: '\uE009' }] }] });
  const dirty = (f) => ev(`return window.forgePad.tabs.find(t=>t.path===arguments[0]).dirty`, f);

  await show(f, T0); await run('view.source'); await settled();
  const paste = (html, text, at) => ev(`const v=window.forgePad.view,d=v.state.doc.toString();v.focus();v.dispatch({selection:{anchor:arguments[2]==='end'?d.length:d.indexOf(arguments[2])}});
    const dt=new DataTransfer();dt.setData('text/html',arguments[0]);dt.setData('text/plain',arguments[1]);
    const e=new Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(e,'clipboardData',{value:dt});v.contentDOM.dispatchEvent(e);return e.defaultPrevented`, html, text, at);
  const reset = async () => { await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:arguments[0]}})`, T0); await settled(); };
  const added = async () => { const d = await doc(); return d.slice(d.indexOf('end\n') + 4); };
  await paste('<h2>Title</h2><p><b>bold</b> and <a href="https://example.org/a">link</a></p><ul><li>one</li><li>two</li></ul>', 'Title\nbold and link\none\ntwo', 'end'); await settled();
  let a = await added();
  ok('a web page becomes Markdown', /## Title/.test(a) && a.includes('**bold**') && a.includes('[link](https://example.org/a)') && /^[-*] one$/m.test(a), a);
  await chordUndo(); await settled(); ok('one undo takes the paste back', (await doc()) === T0, await doc());
  await reset();
  await paste('<table><tr><td>Name</td><td>Qty</td></tr><tr><td>Apples</td><td>3</td></tr></table>', 'Name\tQty\nApples\t3', 'end'); await settled();
  a = await added(); ok('spreadsheet cells become a table', /\|\s*Name\s*\|\s*Qty\s*\|/.test(a) && /\|\s*Apples\s*\|\s*3\s*\|/.test(a), a);
  await reset();
  await ev(`window.__pwn=0`);
  await paste('<p><b>x</b><script>window.__pwn=1</script><a href="javascript:window.__pwn=2">bad</a><img src="x" onerror="window.__pwn=3"><iframe src="https://example.org"></iframe></p>', 'x bad', 'end'); await settled(); await new Promise((r) => setTimeout(r, 500));
  a = await added(); ok('nothing in pasted HTML runs, and no javascript: link comes through', (await ev(`return window.__pwn`)) === 0 && !/javascript:|<script|onerror|iframe/i.test(a), [await ev(`return window.__pwn`), a]);
  await reset();
  await paste('<p><b>bold</b> text</p>', 'bold text', 'a = 1'); await settled();
  ok('a paste into a code block goes in as plain text', (await doc()).includes('let bold texta = 1;'), await doc());
  await reset();
  await ev(`window.forgePad.settings.pasteMarkdown=false`);
  await paste('<p><b>bold</b> text</p><ul><li>one</li></ul>', 'bold text\none', 'end'); await settled();
  a = await added(); ok('with the preference off, plain text goes in', !a.includes('**') && a.includes('bold text'), a);
  await ev(`window.forgePad.settings.pasteMarkdown=true`); await reset();
  await paste('<p><a href="/wiki/Markdown">Markdown</a>, <a href="page.html">page</a>, <a href="#top">top</a>, <b>and</b> <a href="https://example.org/x">full</a></p>', 'Markdown, page, top, and full', 'end'); await settled();
  a = await added(); ok('only full addresses stay links; partial ones keep their text', a.includes('Markdown, page, top,') && !/\]\((\/wiki|page\.html|#top)/.test(a) && a.includes('[full](https://example.org/x)'), a);
  await reset();
  // A page copied in a real browser: the page's address is on the clipboard too, as Firefox and Chromium each write it.
  const gtk = (code, ...args) => ['python3', ['-c', `import gi, sys\ngi.require_version('Gtk', '3.0')\nfrom gi.repository import Gtk, Gdk\n${code}`, ...args]];
  if (spawnSync(...gtk('')).status === 0) {
    const html = '<p><a href="/wiki/Markdown">Markdown</a>, <a href="page.html">page</a>, <a href="#top">top</a>, <a href="javascript:alert(1)">bad</a>, <a href="https://example.org/x">full</a></p>';
    for (const [name, type, enc] of [['Firefox', 'text/x-moz-url-priv', 'utf-16-le'], ['Chromium', 'chromium/x-source-url', 'utf-8']]) {
      for (const [address, want] of [['https://e.example/wiki/Main', '[Markdown](https://e.example/wiki/Markdown), [page](https://e.example/wiki/page.html), [top](https://e.example/wiki/Main#top), bad, [full](https://example.org/x)'], ['file:///home/me/page.html', 'Markdown, page, top, bad, [full](https://example.org/x)']]) {
        const owner = spawn(...gtk(`html, kind, url = sys.argv[1], sys.argv[2], sys.argv[3].encode(sys.argv[4])
w = Gtk.Invisible()
def give(w, sel, info, time):
    if info == 1: sel.set(Gdk.Atom.intern('text/html', False), 8, html.encode())
    elif info == 2: sel.set(Gdk.Atom.intern(kind, False), 8, url)
    else: sel.set_text('Markdown, page, top, bad, full', -1)
w.connect('selection-get', give)
a = Gdk.SELECTION_CLIPBOARD
Gtk.selection_owner_set(w, a, 0)
for t, i in (('text/html', 1), (kind, 2), ('UTF8_STRING', 3)): Gtk.selection_add_target(w, a, Gdk.Atom.intern(t, False), i)
print('ready', flush=True)
Gtk.main()`, html, type, address, enc), { stdio: ['ignore', 'pipe', 'inherit'] });
        await new Promise((r) => { owner.stdout.once('data', r); owner.once('exit', r); });
        await new Promise((r) => setTimeout(r, 200));
        await ev(`const v=window.forgePad.view;v.focus();v.dispatch({selection:{anchor:v.state.doc.length}})`);
        await call('POST', `/session/${sid}/actions`, { actions: [{ type: 'key', id: 'k', actions: [{ type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value: 'v' }, { type: 'keyUp', value: 'v' }, { type: 'keyUp', value: '\uE009' }] }] });
        await until(async () => (await added()) !== '', 'pasted', 4000).catch(() => {}); await settled();
        a = await added();
        ok(`${name}: partial links ${address.startsWith('https') ? 'get the page’s address' : 'from a page on this computer stay text'}`, a.trim() === want, a);
        owner.kill(); await reset();
      }
    }
  } else console.log('(no python3 with GTK: the browser clipboard checks were left out)');
  ok('nothing was written to disk without saving', readFileSync(f, 'utf8') === T0);
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
