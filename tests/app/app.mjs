// Starts ForgePad with a vault and settings of its own and drives it, for tests that need nothing special.
//   const t = await start({ files: { 'a.md': '…' }, settings: {} });  …  await t.end();
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { bin, dir, port } from './env.mjs';

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const KEY = { ctrl: '\uE009', shift: '\uE008', alt: '\uE00A', tab: '\uE004', enter: '\uE007', back: '\uE003', esc: '\uE00C', left: '\uE012', up: '\uE013', right: '\uE014', down: '\uE015', home: '\uE011', end: '\uE010' };

export async function until(f, what, ms = 15000) {
  const end = Date.now() + ms;
  for (let last; ;) {
    try { const v = await f(); if (v) return v; } catch (e) { last = e; }
    if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? ''));
    await wait(40);
  }
}

export async function start({ files = {}, settings = {}, config = {} } = {}) {
  const home = mkdtempSync(dir + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
  for (const d of [vault, conf]) mkdirSync(d, { recursive: true });
  const put = (root, all) => { for (const [n, text] of Object.entries(all)) { mkdirSync(dirname(`${root}/${n}`), { recursive: true }); writeFileSync(`${root}/${n}`, text); } };
  put(vault, files);
  put(conf, { ...config, 'settings.json': JSON.stringify({ vault, floatWindows: false, checkUpdates: false, templatePlacesAsked: { [vault]: true }, ...settings }) });
  const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
  let sid, fails = 0;
  const call = async (method, path, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    const j = await r.json();
    if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400));
    return j.value;
  };
  const at = (p) => `/session/${sid}${p}`;
  const ev = (script, ...args) => call('POST', at('/execute/sync'), { script, args });
  const t = {
    vault, conf, call, at, ev,
    ok: (name, v, info = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', name, v ? '' : JSON.stringify(info)); },
    same: (name, a, b) => t.ok(name, JSON.stringify(a) === JSON.stringify(b), { got: a, wanted: b }),
    run: (cmd) => ev(`void window.forgePad.run(arguments[0])`, cmd),
    text: () => ev(`return window.forgePad.view.state.doc.toString()`),
    /** Real key presses: a string is typed, a list is held together (['ctrl', 'b']). */
    async keys(...all) {
      for (const k of all) {
        const list = Array.isArray(k) ? k.map((x) => KEY[x] || x) : null;
        const actions = list ? [...list.map((value) => ({ type: 'keyDown', value })), ...[...list].reverse().map((value) => ({ type: 'keyUp', value }))]
          : [...k].flatMap((value) => [{ type: 'keyDown', value }, { type: 'keyUp', value }]);
        await call('POST', at('/actions'), { actions: [{ type: 'key', id: 'k', actions }] });
      }
      await wait(40);
    },
    /** Puts text in the open note; "|" is the caret. */
    async put(text) {
      const caret = text.indexOf('|');
      await ev(`const v=window.forgePad.view,t=arguments[0];v.dispatch({changes:{from:0,to:v.state.doc.length,insert:t},selection:{anchor:arguments[1]}});v.focus()`, text.replace('|', ''), caret < 0 ? text.length : caret);
      await wait(60);
    },
    /** A real mouse click at a place in the page; button 2 is the right one. `to`: dragged there first. */
    async click(x, y, { button = 0, to = null } = {}) {
      const go = (px, py) => ({ type: 'pointerMove', duration: 0, x: Math.round(px), y: Math.round(py) });
      await call('POST', at('/actions'), { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: [go(x, y), { type: 'pointerDown', button }, ...(to ? [go(...to)] : []), { type: 'pointerUp', button }] }] });
      await wait(60);
    },
    async open(name) {
      await ev(`void window.forgePad.openPaths([arguments[0]])`, `${vault}/${name}`);
      await until(() => ev(`return document.querySelector('.tab.active .nm')?.textContent===arguments[0]`, name.split('/').pop()), name + ' open');
      await wait(60);
    },
    /** Opens a menu of the menu bar, or presses an item of the open one. */
    menu: (name) => ev(`[...document.querySelectorAll('.mb')].find((b)=>b.textContent===arguments[0]).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`, name),
    item: (label) => ev(`[...document.querySelectorAll('.popup .mi')].find((b)=>b.querySelector('.lb,span')?.textContent.startsWith(arguments[0])).click()`, label),
    saved: () => JSON.parse(readFileSync(conf + '/settings.json', 'utf8')),
    /** Screenshot of the page, for looking at by eye. */
    async shot(path) { writeFileSync(path, Buffer.from(await call('GET', at('/screenshot')), 'base64')); },
    async end() {
      await call('DELETE', at('')).catch(() => {});
      drv.kill();
      process.exit(fails ? 1 : 0);
    }
  };
  try {
    await until(() => call('GET', '/status'), 'driver');
    sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
    await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
    if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  } catch (e) { console.log('FAIL', e.message); fails++; await t.end(); }
  return t;
}
/** Runs a test's steps: an error counts as a failure, and the app is always closed. */
export async function test(opts, steps) {
  const t = await start(opts);
  try { await steps(t); } catch (e) { t.ok(e.message, false); }
  await t.end();
}
