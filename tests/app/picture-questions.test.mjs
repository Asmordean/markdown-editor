import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { bin, dir as S, port } from './env.mjs';

const home = mkdtempSync(S + '/cfg-'), vault = home + '/vault', conf = home + '/config/ca.forgepad.dev', outside = home + '/outside';
for (const d of [vault + '/pics', conf, outside + '/sub']) mkdirSync(d, { recursive: true });
// 1×1 PNG
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
for (const f of [vault + '/pics/in.png', outside + '/p.png', outside + '/sub/near.png']) writeFileSync(f, png);
// remoteImages: true is how 1.4.x saved "load automatically": it becomes "ask"
writeFileSync(conf + '/settings.json', JSON.stringify({ vault, checkUpdates: false, historyEnabled: false, templatesSetup: { [vault]: true }, defaultMode: 'rendered', remoteImages: true }));
writeFileSync(vault + '/web.md', '# Web\n\n![a](https://one.invalid/a.png)\n\n![b](http://two.invalid/b.png)\n\n| x |\n| --- |\n| ![c](https://three.invalid/c.png) |\n');
writeFileSync(vault + '/web2.md', '# Web 2\n\n![d](https://one.invalid/d.png)\n\n![e](https://one.invalid/e.png)\n');
writeFileSync(vault + '/web3.md', '# Web 3\n\n![f](https://one.invalid/f.png)\n');
writeFileSync(vault + '/out.md', '# Out\n\n![in](pics/in.png)\n\n![o](../outside/p.png)\n\n![abs](' + outside + '/p.png)\n');
writeFileSync(vault + '/board.canvas', JSON.stringify({ nodes: [
  { id: 't1', type: 'text', text: 'Card\n\n![w](https://four.invalid/w.png)', x: 0, y: 0, width: 360, height: 260 },
  { id: 'f1', type: 'file', file: '../outside/p.png', x: 420, y: 0, width: 360, height: 260 }], edges: [] }));
