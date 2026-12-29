// Block selection, with the real mouse, keys and clipboard: a block goes where the mouse goes, past
// the ends of lines too; copying it fills with spaces; it pastes as a block where the caret is; and
// dragging it moves it, leaving spaces behind.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', wrap: true, checkUpdates: false, historyEnabled: false, templatePlacesAsked: { [vault]: true } }));
writeFileSync(vault + '/block.txt', 'x\n');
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
  await ev(`void window.forgePad.openPaths(arguments[0])`, [vault + '/block.txt']);
  await until(() => ev(`return window.forgePad.view.state.doc.toString() === 'x\\n'`), 'note open');

  const text = () => ev(`return window.forgePad.view.state.doc.toString()`);
  const set = async (t) => { await ev(`const v = window.forgePad.view; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: arguments[0] }, selection: { anchor: 0 } }); v.focus()`, t); await settled(); };
  const at = (line, col) => ev(`const v = window.forgePad.view, n = v.state.doc.lines, l = arguments[0], b = v.lineBlockAt(v.state.doc.line(Math.min(n, l)).from);
    return { x: Math.round(v.coordsAtPos(0).left + arguments[1] * v.defaultCharacterWidth), y: Math.round(v.documentTop + b.top + (Math.max(0, l - n) + 0.5) * v.defaultLineHeight) }`, line, col);
  const mouse = (actions) => call('POST', `/session/${sid}/actions`, { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions }] });
  const move = (p) => ({ type: 'pointerMove', duration: 30, x: p.x, y: p.y }), down = { type: 'pointerDown', button: 0 }, up = { type: 'pointerUp', button: 0 };
  const drag = async (a, b, end = [up]) => {
    const p = await at(...a), q = await at(...b);
    await mouse([move(p), down, move({ x: Math.round((p.x + q.x) / 2), y: Math.round((p.y + q.y) / 2) }), move(q), ...end]); await settled();
  };
  const click = async (...p) => { await mouse([move(await at(...p)), down, up]); await settled(); };
  const keys = async (value, held = []) => {
    const press = (type) => (v) => ({ type, value: v });
    await call('POST', `/session/${sid}/actions`, { actions: [{ type: 'key', id: 'k', actions: [...held.map(press('keyDown')), ...[...value].flatMap((c) => [press('keyDown')(c), press('keyUp')(c)]), ...held.map(press('keyUp'))] }] });
    await settled();
  };
  const CTRL = '\uE009', ALT = '\uE00A', BACK = '\uE003', LEFT = '\uE012';
  // What's on the clipboard, read as a person would: pasted into a text box (the page can't read it by itself).
  const clipboard = async () => {
    await ev(`const t = document.body.appendChild(document.createElement('textarea')); t.id = 'clip-box'; t.style.cssText = 'position:fixed;top:0;left:0;z-index:999'; t.focus()`);
    await keys('v', [CTRL]);
    return ev(`const t = document.querySelector('#clip-box'), s = t.value; t.remove(); window.forgePad.view.focus(); return s`);
  };

  // Block mode is on from here; the button is what a person clicks.
  await ev(`document.querySelector('#toolbar [data-cmd="edit.blockMode"]').click()`);
  const ten = '0123456789', three = [ten, ten, ten].join('\n');

  await set(three);
  await drag([1, 20], [3, 30]);
  const fill = await ev(`const v = window.forgePad.view, r = [...document.querySelectorAll('.cm-blockFill .cm-selectionBackground')].map((m) => m.getBoundingClientRect()), x = v.coordsAtPos(0).left, w = v.defaultCharacterWidth;
    return [r.length, Math.round((r[0]?.left - x) / w), Math.round((r[0]?.right - x) / w), Math.round(r[0]?.height / v.defaultLineHeight)].join(' ')`);
  same('a block past the ends of lines is drawn where the mouse went', fill, '1 20 30 3');
  same('with its border, and one caret', await ev(`const b = document.querySelector('.cm-blockBox'), c = document.querySelectorAll('.cm-blockBar');
    return [!!b && getComputedStyle(b).borderTopStyle, b?.querySelectorAll('.cm-bh').length, c.length, Math.round(c[0]?.getBoundingClientRect().width)].join(' ')`), 'dashed 8 1 2');
  same('the current line’s tint doesn’t cover it', await ev(`return getComputedStyle(document.querySelector('.cm-activeLine')).backgroundColor`), 'rgba(0, 0, 0, 0)');
  same('the status bar has the caret’s column', await ev(`return document.querySelector('#st-pos').textContent`), 'Ln 3, Col 31');
  same('and the lines, columns and characters selected', await ev(`return document.querySelector('#st-sel').textContent`), '(Selected: 3:10:30)');
  await keys('c', [CTRL]);
  same('column 20 to 30 of a 10-character line copies 10 spaces', await clipboard(), Array(3).fill(' '.repeat(10)).join('\n'));

  await click(3, 40);
  await drag([1, 20], [1, 0]);
  await keys('c', [CTRL]);
  same('column 20 back to the first copies the text and 10 spaces', await clipboard(), ten + ' '.repeat(10));

  await click(3, 25);
  await drag([1, 2], [3, 5]);
  await keys('c', [CTRL]);
  same('a block inside the text copies just that', await clipboard(), '234\n234\n234');
  await click(1, 15);
  same('clicking past a line’s end changes nothing', await text(), three);
  await keys('v', [CTRL]);
  same('the block pastes at the caret, past the ends of lines', await text(), Array(3).fill(ten + '     234').join('\n'));
  await keys('!');
  same('typing goes on every pasted line', await text(), Array(3).fill(ten + '     234!').join('\n'));
  await keys(BACK);
  same('and so does Backspace', await text(), Array(3).fill(ten + '     234').join('\n'));

  // The toolbar's Paste, into a column past the ends of lines, after a right-click there.
  await set(three);
  await drag([1, 12], [3, 12]);
  await mouse([move(await at(3, 12)), { type: 'pointerDown', button: 2 }, { type: 'pointerUp', button: 2 }]); await settled();
  await keys('\uE00C'); // closes the menu
  await drag([1, 12], [3, 12]);
  const paste = await ev(`const r = document.querySelector('[data-cmd="edit.paste"]').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }`);
  await mouse([move(paste), down, up]); await settled();
  await until(async () => (await text()) !== three, 'the toolbar’s Paste');
  same('the toolbar’s Paste does the same', await text(), Array(3).fill(ten + '  234').join('\n'));

  await set(three);
  await click(3, 4);
  await keys('v', [CTRL]);
  same('pasted near the end, lines are added; text there moves right', await text(), `${ten}\n${ten}\n0123234456789\n    234\n    234`);
  await keys('z', [CTRL]);
  same('one undo takes the paste back', await text(), three);

  await set(three);
  await drag([1, 2], [3, 5]);
  await drag([2, 3], [2, 21], []);
  const ghost = await ev(`const g = document.querySelector('.cm-blockGhost'); return g && g.textContent`);
  await mouse([up]); await settled();
  same('the dragged text shows where it would land', ghost, '234\n234\n234');
  same('dragging moves the block and leaves spaces', await text(), Array(3).fill('01   56789          234').join('\n'));
  await drag([1, 21], [1, 22]);
  same('it can be dragged again: blank space is used up, not pushed along', await text(), Array(3).fill('01   56789           234').join('\n'));
  await keys('z', [CTRL]); await keys('z', [CTRL]);
  same('each move is one undo', await text(), three);

  await set(three);
  await drag([1, 2], [2, 5]);
  await drag([1, 3], [2, 8]);
  same('dropped on text, the text makes room', await text(), '01   56789\n01   56234789\n0123456234789');

  await set(three);
  await drag([2, 0], [3, 4]);
  await drag([2, 1], [5, 13]);
  same('dropped below the end, lines are added', await text(), `${ten}\n    456789\n    456789\n\n${' '.repeat(12)}0123\n${' '.repeat(12)}0123`);

  await set(three);
  await drag([1, 2], [3, 5]);
  await click(2, 3);
  await keys('q');
  same('a click inside a block just puts the caret there', await text(), `${ten}\n012q3456789\n${ten}`);

  await set('0123456789\n01\n0123456789');
  await drag([1, 1], [3, 5]);
  await keys(BACK);
  same('deleting a block leaves the short line’s other text alone', await text(), '056789\n0\n056789');

  await set(three);
  await drag([1, 8], [3, 12]);
  await keys('x', [CTRL]);
  same('cut closes the gap', await text(), Array(3).fill('01234567').join('\n'));
  same('and copies with spaces', await clipboard(), Array(3).fill('89  ').join('\n'));

  await set('ab');
  await click(1, 6);
  await keys(LEFT);
  await keys('c');
  same('the caret stands past the end, and typing fills up to it', await text(), 'ab   c');

  await set('\tab\n0123456789');
  await drag([1, 4], [2, 6]);
  await keys('c', [CTRL]);
  same('a tab counts as the columns it covers', await clipboard(), 'ab\n45');

  const long = Array.from({ length: 80 }, (_, i) => 'word' + i).join(' ');
  await set(long);
  await drag([1, 5], [1, 10]);
  await keys('c', [CTRL]);
  same('a long line that wraps selects what’s under the mouse', await clipboard(), long.slice(5, 10));

  // Down over the later rows of a wrapped line, and on past it.
  await set([ten, long, ten].join('\n'));
  await drag([1, 2], [1, 6], []);
  const rows = await ev(`const v = window.forgePad.view, b = v.lineBlockAt(v.state.doc.line(2).from); return Math.round(b.height / v.defaultLineHeight)`);
  const p1 = await at(1, 6), rowH = await ev(`return window.forgePad.view.defaultLineHeight`);
  await mouse([move({ x: p1.x, y: Math.round(p1.y + rowH * rows) })]); await settled();
  const mid = await ev(`return document.querySelector('#st-sel').textContent`);
  const lit = await ev(`const v = window.forgePad.view, top = v.documentTop + v.lineBlockAt(v.state.doc.line(2).from).top;
    return [...document.querySelectorAll('.cm-selectionBackground')].filter((m) => m.offsetParent).map((m) => m.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => [Math.round(r.width / v.defaultCharacterWidth), Math.round((r.bottom - top) / v.defaultLineHeight)].join(':')).join(' ')`);
  await mouse([move(await at(3, 6)), up]); await settled();
  ok('the line wraps over several rows', rows >= 3, rows);
  same('over a wrapped line’s last row, the block is as wide as the mouse made it', mid, '(Selected: 2:4:8)');
  same('and only the line’s first row is filled', lit, '4:1');
  await keys('c', [CTRL]);
  same('the copy has the same columns of each line', await clipboard(), ['2345', long.slice(2, 6), '2345'].join('\n'));

  // Outside block mode.
  await ev(`document.querySelector('#toolbar [data-cmd="edit.blockMode"]').click()`);
  await set(three);
  await drag([1, 2], [2, 5]);
  same('without block mode a drag selects text as usual', await ev(`const s = window.forgePad.view.state.selection; return s.ranges.length + ' ' + s.main.from + ' ' + s.main.to`), '1 2 16');
  await click(1, 0);
  const p = await at(1, 2), q = await at(3, 14);
  await call('POST', `/session/${sid}/actions`, { actions: [
    { type: 'key', id: 'k', actions: [{ type: 'keyDown', value: ALT }, ...Array(4).fill({ type: 'pause', duration: 0 }), { type: 'keyUp', value: ALT }] },
    { type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: [{ type: 'pause', duration: 0 }, move(p), down, move(q), up] }] });
  await settled();
  await keys('c', [CTRL]);
  same('Alt+drag selects past the ends too', await clipboard(), Array(3).fill('23456789    ').join('\n'));
  await click(3, 10);
  await keys('v', [CTRL]);
  same('a copied block pastes as a block without block mode', await text(), `${ten}\n${ten}\n${ten}23456789    \n${' '.repeat(10)}23456789    \n${' '.repeat(10)}23456789    `);
  await ev(`const v = window.forgePad.view; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: 'abc\\nabcdef' }, selection: { anchor: 0 } })`); await settled();
  await keys('a', [CTRL]); await keys('c', [CTRL]); await click(2, 6); await keys('v', [CTRL]);
  same('ordinary text still pastes as text', await text(), 'abc\nabcdefabc\nabcdef');
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
