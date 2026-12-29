// The minimap's position box takes the theme's minimapPosition colour (added to older theme
// files), and long notes open without any notice about the minimap.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
for (const d of [vault, conf, conf + '/themes']) mkdirSync(d, { recursive: true });
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, templatesSetup: { [vault]: true }, theme: 'old' }));
// a theme file from before minimapPosition, with its own muted colour
writeFileSync(conf + '/themes/old.json', JSON.stringify({ name: 'Old', dark: true, colors: { background: '#101010', muted: '#aa5500' } }));
const lines = (n) => Array.from({ length: n }, (_, i) => 'line ' + (i + 1)).join('\n');
writeFileSync(vault + '/almost.md', lines(9999));
writeFileSync(vault + '/big2.md', lines(12000));
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 20000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise(r => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const open = (paths) => ev(`void window.forgePad.openPaths(arguments[0])`, paths);
  const toast = () => ev(`return [...document.querySelectorAll('.update-toast')].map(t=>t.textContent).join(' || ')`);
  const tab = () => ev(`const t=window.forgePad.tabs.find((t,i)=>document.querySelectorAll('.tab')[i].classList.contains('active'));return t?.path`);

  // theme colour
  const theme = JSON.parse(readFileSync(conf + '/themes/old.json', 'utf8'));
  ok('an old theme file gets minimapPosition, from its own muted colour', theme.colors.minimapPosition === '#aa5500', theme.colors);
  const dark = JSON.parse(readFileSync(conf + '/themes/dark.json', 'utf8'));
  ok('the built-in Dark theme file has minimapPosition', dark.colors.minimapPosition === '#8b93a1', dark.colors);
  ok('the CSS variable is set', (await ev(`return getComputedStyle(document.documentElement).getPropertyValue('--minimapPosition').trim()`)) === '#aa5500');

  await open([vault + '/almost.md']); await until(async () => (await tab()) === vault + '/almost.md', 'almost open');
  await sleep(300);
  const bg = await ev(`const o=document.querySelector('.cm-minimap-overlay');return o&&getComputedStyle(o).backgroundColor`);
  ok('the minimap position box uses the theme colour', bg === 'rgb(170, 85, 0)', bg);
  await open([vault + '/big2.md']); await until(async () => (await tab()) === vault + '/big2.md', 'big2 open');
  await sleep(500);
  ok('a 12,000-line note opens with no notice about the minimap', !(await toast()), await toast());
  ok('and the minimap is drawn', !!(await ev(`return document.querySelector('.cm-minimap-gutter canvas')?.width`)));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise(r => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
