// The selection is drawn where the text is (#42): across a wrapped line in a code block it doesn't
// reach into the block's padding or past the text, and over a table it covers the table.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'rendered', wrap: true, checkUpdates: false, historyEnabled: false, remoteImages: false, templatePlacesAsked: { [vault]: true } }));
const long = Array.from({ length: 12 }, (_, i) => `step${i} --with-an-option value${i}`).join(' | ');
const note = vault + '/sel.md';
writeFileSync(note, `# Selection\n\nA paragraph.\n\n\`\`\`bash\n${long}\necho short\n\`\`\`\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nend\n`);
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
  const settled = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];let n=20;const f=()=>n--?requestAnimationFrame(f):d(true);f()', args: [] });
  await ev(`void window.forgePad.openPaths(arguments[0])`, [note]);
  await until(() => ev(`return !!document.querySelector('.cm-rendered .cm-lp-pre') && !!document.querySelector('.cm-lp-block table')`), 'note drawn'); await settled();
  const select = async (a, b) => { await ev(`const v = window.forgePad.view, t = v.state.doc.toString(); v.dispatch({ selection: { anchor: t.indexOf(arguments[0]), head: t.indexOf(arguments[1]) + arguments[1].length } }); v.focus()`, a, b); await settled(); };
  // The drawn pieces of the selection that lie on an element: [left, right] of each, and its own text area.
  const piecesOn = (js) => ev(`const el = ${js}, r = el.getBoundingClientRect(), s = getComputedStyle(el);
    const pieces = [...document.querySelectorAll('.cm-selectionBackground')].filter((m) => m.offsetParent).map((m) => m.getBoundingClientRect())
      .filter((m) => m.width > 0 && m.top < r.bottom - 1 && m.bottom > r.top + 1).map((m) => [Math.round(m.left), Math.round(m.right), Math.round(m.top), Math.round(m.bottom)]);
    return { pieces, left: Math.round(r.left + parseFloat(s.paddingLeft)), right: Math.round(r.right - parseFloat(s.paddingRight)), top: Math.round(r.top), bottom: Math.round(r.bottom) }`);
  const codeLine = `[...document.querySelectorAll('.cm-line')].find((l) => l.textContent.startsWith('step0'))`;

  await select('step0', 'echo');
  const code = await piecesOn(codeLine);
  ok('the long code line wraps', code.bottom - code.top > 30, code);
  ok('each of its rows is drawn', code.pieces.length >= 2, code);
  ok('no row reaches into the block’s padding', code.pieces.every(([l, r]) => l >= code.left - 1 && r <= code.right + 12), code);
  ok('wrapped rows start where the text starts', code.pieces.every(([l]) => Math.abs(l - code.left) <= 2), code);

  await select('A paragraph', 'end');
  const table = await piecesOn(`document.querySelector('.cm-lp-block table')`);
  ok('a selection over a table covers the table, not the whole width', table.pieces.length > 0 && table.pieces.every(([l, r]) => l >= table.left - 2 && r <= table.right + 2), table);
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
