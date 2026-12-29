import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const web = createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'image/png' }); r.end(png); });
await new Promise((r) => web.listen(0, '127.0.0.1', r));
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, remoteImages: false, templatePlacesAsked: { [vault]: true } }));
writeFileSync(vault + '/here.png', png);
const a = vault + '/missing.md', b = vault + '/web.md', c = vault + '/good.md';
const A = '# Missing\n\ntext\n\n![my cat](gone.png)\n\nafter\n', B = `# Web\n\ntext\n\n![chart](http://127.0.0.1:${web.address().port}/x.png)\n\nafter\n`, C = '# Good\n\ntext\n\n![ok](here.png)\n\nafter\n';
writeFileSync(a, A); writeFileSync(b, B); writeFileSync(c, C);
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
  const dirty = (f) => ev(`return window.forgePad.tabs.find(t=>t.path===arguments[0]).dirty`, f);

  await show(c, C); await until(() => ev(`return document.querySelector('.cm-lp-img')?.naturalWidth>0`), 'good picture drawn'); await settled();
  ok('a picture that exists is drawn, note unchanged', (await doc()) === C && !(await dirty(c)), await doc());

  await show(a, A); await until(async () => (await ev(`return document.querySelector('.cm-content').textContent`)).match(/\[image[^\]]*(my cat|gone\.png)[^\]]*\]/) || (await doc()) !== A, 'placeholder or a changed note'); await settled(); console.log('shown:', (await ev(`return document.querySelector('.cm-content').textContent`)).match(/\[image[^\]]*\]/)?.[0]);
  ok('missing picture: link kept in the note', (await doc()) === A, await doc());
  ok('missing picture: tab not marked as changed', !(await dirty(a)));
  await run('file.save'); await until(async () => !(await dirty(a)), 'saved');
  ok('missing picture: file on disk kept after saving', readFileSync(a, 'utf8') === A, readFileSync(a, 'utf8'));

  await show(b, B); await until(() => ev(`return !!document.querySelector('.cm-lp-remote')`), 'click to load'); await settled();
  ok('web picture waits for a click, note unchanged', (await doc()) === B, await doc());
  await ev(`document.querySelector('.cm-lp-remote').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`); await settled();
  ok('web picture: link kept after the click', (await doc()) === B, await doc());
  ok('web picture: drawn after the click', await ev(`return document.querySelector('.cm-lp-img')?.naturalWidth>0`));
  await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:v.state.doc.length,insert:'more\\n'}})`); await settled();
  ok('typing afterwards only adds the typed text', (await doc()) === B + 'more\n', await doc());
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; web.close(); }
process.exit(fails ? 1 : 0);