writeFileSync(outside + '/note.md', '# Outside note\n\n![near](sub/near.png)\n');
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
  const open = async (p) => { await ev(`void window.forgePad.openPaths(arguments[0])`, [p]); await until(() => ev(`const t=window.forgePad.tabs.find((t,i)=>document.querySelectorAll('.tab')[i].classList.contains('active'));return t?.path===arguments[0] && !!document.querySelector('.cm-rendered')`, p), 'open ' + p); await sleep(300); };
  // The question boxes in the note: "kind: what it says"
  const asks = () => ev(`return [...document.querySelectorAll('.cm-content .cm-lp-picask')].map(b=>b.dataset.picKind+': '+b.textContent)`);
  const answer = (kind, a) => ev(`const b=document.querySelector('.cm-content .cm-lp-picask[data-pic-kind=${kind}] [data-pic-answer=${a}]');b.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0}))`);
  // img: pictures drawn, or tried and failed (the test's web addresses don't exist); held: placeholders to click
  const pics = () => ev(`return {img:[...document.querySelectorAll('.cm-content img.cm-lp-img')].map(i=>i.dataset.src||decodeURIComponent(i.getAttribute('src'))).concat([...document.querySelectorAll('.cm-content .cm-lp-imgalt:not(.cm-lp-remote)')].map(s=>s.textContent)),held:[...document.querySelectorAll('.cm-content .cm-lp-remote')].map(s=>s.textContent)}`);
  const choices = () => ev(`return window.forgePad.settings.pictureChoices`);
  const imgSrcs = (p) => p.img.map(s => s.replace(/^.*\//, ''));
  const doc = () => ev(`return window.forgePad.view.state.doc.toString()`);
  const msgbox = () => ev(`return document.querySelector('.msgbox')?.textContent||''`);

  ok('1.4.x "load automatically" becomes Ask', (await ev(`return window.forgePad.settings.remoteImages`)) === 'ask');
  await open(vault + '/web.md');
  const text0 = await doc();
  let a = await asks(), p = await pics();
  ok('each web picture shows a question box where it would be, a table cell included', a.length === 3 && a.every((t) => t.startsWith('web: Picture from ')) && a[0].includes('one.invalid (a)') && a[1].includes('two.invalid (b)') && a[2].includes('three.invalid (c)'), a);
  ok('the box says why and offers Don’t load and Load them', /lets their websites see that this note was opened\. Your answer is kept for this note\.Don’t loadLoad them$/.test(a[0]), a[0]);
  ok('until then nothing loads', p.img.length === 0 && p.held.length === 0, p);
  writeFileSync(S + '/pic-ask.png', Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64'));
  await answer('web', 'yes'); await sleep(300);
  p = await pics();
  ok('Load them shows all three', p.img.length === 3 && !(await asks()).length, p);
  ok('and the note is unchanged', (await doc()) === text0);
  ok('the answer is kept for this note', (await choices())[vault + '/web.md']?.web === true, await choices());
  await until(() => JSON.parse(readFileSync(conf + '/settings.json', 'utf8')).pictureChoices?.[vault + '/web.md']?.web === true, 'saved', 3000).catch(() => {});
  ok('in settings.json', JSON.parse(readFileSync(conf + '/settings.json', 'utf8')).pictureChoices?.[vault + '/web.md']?.web === true);
  await ev(`void window.forgePad.run('file.close')`); await sleep(200);
  await open(vault + '/web.md');
  ok('reopened, it doesn’t ask again', !(await asks()).length && (await pics()).img.length === 3);

  await open(vault + '/web2.md');
  ok('another note asks for itself', (await asks()).length === 2);
  await answer('web', 'no'); await sleep(300);
  p = await pics();
  ok('Don’t load leaves small placeholders', !(await asks()).length && p.img.length === 0 && p.held.length === 2 && /click to load/.test(p.held[0]) && (await choices())[vault + '/web2.md']?.web === false, p);
  await ev(`const s=document.querySelector('.cm-content .cm-lp-remote');s.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}))`); await sleep(300);
  p = await pics();
  ok('a click still loads that one picture', p.img.length === 1 && p.held.length === 1, p);

  await open(vault + '/out.md');
  a = await asks(); p = await pics();
  ok('pictures from outside the vault ask, with the file', a.length === 2 && a.every((t) => t.startsWith('outside: Picture from outside the vault: ')) && a[0].includes('../outside/p.png') && a[1].includes(outside + '/p.png') && /breaks if the file is moved or renamed\. Your answer is kept for this note\.Don’t showShow them$/.test(a[0]), a);
  ok('the one in the vault shows', imgSrcs(p).join() === 'in.png', p);
  await answer('outside', 'yes'); await sleep(300);
  p = await pics();
  ok('Show them shows them', p.img.length === 3 && (await choices())[vault + '/out.md']?.outside === true, p);

  await open(outside + '/note.md');
  ok('a note outside the vault shows pictures in its own folder without asking', !(await asks()).length && (await pics()).img.length === 1, [await asks(), await pics()]);

  const prefsOpen = async () => { await ev(`void window.forgePad.run('settings.prefs')`); await until(() => ev(`return !!document.querySelector('[data-k=remoteImages]')`), 'prefs'); };
  const history = () => ev(`return {text:document.getElementById('pic-history').textContent,off:document.getElementById('forget-pictures').disabled,label:document.getElementById('forget-pictures').textContent}`);
  await prefsOpen();
  const opts = await ev(`return [...document.querySelector('[data-k=remoteImages]').options].map(o=>o.value+'='+o.textContent).join('|')`);
  ok('Preferences: Always load them, Ask for each note, Don’t load them', opts === 'always=Always load them|ask=Ask for each note|deny=Don’t load them', opts);
  let h = await history();
  ok('the Pictures section counts the answers, with Clear…', h.label === 'Clear…' && h.text === 'Your answers about pictures are kept for 3 notes.' && !h.off, h);
  ok('the minimap warning box is gone', !(await ev(`return !!document.querySelector('[data-k=minimapWarn]')`)));
  await ev(`const s=document.querySelector('[data-k=remoteImages]');s.value='deny';s.dispatchEvent(new Event('change'))`);
  await ev(`document.getElementById('forget-pictures').click()`);
  await until(msgbox, 'confirm', 3000);
  ok('Clear asks first', (await msgbox()).includes('Are you sure you want to clear the picture permission history?'), await msgbox());
  await ev(`[...document.querySelectorAll('.msgbox .bt')].find(b=>b.textContent==='Cancel').click()`); await sleep(200);
  ok('Cancel keeps the answers', Object.keys(await choices()).length === 3 && !(await msgbox()));
  await ev(`document.getElementById('forget-pictures').click()`); await until(msgbox, 'confirm', 3000);
  await ev(`[...document.querySelectorAll('.msgbox .bt')].find(b=>b.textContent==='Clear').click()`); await sleep(200);
  h = await history();
  ok('Clear empties them, and Preferences stays open', JSON.stringify(await choices()) === '{}' && h.text === 'No note has an answer about pictures yet.' && h.off, [await choices(), h]);
  await ev(`document.getElementById('pref-done').click()`);
  await open(vault + '/web3.md');
  ok('Don’t load them: no question, placeholders', !(await asks()).length && (await pics()).held.length === 1);
  await prefsOpen();
  await ev(`const s=document.querySelector('[data-k=remoteImages]');s.value='always';s.dispatchEvent(new Event('change'))`); await ev(`document.getElementById('pref-done').click()`); await sleep(300);
  ok('Always load them: no question, pictures', !(await asks()).length && (await pics()).img.length === 1, await pics());
  await open(vault + '/out.md');
  ok('outside the vault asks again after Clear, even with Always', (await asks()).some((t) => t.startsWith('outside')), await asks());
  // canvas cards ask the same way
  await ev(`void window.forgePad.openPaths(arguments[0])`, [vault + '/board.canvas']);
  await until(() => ev(`return document.querySelectorAll('.cv-node').length === 2`), 'canvas', 8000);
  await ev(`const s=window.forgePad.settings;s.remoteImages='ask';s.pictureChoices={}`);
  await ev(`void window.forgePad.run('settings.prefs')`); await until(() => ev(`return !!document.querySelector('[data-k=remoteImages]')`), 'prefs');
  await ev(`const s=document.querySelector('[data-k=remoteImages]');s.value='ask';s.dispatchEvent(new Event('change'))`); await ev(`document.getElementById('pref-done').click()`); await sleep(400);
  const cards = () => ev(`return [...document.querySelectorAll('.cv-node')].map(n=>(n.querySelector('.cm-lp-picask')?.dataset.picKind||'')+'|'+n.querySelectorAll('img').length)`);
  ok('canvas: a text card and a file card from outside the vault ask', (await cards()).join() === 'web|0,outside|0', await cards());
  const tops = await ev(`return [...document.querySelectorAll('.cv-node')].map(n=>n.style.left+n.style.top).join()`);
  await ev(`for (const k of ['web','outside']) { const b=document.querySelector('.cv-node .cm-lp-picask[data-pic-kind='+k+'] [data-pic-answer=yes]'); for (const t of ['pointerdown','mousedown']) b.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,button:0})); }`); await sleep(500);
  ok('canvas: answering shows the pictures, and the cards stay put', (await cards()).join() === '|1,|1' && (await ev(`return [...document.querySelectorAll('.cv-node')].map(n=>n.style.left+n.style.top).join()`)) === tops, [await cards(), await ev(`return [...document.querySelectorAll('.cv-node')].map(n=>n.textContent+' '+(n.querySelector('img')?.src||'')).join(' / ')`)]);
  writeFileSync(S + '/pic-outside.png', Buffer.from(await call('GET', `/session/${sid}/screenshot`), 'base64'));
} catch (e) { fails++; console.log('FAIL', e.message); }
finally { if (sid) await call('DELETE', `/session/${sid}`).catch(() => {}); const gone = new Promise(r => drv.once('exit', r)); drv.kill(); await gone; }
process.exit(fails ? 1 : 0);
