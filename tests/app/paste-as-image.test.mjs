// Paste as image: what the right-click item puts in the note for each kind of clipboard content
// (lib.rs reads the clipboard and has its own unit tests; this drives the page's part), and the
// Picture permissions list in Preferences.
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev', outside = home + '/outside';
for (const d of [vault, conf, outside]) mkdirSync(d, { recursive: true });
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
writeFileSync(outside + '/far away.png', Buffer.from(png, 'base64'));
const choices = { [vault + '/old.md']: { web: true }, [vault + '/sub/b.md']: { web: false, outside: true }, [outside + '/x.md']: { outside: false } };
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, checkUpdates: false, historyEnabled: false, remoteImages: 'ask', pictureChoices: choices, templatePlacesAsked: { [vault]: true } }));
for (const n of ['a', 'b', 'c']) writeFileSync(`${vault}/${n}.md`, `# ${n}\n\n`);
const drv = spawn('WebKitWebDriver', ['--port=' + port], { env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', XDG_CONFIG_HOME: home + '/config', XDG_DATA_HOME: home + '/data', XDG_CACHE_HOME: home + '/cache' }, stdio: 'ignore' });
const until = async (f, what, ms = 15000) => { const end = Date.now() + ms; let last; for (;;) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } if (Date.now() > end) throw Error('timeout: ' + what + ' ' + (last?.message ?? '')); await new Promise((r) => setTimeout(r, 50)); } };
const call = async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j.value).slice(0, 400)); return j.value; };
let sid, fails = 0; const ok = (n, v, i = '') => { if (!v) fails++; console.log(v ? 'PASS' : 'FAIL', n, v ? '' : JSON.stringify(i)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  await until(() => call('GET', '/status'), 'driver');
  sid = (await call('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: [] } } } })).sessionId;
  const ev = (script, ...args) => call('POST', `/session/${sid}/execute/sync`, { script, args });
  const evA = (script, ...args) => call('POST', `/session/${sid}/execute/async`, { script, args });
  await until(() => ev(`return !!window.forgePad && !!document.querySelector('.tab')`), 'app ready');
  if (await ev(`return window.forgePad.settings.vault`) !== vault) throw Error('not using the temporary vault');
  const open = async (p) => { await ev(`void window.forgePad.openPaths([arguments[0]])`, p); await until(() => ev(`return window.forgePad.view.state.doc.toString().startsWith('# '+arguments[0])`, p.split('/').pop()[0]), 'open ' + p); await ev(`window.forgePad.view.focus();window.forgePad.view.dispatch({selection:{anchor:window.forgePad.view.state.doc.length}})`); };
  const paste = (clip) => evA(`window.forgePad.pasteAsImage(arguments[0]).then(()=>setTimeout(arguments[1],300))`, clip);
  const doc = () => ev(`return window.forgePad.view.state.doc.toString()`);
  const away = () => ev(`void window.forgePad.run('view.rendered'); window.forgePad.view.dispatch({selection:{anchor:0}})`).then(() => sleep(200)); // pictures show when the caret is off their line
  const got = () => ev(`return window.forgePad.settings.pictureChoices`);

  await open(vault + '/a.md');
  await paste({ kind: 'web', url: 'https://pics.invalid/a/cat(1).webp' });
  ok('a web picture goes in as a link, brackets escaped', (await doc()).endsWith('![](https://pics.invalid/a/cat%281%29.webp)'), await doc());
  ok('and counts as Load them for a note not asked yet', (await got())[vault + '/a.md']?.web === true, await got());
  await away();
  ok('so no question box shows, the picture is tried', !(await ev(`return !!document.querySelector('.cm-lp-picask')`)) && (await ev(`return document.querySelectorAll('.cm-content img.cm-lp-img, .cm-content .cm-lp-imgalt:not(.cm-lp-remote)').length`)) === 1);

  await open(vault + '/b.md');
  await ev(`window.forgePad.settings.pictureChoices[arguments[0]]={web:false}`, vault + '/b.md');
  await paste({ kind: 'web', url: 'https://pics.invalid/dog.png' });
  ok('a note that said Don’t load keeps its answer', (await got())[vault + '/b.md']?.web === false);
  await away();
  ok('but the pasted picture loads', await ev(`return [...document.querySelectorAll('.cm-content img.cm-lp-img, .cm-content .cm-lp-imgalt:not(.cm-lp-remote)')].length === 1`));

  await open(vault + '/c.md');
  await paste({ kind: 'image', png });
  const assets = vault + '/assets';
  const saved = existsSync(assets) ? readdirSync(assets) : [];
  ok('a picture is saved in assets and linked', saved.length === 1 && saved[0].endsWith('.png') && (await doc()).endsWith(`![](assets/${saved[0]})`), [saved, await doc()]);
  ok('with its bytes', saved.length === 1 && readFileSync(assets + '/' + saved[0]).toString('base64') === png);
  await paste({ kind: 'files', paths: [outside + '/far away.png'] });
  const saved2 = readdirSync(assets);
  ok('a picture file from outside the vault is copied in, not linked out', saved2.includes('far-away.png') && (await doc()).endsWith('![](assets/far-away.png)'), [saved2, await doc()]);

  // Preferences › Pictures, like a browser's site data
  await ev(`void window.forgePad.run('settings.prefs')`);
  await until(() => ev(`return !!document.getElementById('manage-pictures')`), 'prefs');
  const head = await ev(`const s=document.getElementById('pic-history').closest('section');return {h:s.querySelector('h3').textContent,t:document.getElementById('pic-history').textContent,b:[...s.querySelectorAll('.sd-buttons .bt')].map(b=>b.textContent)}`);
  ok('Preferences has a Pictures section with the count, Clear… and Manage…', head.h === 'Pictures' && head.t === 'Your answers about pictures are kept for 5 notes.' && head.b.join() === 'Clear…,Manage…', head);
  await ev(`document.getElementById('manage-pictures').click()`);
  await until(() => ev(`return !!document.querySelector('.pm-rows')`), 'manage');
  const rows = () => ev(`return [...document.querySelectorAll('.pm-rows .pm-row')].map(r=>[...r.children].map(c=>c.textContent).join('|'))`);
  let r = await rows();
  ok('Manage… lists the notes, vault notes by their place in it', r.join('\n') === ['a.md|Load|—', 'b.md|Don’t load|—', 'old.md|Load|—', 'sub/b.md|Don’t load|Show', outside + '/x.md|—|Don’t show'].sort((x, y) => x.localeCompare(y)).join('\n'), r);
  ok('Remove waits for a selection', await ev(`return document.getElementById('pm-remove').disabled`));
  await ev(`const s=document.querySelector('.pm-search');s.value='sub';s.dispatchEvent(new Event('input'))`);
  r = await rows();
  ok('the search narrows the list', r.length === 1 && r[0].startsWith('sub/b.md'), r);
  await ev(`const s=document.querySelector('.pm-search');s.value='';s.dispatchEvent(new Event('input'))`);
  const click = (i, mods = {}) => ev(`document.querySelectorAll('.pm-rows .pm-row')[arguments[0]].dispatchEvent(new MouseEvent('mousedown',{bubbles:true,...arguments[1]}))`, i, mods);
  await click(0); await click(2, { ctrlKey: true });
  ok('rows are picked like in a file list', (await ev(`return document.querySelectorAll('.pm-rows .pm-row.sel').length`)) === 2);
  await ev(`document.getElementById('pm-remove').click()`);
  ok('Remove takes them off the list', (await rows()).length === 3);
  ok('but nothing changes before Save changes', Object.keys(await got()).length === 5);
  await ev(`document.getElementById('pm-cancel').click()`);
  ok('Cancel keeps everything', Object.keys(await got()).length === 5 && !(await ev(`return !!document.querySelector('.pm-rows')`)));
  await ev(`document.getElementById('manage-pictures').click()`); await until(() => ev(`return !!document.querySelector('.pm-rows')`), 'manage');
  await click((await rows()).findIndex((t) => t.startsWith('a.md|'))); await ev(`document.getElementById('pm-remove').click()`); await ev(`document.getElementById('pm-save').click()`); await sleep(200);
  ok('Save changes keeps the removal', !((vault + '/a.md') in (await got())) && Object.keys(await got()).length === 4, await got());
  ok('and the count follows', (await ev(`return document.getElementById('pic-history').textContent`)) === 'Your answers about pictures are kept for 4 notes.');
  await ev(`document.getElementById('manage-pictures').click()`); await until(() => ev(`return !!document.querySelector('.pm-rows')`), 'manage');
  await click(1);
  writeFileSync(S + '/pic-manage.png', Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64'));
  await ev(`document.getElementById('pm-remove-all').click()`);
  ok('Remove all empties the list', (await ev(`return document.querySelector('.pm-empty')?.textContent`)) === 'No note has an answer about pictures.');
  await ev(`document.getElementById('pm-save').click()`); await sleep(200);
  ok('saved: no answers, Clear… greyed out', JSON.stringify(await got()) === '{}' && (await ev(`return document.getElementById('forget-pictures').disabled && document.getElementById('pic-history').textContent`)) === 'No note has an answer about pictures yet.');
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise((r) => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
