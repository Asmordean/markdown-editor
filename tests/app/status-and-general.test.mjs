// The status bar's texts and their places, zooming with the mouse wheel, and Preferences › General:
// the type new files start as.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', wrap: true, checkUpdates: false, historyEnabled: false, templatePlacesAsked: { [vault]: true } }));
writeFileSync(vault + '/a.txt', 'one two three\nfour five\n');
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise((r) => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
const same = (n, got, want) => ok(n, got === want, { got, want });
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const settled = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];let n=8;const f=()=>n--?requestAnimationFrame(f):d(true);f()', args: [] });
  await ev(`void window.forgePad.openPaths(arguments[0])`, [vault + '/a.txt']);
  await until(() => ev(`return window.forgePad.view.state.doc.toString().startsWith('one')`), 'note open');

  const txt = (id) => ev(`return document.querySelector(arguments[0]).textContent`, id);
  const select = async (a, b) => { await ev(`window.forgePad.view.dispatch({ selection: { anchor: arguments[0], head: arguments[1] } })`, a, b); await settled(); };
  const lefts = () => ev(`return ['st-lang', 'st-ovr', 'st-lines', 'st-words', 'st-pos', 'st-eol', 'st-zoom'].map((i) => Math.round(document.getElementById(i).getBoundingClientRect().left)).join()`);

  // ---- status bar
  ok('no “Source mode” in the status bar', !(await txt('#status')).includes('Source'), await txt('#status'));
  await select(0, 0);
  const before = await lefts();
  same('nothing selected, nothing said', await txt('#st-sel'), '');
  await select(0, 13);
  same('an ordinary selection has its characters', await txt('#st-sel'), '(Selected: 13)');
  await ev(`const v = window.forgePad.view; v.dispatch({ changes: { from: v.state.doc.length, insert: 'word word\\n'.repeat(1500) } }); v.dispatch({ selection: { anchor: 0, head: v.state.doc.length } })`); await settled();
  await until(async () => (await txt('#st-words')).includes('3,005 of 3,005'), 'words counted').catch(() => {});
  same('nothing moves as the values grow', await lefts(), before);
  same('unsaved files are just counted', await txt('#st-session'), '1 unsaved');

  // ---- zoom
  const zoom = () => ev(`return window.forgePad.settings.zoom + ' ' + document.querySelector('#st-zoom').textContent`);
  const wheel = async (dy, ctrlKey, on = '.cm-content') => { const stopped = await ev(`return !document.querySelector(arguments[2]).dispatchEvent(new WheelEvent('wheel', { deltaY: arguments[0], ctrlKey: arguments[1], bubbles: true, cancelable: true }))`, dy, ctrlKey, on); await settled(); return stopped; };
  await wheel(-120, false);
  same('the wheel alone doesn’t zoom', await zoom(), '100 100%');
  ok('Ctrl+wheel is kept from the web view', await wheel(-120, true)); await wheel(-120, true);
  same('Ctrl+wheel up zooms in', await zoom(), '120 120%');
  await wheel(120, true);
  same('and down zooms out', await zoom(), '110 110%');
  for (let i = 0; i < 4; i++) await wheel(-10, true);
  same('small touchpad movements add up to a step', await zoom(), '120 120%');
  const z = await ev(`const r = document.querySelector('#st-zoom').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }`);
  await call('POST', `/session/${sid}/actions`, { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pointerMove', x: z.x, y: z.y }, ...Array(2).fill([{ type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }]).flat()] }] }); await settled();
  same('a double-click on the percentage goes back to 100%', await zoom(), '100 100%');

  // ---- Preferences › General
  const prefs = async (changes) => {
    await ev(`void window.forgePad.run('settings.prefs')`); await until(() => ev(`return !!document.querySelector('.pf-modal')`), 'Preferences');
    const seen = await ev(`const p = document.querySelector('.pf-page[data-page=general]'); return [document.querySelector('.pf-cat').textContent, !p.hidden, !!p.querySelector('[data-k=recentLimit]'), document.querySelectorAll('[data-k=recentLimit]').length, p.querySelector('[data-k=newFileExt]').disabled].join()`);
    for (const [k, v] of Object.entries(changes)) await ev(`const i = document.querySelector('.pf-modal [data-k=' + arguments[0] + ']'); i.value = arguments[1]; i.dispatchEvent(new Event(i.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))`, k, v);
    await ev(`document.querySelector('#pref-done').click()`); await until(() => ev(`return !document.querySelector('.pf-modal')`), 'closed');
    return seen;
  };
  const fresh = async () => { await ev(`void window.forgePad.run('file.new')`); await settled(); return txt('#st-lang'); };
  same('new files start as Markdown', await fresh(), 'Markdown');
  same('General comes first, with the recent file limit', await prefs({ newFileType: 'txt' }), 'General,true,true,1,true');
  same('Plain text', await fresh(), 'Plain text');
  await prefs({ newFileType: 'custom', newFileExt: '.js' });
  same('an extension ForgePad knows gets its language', await fresh(), 'JavaScript');
  await prefs({ newFileExt: 'log' });
  same('any other is plain text', await fresh(), 'Plain text');
  // The name offered in the save dialog, which the test can't open: caught where it would be.
  const offered = async () => ev(`return window.forgePad.suggestedName?.()`);
  same('and the name offered has it', await offered(), 'new 4.log');
  await prefs({ newFileExt: ' ../x*y ' });
  same('characters a name can’t have are left out', (await fresh(), await offered()), 'new 5.xy');
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
