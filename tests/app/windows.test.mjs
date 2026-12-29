// Several windows (#45): moving tabs, one file in two windows, shared settings, closed windows,
// and what comes back at the next start.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault + '/.temp', conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, theme: 'dark', defaultMode: 'source', checkUpdates: false, historyEnabled: false, templatePlacesAsked: { [vault]: true } }));
const file = (n) => `${vault}/${n}.md`;
for (const n of ['one', 'two', 'three', 'four']) writeFileSync(file(n), `# ${n}\n${n === 'two' ? '\n- [ ] task\n' : ''}`);
const two = readFileSync(file('two'), 'utf8');
writeFileSync(vault + '/.temp/zzz-lost.md', 'a draft no window lists');
const env = { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' };
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env, stdio: 'ignore' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await wait(50); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
try {
  await until(() => call('GET', '/status'), 'driver');
  const at = (path) => `/session/${sid}${path}`;
  const ev = (script, ...args) => call('POST', at('/execute/sync'), { script, args });
  const handles = () => call('GET', at('/window/handles'));
  const go = (handle) => call('POST', at('/window'), { handle });
  const ready = () => until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'page ready');
  const start = async () => { sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId; await ready(); };
  /** Does something that opens a window; gives its handle, and leaves the driver in it. */
  const opens = async (what) => { const old = await handles(); await what(); const h = await until(async () => (await handles()).find((x) => !old.includes(x)), 'a new window'); await go(h); await ready(); return h; };
  const run = (x) => ev(`void window.forgePad.run(arguments[0])`, x);
  const open = (...names) => ev(`void window.forgePad.openPaths(arguments[0])`, names.map(file));
  const names = () => ev(`return [...document.querySelectorAll('.tab .nm')].map((e) => e.textContent.replace('.md', '')).join(' ')`);
  const has = (want) => until(async () => (await names()) === want, `tabs "${want}"`).then(() => true, async () => { console.log('  tabs are:', await names()); return false; });
  const text = () => ev(`return window.forgePad.view.state.doc.toString()`);
  const type = (t) => ev(`const v = window.forgePad.view; v.dispatch({ changes: { from: 0, insert: arguments[0] }, userEvent: 'input.type' })`, t);
  const dirty = () => ev(`return document.querySelector('.tab.active').classList.contains('dirty')`);
  const dialog = () => ev(`return document.querySelector('.msgbox')?.innerText || ''`);
  const press = (label) => ev(`[...document.querySelectorAll('.msgbox .bt, #banner .bt')].find((b) => b.textContent === arguments[0]).click()`, label);
  const tabMenu = async (i) => { await ev(`document.querySelectorAll('.tab')[arguments[0]].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 90 }))`, i); await until(() => ev(`return !document.getElementById('popup').hidden`), 'tab menu'); };
  const item = (label) => ev(`const b = [...document.querySelectorAll('.popup .mi')].find((x) => x.firstChild.textContent.includes(arguments[0])); return b ? { off: b.disabled, text: b.innerText } : null`, label);
  const choose = (label) => ev(`[...document.querySelectorAll('.popup .mi')].find((x) => x.firstChild.textContent.includes(arguments[0])).click()`, label);
  const kept = () => readdirSync(vault + '/.temp').filter((f) => !f.endsWith('-tmp'));
  const sessions = () => kept().filter((f) => f.startsWith('session')).map((f) => JSON.parse(readFileSync(vault + '/.temp/' + f, 'utf8')));
  const drafts = () => kept().filter((f) => !f.startsWith('session')).map((f) => readFileSync(vault + '/.temp/' + f, 'utf8'));
  const saved = () => JSON.parse(readFileSync(conf + '/settings.json', 'utf8'));

  await start();
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  await until(() => !kept().includes('zzz-lost.md'), 'drafts of no window are cleaned up at launch');
  const A = (await handles())[0];
  await tabMenu(0); ok('Open in New Window is greyed out for the only tab', (await item('Open in New Window'))?.off); await run('view.source');
  await ev(`document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
  await open('one', 'two', 'three'); await has('one two three');

  // Moving a tab with unsaved text.
  await open('two'); await type('unsaved '); await until(() => drafts().includes('unsaved ' + two), 'draft written');
  const B = await opens(async () => { await tabMenu(1); await choose('Open in New Window'); });
  ok('the file moves to a new window, unsaved text and all', (await names()) === 'two' && (await text()) === 'unsaved ' + two && await dirty(), await text());
  await go(A); ok('and leaves the old one', await has('one three'));
  await until(() => sessions().length === 2, 'two sessions'); await wait(1200);
  ok('its draft is kept once, by the new window', drafts().join('|') === 'unsaved ' + two, drafts());
  await type('mine '); await until(() => drafts().length === 2, 'both drafts'); await run('file.save'); await until(() => drafts().length === 1, 'own draft gone');
  ok('a window cleans up only its own drafts', drafts()[0] === 'unsaved ' + two, drafts());
  await go(B); await run('edit.undo'); ok('undo still works after the move', (await text()) === two && !(await dirty()), await text());

  // Settings.
  await run('view.theme'); await go(A);
  await until(() => ev(`return window.forgePad.settings.theme === 'light'`), 'theme in the other window'); ok('a setting changed in one window applies in the other', true);
  await run('view.wrap'); await until(() => saved().wrap === true, 'wrap saved');
  ok('and is not undone when that one saves its settings', saved().theme === 'light', saved().theme);
  const zoomB = async () => { await go(B); return ev(`return window.forgePad.settings.zoom`); };
  await run('view.zoomIn'); await until(() => saved().zoom === 110, 'zoom saved'); ok('zoom is each window’s own', (await zoomB()) === 100);

  // One file in two windows.
  await go(A); await open('two'); await until(async () => /open in another/.test(await dialog()), 'the question');
  await press('Read-only'); ok('a file open elsewhere can be opened read-only', await has('one three two') || await has('one two three'));
  const copy = await text(); await type('x'); await run('fmt.bold'); await run('line.duplicate');
  ok('nothing changes a read-only copy', (await text()) === copy && !(await dirty()), await text());
  await run('view.rendered'); await until(() => ev(`return !!document.querySelector('.cm-lp-task')`), 'task box');
  ok('a task box in it can’t be ticked', await ev(`const b = document.querySelector('.cm-lp-task'); b.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); b.click(); return !document.querySelector('.cm-lp-task').checked`) && (await text()) === copy);
  await go(B); await type('newer '); await run('file.save');
  await go(A); await until(async () => (await text()) === 'newer ' + two, 'copy follows', 5000); ok('it follows what the other window saves', !(await dirty()));
  await press('Edit here'); await until(async () => /still open/.test(await dialog()), 'refusal'); await press('OK'); ok('it can’t be edited while the other window has the file', await ev(`return !!document.querySelector('.tab.active .ro')`));
  await run('file.close'); await open('two'); await until(dialog, 'asked again'); await press('Go to it'); await until(async () => !(await dialog()), 'closed');
  ok('Go to it opens nothing here', !(await names()).includes('two'), await names());

  // Moving into a window that is there already.
  await tabMenu(1); const other = await item('Move to Window'); ok('the tab menu lists the other windows', other && !other.off);
  await choose('Move to Window'); await until(() => item('two.md'), 'the window list'); await choose('two.md');
  ok('Move to Window takes the tab out here', await has('one')); await go(B); ok('and puts it there', await has('two three'));

  // Files opened from the file manager.
  spawnSync(bin, [file('one'), file('four')], { env, timeout: 15000 });
  const where = async () => { const out = {}; for (const [k, h] of [['A', A], ['B', B]]) { await go(h); out[k] = await names(); } return out; };
  await until(async () => { const w = await where(); return (w.A + ' ' + w.B).includes('four'); }, 'four opened');
  const w1 = await where(); ok('a file goes to one window, and one already open is not opened again', (w1.A + ' ' + w1.B).split(' ').sort().join(' ') === 'four one three two', w1);

  // ForgePad started again without a file.
  const N = await opens(() => { spawnSync(bin, [], { env, timeout: 15000 }); });
  ok('starting ForgePad again opens a new window, with none of the open files', /^new \d+$/.test(await names()), await names());
  const w2 = await where(); ok('and the other windows keep theirs', w2.A === w1.A && w2.B === w1.B, w2);
  await go(N); await run('file.closeWindow'); await until(async () => !(await handles()).includes(N), 'new window closed');

  // Dragging a tab away from the tab bar.
  await go(A); await open('one'); const n = (await names()).split(' ').length; if (n < 2) { await run('file.new'); await type('scratch'); }
  const C = await opens(async () => {
    const p = await ev(`const r = document.querySelector('.tab').getBoundingClientRect(); return { x: Math.round(r.left + 14), y: Math.round(r.top + 15) }`);
    const act = (actions) => call('POST', at('/actions'), { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions }] });
    await act([{ type: 'pointerMove', duration: 0, ...p }, { type: 'pointerDown', button: 0 }, { type: 'pointerMove', duration: 150, x: p.x + 40, y: p.y + 10 }, { type: 'pointerMove', duration: 150, x: p.x + 200, y: p.y + 300 }]);
    // The desktop carries a picture of it (tabdrag.rs), or if that comes too late, the page shows its name.
    const held = await until(() => ev(`return !!document.querySelector('.tab.away')`), 'the tab to come loose'); ok('the dragged tab comes loose', held);
    await wait(700); ok('and stays loose while it is held', await ev(`return !!document.querySelector('.tab.away')`));
    await act([{ type: 'pointerUp', button: 0 }]);
  });
  ok('dropping it there gives it a window of its own', await has('one'));
  await go(A); ok('and nothing of the drag is left behind', !(await ev(`return !!document.querySelector('.drag-ghost, .tab-drop, .tabs.reordering')`))); await go(C);

  // Closing a window with unsaved text, and bringing it back.
  await type('precious '); await run('file.closeWindow'); await until(async () => !(await handles()).includes(C), 'window closed');
  await go(A); await until(() => sessions().some((s) => s.closed), 'closed window kept'); ok('its unsaved text is kept', drafts().includes('precious # one\n'), drafts());
  await run('file.closedWindows'); const listed = () => ev(`return [...document.querySelectorAll('.palette .pi')].map((x) => x.innerText).find((x) => x.includes('one.md')) || ''`);
  const entry = await until(listed, 'list of closed windows'); ok('Recently Closed Windows shows it, with its unsaved file', /1 unsaved/.test(entry), entry);
  const D = await opens(() => ev(`[...document.querySelectorAll('.palette .pi')].find((x) => x.innerText.includes('one.md')).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))`)); ok('and brings it back', (await names()) === 'one' && (await text()) === 'precious # one\n' && await dirty(), await text());
  await until(() => !sessions().some((s) => s.closed), 'open again');

  // Everything comes back after Exit.
  const before = []; for (const h of await handles()) { await go(h); before.push(await names()); }
  await run('file.exit'); await until(async () => { try { return !(await handles()).length; } catch { return true; } }, 'exit');
  await call('DELETE', at('')).catch(() => {}); await wait(500);
  ok('Exit marks no window as closed', sessions().length === before.length && !sessions().some((s) => s.closed), sessions().length);
  await start(); await until(async () => (await handles()).length === before.length, 'all windows back');
  const after = []; for (const h of await handles()) { await go(h); await ready(); after.push(await names()); }
  ok('every window comes back with its files', after.sort().join('|') === before.sort().join('|'), { before, after });

  // Or only the last one, when that's what was chosen.
  await ev(`window.forgePad.settings.restoreWindows = false`); await run('view.wrap'); await until(() => saved().restoreWindows === false, 'choice saved');
  await run('file.exit'); await until(async () => { try { return !(await handles()).length; } catch { return true; } }, 'exit'); await call('DELETE', at('')).catch(() => {}); await wait(500);
  await start(); await wait(1500);
  ok('with Restore previous windows off, one window opens', (await handles()).length === 1); ok('and the others are kept as closed, with their unsaved text', sessions().filter((s) => s.closed).length === before.length - 1 && drafts().includes('precious # one\n'), sessions().map((s) => s.closed));

  // Logging out closes the windows one after another: they all count as open.
  const quit = async () => { await until(async () => { try { return !(await handles()).length; } catch { return true; } }, 'closed'); await call('DELETE', at('')).catch(() => {}); await wait(500); };
  await ev(`window.forgePad.settings.restoreWindows = true`); await run('view.wrap'); await until(() => saved().restoreWindows === true, 'choice saved');
  const E = (await handles())[0]; await opens(() => run('file.newWindow')); await open('four'); await until(async () => (await names()).includes('four') || await dialog(), 'four'); if (await dialog()) await press('Read-only');
  await type('late '); await run('file.closeWindow'); await until(async () => (await handles()).length === 1, 'one closed'); await go(E); await run('file.closeWindow'); await quit();
  ok('windows closed together all count as open', sessions().filter((x) => !x.closed).length === 2, sessions().map((x) => x.closed));
  await start(); await until(async () => (await handles()).length === 2, 'both back'); ok('and come back', true);

  // The last tab of a window moves out: the window goes with it.
  for (const h of await handles()) { await go(h); await ready(); }
  const count = (await names()).split(' ').length; for (let i = 1; i < count; i++) await ev(`window.forgePad.tabs.splice(1, 1)`);
  const last = (await names()).split(' ')[0]; await tabMenu(0); await choose('Move to Window'); await until(() => ev(`return document.querySelectorAll('.popup').length > 1`), 'the window list'); await ev(`[...document.querySelectorAll('.popup')].at(-1).querySelector('.mi').click()`);
  await until(async () => (await handles()).length === 1, 'the empty window closes'); await go((await handles())[0]); ok('a window whose last tab moves away closes', (await names()).includes(last), await names());
  await until(() => sessions().filter((x) => !x.closed).length === 1, 'its session is gone');

  // Another vault, with two windows that hold drafts.
  await run('file.new'); await type('draft one'); await opens(() => run('file.newWindow')); await type('draft two');
  await until(() => drafts().includes('draft one') && drafts().includes('draft two'), 'drafts');
  const next = home + '/vault2', kept2 = () => { try { return readdirSync(next + '/.temp').filter((f) => !f.endsWith('-tmp')).map((f) => [f, readFileSync(next + '/.temp/' + f, 'utf8')]); } catch { return []; } }; mkdirSync(next);
  await ev(`window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: 'fp-ask', payload: { from: 'test', id: null, what: 'settings', data: { vault: arguments[0] } } })`, next);
  await until(() => kept2().filter(([f]) => f.startsWith('session')).length === 2, 'sessions in the new vault'); await wait(500);
  const moved = kept2().map(([, t]) => t); ok('after a change of vault, every window’s drafts are in the new one', moved.includes('draft one') && moved.includes('draft two'), kept2().map(([f]) => f));
  ok('and no longer in the old one', !drafts().includes('draft one') && !drafts().includes('draft two') && !sessions().some((x) => !x.closed), kept());
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
