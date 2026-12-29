import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev';
const outside = home + '/outside', T = vault + '/.template';
for (const d of [vault, conf, outside, T, vault + '/Journal']) mkdirSync(d, { recursive: true });
const p2 = (n) => String(n).padStart(2, '0'), day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return { y: String(d.getFullYear()), m: p2(d.getMonth() + 1), name: `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}` }; };
const at = (d) => `${vault}/Journal/${d.y}/${d.m}/${d.name}.md`, today = day(0), tomorrow = day(1), yesterday = day(-1);
// the owner's situation: the setting still says Daily, the folder was renamed, the template has no settings block
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, floatWindows: false, defaultMode: 'source', checkUpdates: false, historyEnabled: false, dailyFolder: 'Daily', dailyFormat: 'YYYY-MM-DD', dailyTemplate: 'Daily note', templatesSetup: { [vault]: true } }));
writeFileSync(T + '/Daily note.md', '# {{date:dddd, MMMM D, YYYY}}\n\n[[{{yesterday}}]] [[{{tomorrow}}]]\n\n- {{cursor}}\n');
writeFileSync(T + '/Meeting.md', '---\nfolder: Meetings/{{date:YYYY}}\nfilename: {{date:YYYY-MM-DD}} {{title}}\ntags: work\n---\n# {{title}}\n');
writeFileSync(`${vault}/Journal/${yesterday.name}.md`, '# old flat note\n');
symlinkSync(outside, vault + '/Out');
writeFileSync(outside + '/My note.md', '---\nfolder: ../x\n---\ntext\n');
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 20000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise(r => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const open = (paths) => ev(`void window.forgePad.openPaths(arguments[0])`, paths);
  const run = (c) => ev(`void window.forgePad.run(arguments[0])`, c);
  const wiki = (target) => ev(`window.dispatchEvent(new CustomEvent('fp-wiki',{detail:{target:arguments[0]}}))`, target);
  const tab = () => ev(`const t=window.forgePad.tabs.find((t,i)=>document.querySelectorAll('.tab')[i].classList.contains('active'));return t?.path||t?.name`);
  const onTab = async (p, w) => { try { await until(async () => (await tab()) === p, w, 6000); } catch (e) { throw Error(`${e.message}: on ${await tab()}, dialog: ${await dialog()}`); } };
  const dialog = () => ev(`return [...document.querySelectorAll('.modal')].at(-1)?.textContent||''`);
  const close = async () => { await ev(`[...document.querySelectorAll('.dlg-x')].at(-1)?.click()`); await until(async () => !(await dialog()), 'dialog closed'); };
  const bar = () => ev(`const b=document.getElementById('banner');return b.hidden?'':(b.classList.contains('bad')?'BAD ':'')+b.textContent`);
  const painted = () => call('POST', `/session/${sid}/execute/async`, { script: 'const d=arguments[0];requestAnimationFrame(()=>requestAnimationFrame(()=>d(true)))', args: [] });
  const shot = async (n) => { await painted(); writeFileSync(`${S}/${n}.png`, Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64')); };
  const daily = T + '/Daily note.md', read = (f) => readFileSync(f, 'utf8');
  const tree = (d) => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.parentPath + '/' + e.name).sort();

  const f = outside + '/My note.md';
  await open([f]); await onTab(f, 'outside file');
  await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:v.state.doc.length,insert:'more\\n'}})`); await run('file.save');
  await until(() => read(f).endsWith('more\n') || dialog(), 'save', 5000);
  ok('a file outside the vault saves as usual, whatever is at its top', read(f) === '---\nfolder: ../x\n---\ntext\nmore\n', [read(f), await dialog()]);
  ok('and gets no template bar', !(await bar()), await bar());
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise(r => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
