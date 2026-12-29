import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, remoteImages: false, templatePlacesAsked: { [vault]: true } }));
const f = vault + '/table.md';
const T0 = '# Table\n\nabove\n\n| Name | City |\n| --- | --- |\n| Ann | Oslo |\n| Bob | Rome |\n\nbelow\n';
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
  const dirty = (f) => ev(`return window.forgePad.tabs.find(t=>t.path===arguments[0]).dirty`, f);

  await show(f, T0); await until(() => ev(`return document.querySelectorAll('.cm-lp-block td').length===4`), 'table drawn'); await settled();
  const act = (actions) => call('POST', `/session/${sid}/actions`, { actions });
  const box = (js) => ev(`const r=(${js}).getBoundingClientRect();return [Math.round(r.left+r.width/2),Math.round(r.top+r.height/2)]`);
  const mouse = (steps) => act([{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: steps }]);
  const click = async (js) => { const [x, y] = await box(js); await mouse([{ type: 'pointerMove', duration: 0, x, y }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]); await settled(); };
  const keys = async (list) => { await act([{ type: 'key', id: 'k', actions: list }]); await settled(); };
  const type = (t) => keys([...t].flatMap((c) => [{ type: 'keyDown', value: c }, { type: 'keyUp', value: c }]));
  const chord = (m, k) => keys([{ type: 'keyDown', value: m }, { type: 'keyDown', value: k }, { type: 'keyUp', value: k }, { type: 'keyUp', value: m }]);
  const TAB = '\uE004', CTRL = '\uE009', ALT = '\uE00A', ENTER = '\uE007', UP = '\uE013', END = '\uE010';
  const td = (r, c) => `document.querySelector('.cm-lp-block table').rows[${r}].cells[${c}]`;
  const drawn = () => ev(`return !!document.querySelector('.cm-lp-block table')`);
  const rows = async () => (await doc()).split('\n').filter((l) => l.startsWith('|')).map((l) => l.split('|').slice(1, -1).map((x) => x.trim()).join(','));
  ok('opening changes nothing', (await doc()) === T0 && !(await dirty(f)));
  await click(td(1, 0)); ok('a click opens the cell, table stays drawn', (await drawn()) && await ev(`return !!document.querySelector('.cm-lp-cell .cm-content')&&document.querySelector('.cm-lp-cell .cm-content')===document.activeElement`));
  await keys([{ type: 'keyDown', value: END }, { type: 'keyUp', value: END }]); await type('a'); ok('typing edits just that cell', (await rows()).join(' ') === 'Name,City ---,--- Anna,Oslo Bob,Rome', await rows());
  await type('é'); await type('ü'); ok('accented characters', (await rows())[2] === 'Annaéü,Oslo', await rows());
  await type(TAB); await type('X|y'); ok('Tab goes to the next cell; | is written \\|', (await doc()).includes('| X\\|y |'), await doc());
  await chord(CTRL, ENTER); await type('new'); ok('Ctrl+Enter adds a row', (await rows()).length === 5 && (await doc()).includes('new'), await rows());
  await chord(CTRL, 'z'); await chord(CTRL, 'z'); await chord(CTRL, 'z'); ok('undo works from a cell', !(await doc()).includes('new'), await doc()); 
  await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:arguments[0]},selection:{anchor:0}})`, T0); await settled();
  await click(td(2, 0)); await chord(ALT, UP); ok('Alt+Up moves the row', (await rows()).join(' ') === 'Name,City ---,--- Bob,Rome Ann,Oslo', await rows());
  const [gx, gy] = await box(`document.querySelector('.cm-lp-grip.byrow')`), [, ty] = await box(td(2, 0));
  await mouse([{ type: 'pointerMove', duration: 0, x: gx, y: gy }, { type: 'pointerDown', button: 0 }, { type: 'pointerMove', duration: 150, x: gx, y: Math.round((gy + ty) / 2) }, { type: 'pointerMove', duration: 150, x: gx, y: ty + 6 }, { type: 'pause', duration: 100 }, { type: 'pointerUp', button: 0 }]); await settled();
  ok('dragging the row handle moves the row', (await rows()).join(' ') === 'Name,City ---,--- Ann,Oslo Bob,Rome', await rows());
  await click(`document.querySelector('.cm-lp-grip.bycol')`); ok('clicking the column handle opens its menu', await ev(`return /Add column right/.test(document.querySelector('.popup:not([hidden])')?.textContent||'')`));
  await settled(); writeFileSync(`${S}/table26.png`, Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64'));
  await type('\uE00C'); await run('file.save'); await until(async () => !(await dirty(f)), 'saved'); ok('saved file matches the editor', readFileSync(f, 'utf8') === await doc(), readFileSync(f, 'utf8'));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
