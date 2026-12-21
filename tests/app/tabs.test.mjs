// Tabs: the changed dot follows undo (#39), Open containing folder (#40), dragging to reorder (#41).
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, defaultMode: 'source', checkUpdates: false, historyEnabled: false, remoteImages: false, templatePlacesAsked: { [vault]: true } }));
const files = ['one', 'two', 'three'].map((n) => `${vault}/${n}.md`);
files.forEach((p) => writeFileSync(p, `# ${p.split('/').pop()}\n\ntext\n`));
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
  const settled = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];let n=20;const f=()=>n--?requestAnimationFrame(f):d(true);f()', args: [] });
  const act = async (actions) => { await call('POST', `/session/${sid}/actions`, { actions }); await settled(); };
  const mouse = (steps) => act([{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: steps }]);
  // Typing, undo and Esc go to the app directly, not as keys: with several test apps open,
  // another window can have the keyboard.
  const type = async (t) => { await ev(`const v = window.forgePad.view, at = v.state.selection.main.head; v.dispatch({ changes: { from: at, insert: arguments[0] }, selection: { anchor: at + arguments[0].length }, userEvent: 'input.type' })`, t); await settled(); };
  const cmd = async (c) => { await run(c); await settled(); };
  const esc = async () => { await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`); await settled(); };
  const names = () => ev(`return [...document.querySelectorAll('.tab .nm')].map((e) => e.textContent.replace('.md', '')).join(' ')`);
  const dot = () => ev(`return document.querySelector('.tab.active').classList.contains('dirty')`);
  const tab = (i) => ev(`const r = document.querySelectorAll('.tab')[arguments[0]].getBoundingClientRect(); return { left: Math.round(r.left + 14), mid: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }`, i);

  await ev(`void window.forgePad.openPaths(arguments[0])`, files);
  await until(async () => (await names()) === 'one two three', 'three tabs'); await settled();

  await ev(`window.forgePad.view.focus()`);
  await type('a'); ok('typing shows the dot', await dot());
  await cmd('edit.undo'); ok('undo back to the saved text clears it', !(await dot()));
  await type('b'); await run('file.save'); await until(async () => !(await dot()), 'saved');
  await cmd('edit.undo'); ok('undo past the save shows it', await dot());
  await cmd('edit.redo'); ok('redo to the saved text clears it', !(await dot()));

  const first = await tab(0), last = await tab(2);
  const drag = (from, to, end) => mouse([{ type: 'pointerMove', duration: 0, x: from.left, y: from.y }, { type: 'pointerDown', button: 0 }, { type: 'pointerMove', duration: 200, x: Math.round((from.left + to) / 2), y: from.y }, { type: 'pointerMove', duration: 200, x: to, y: from.y }, ...end]);
  const up = { type: 'pointerUp', button: 0 };
  // The tests share one screen and pointer, so with other test apps open a drag can now and then
  // see another app's pointer and fail: the runner then runs this file again by itself.
  await drag(first, last.mid + 8, [up]); ok('dragging moves the first tab to the end', (await names()) === 'two three one', await names());
  ok('the dragged tab is the current one, with its own text', (await ev(`return window.forgePad.view.state.doc.line(1).text`)) === '# one.md');
  await drag(await tab(2), 2, []); ok('the others make room while it is dragged', await ev(`return [...document.querySelectorAll('.tab')].every((t) => t.style.transform) && !!document.querySelector('.tab-gap')`));
  await esc(); await mouse([up]); ok('Esc puts it back', (await names()) === 'two three one' && !(await ev(`return !!document.querySelector('.tab-gap, .tab.dragging')`)), await names());

  const at = await tab(0);
  await mouse([{ type: 'pointerMove', duration: 0, x: at.left, y: at.y }, { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }]);
  ok('the tab menu has Open containing folder', await ev(`return /Open containing folder/.test(document.querySelector('.popup:not([hidden])')?.textContent || '')`));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
