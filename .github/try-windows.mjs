import { chromium } from 'playwright-core';
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ps = (c) => { writeFileSync('p.ps1', c); try { return execSync('powershell -NoProfile -ExecutionPolicy Bypass -File p.ps1', { encoding: 'utf8' }).trim(); } catch (e) { return 'ERR ' + e.message.slice(0, 300); } };
const W = `Add-Type @"
using System;using System.Text;using System.Runtime.InteropServices;
public class U{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
[DllImport("user32.dll")]public static extern bool GetWindowRect(IntPtr h,out R r);[DllImport("user32.dll",CharSet=CharSet.Unicode)]public static extern IntPtr FindWindow(string c,string t);[DllImport("user32.dll")]public static extern bool PostMessage(IntPtr h,uint m,IntPtr a,IntPtr b);[DllImport("user32.dll")]public static extern bool MoveWindow(IntPtr h,int x,int y,int w,int c,bool r);public struct R{public int l,t,r,b;}}
"@
`;
const fg = () => ps(W + `$h=[U]::GetForegroundWindow();$s=New-Object Text.StringBuilder 200;[void][U]::GetWindowText($h,$s,200);$r=New-Object U+R;[void][U]::GetWindowRect($h,[ref]$r);"$($s.ToString()) [$($r.l),$($r.t),$($r.r-$r.l)x$($r.b-$r.t)]"`);
const xClose = (t) => ps(W + `[void][U]::PostMessage([U]::FindWindow([NullString]::Value,"${t}"),0x10,0,0)`);
const move = (t, x, y, w, h) => ps(W + `[void][U]::MoveWindow([U]::FindWindow([NullString]::Value,"${t}"),${x},${y},${w},${h},$true)`);
const shot = (n) => console.log(ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing;$b=[Windows.Forms.Screen]::PrimaryScreen.Bounds;$i=New-Object Drawing.Bitmap $b.Width,$b.Height;$g=[Drawing.Graphics]::FromImage($i);$g.CopyFromScreen(0,0,0,0,$b.Size);$k=New-Object Drawing.Bitmap $i,([int]($b.Width*0.8)),([int]($b.Height*0.8));$m=New-Object IO.MemoryStream;$k.Save($m,[Drawing.Imaging.ImageFormat]::Jpeg);'SHOT ${n} '+[Convert]::ToBase64String($m.ToArray())`));
const keys = (k) => ps(`Add-Type -AssemblyName System.Windows.Forms;[Windows.Forms.SendKeys]::SendWait("${k}")`);
mkdirSync('shots', { recursive: true });
const vault = process.cwd() + '\\tryvault'; mkdirSync(vault, { recursive: true }); writeFileSync(vault + '\\a.txt', 'one\ntwo\nthree two\n');
const conf = process.env.APPDATA + '\\ca.forgepad.dev'; mkdirSync(conf, { recursive: true });
writeFileSync(conf + '\\settings.json', JSON.stringify({ vault, checkUpdates: false, defaultMode: 'source', templatePlacesAsked: { [vault]: true } }));
setTimeout(() => { console.log('OUT OF TIME'); process.exit(1); }, 240000);
const app = spawn(process.argv[2], [vault + '\\a.txt'], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9222' }, stdio: 'inherit' });
app.on('exit', (c) => console.log('app exit', c));
let b; for (let i = 0; i < 40 && !b; i++) { await wait(500); b = await chromium.connectOverCDP('http://127.0.0.1:9222').catch((e) => { if (i === 39) console.log(e.message); return null; }); }
if (!b) { shot('failed'); console.log(ps('Get-CimInstance Win32_Process | Where-Object { $_.Name -match "forgepad|webview2" } | ForEach-Object { $_.CommandLine }'), fg()); console.log(ps('Get-NetTCPConnection -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess | Out-String')); process.exit(1); }
const ctx = b.contexts()[0];
const errors = []; let main; for (let i = 0; i < 40 && !main; i++) { main = ctx.pages()[0]; await wait(250); } if (!main) { console.log('no page', JSON.stringify(await (await fetch('http://127.0.0.1:9222/json')).json())); process.exit(1); }
for (const p of [main]) { p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => m.type() === 'error' && errors.push(m.text())); }
await main.waitForFunction(() => window.forgePad && document.querySelector('.tab'));
await wait(1500);
console.log('main', main.url(), '|', fg());
const list = async () => (await (await fetch('http://127.0.0.1:9222/json')).json()).map((t) => t.type + ' ' + t.url + ' ' + t.title);
await main.evaluate(() => { const o = window.open; window.kids = []; window.open = (...a) => { const t = performance.now(), w = o.apply(window, a); window.kids.push(w); console.log('open', Math.round(performance.now() - t)); window.took = Math.round(performance.now() - t); return w; }; });
const state = () => main.evaluate(() => { const w = window.kids.at(-1); if (!w) return 'null'; if (w.closed) return 'closed'; const d = w.document, m = d.querySelector('.modal,.sw'); return { took: window.took, cls: d.documentElement.className, mode: d.compatMode, w: w.innerWidth, h: w.innerHeight, box: m && [m.offsetWidth, m.offsetHeight], focus: d.hasFocus(), act: d.activeElement?.name || d.activeElement?.id || d.activeElement?.className, sheets: d.styleSheets.length }; });
const count = () => main.evaluate(() => window.kids.filter((w) => !w.closed && w.document.querySelector('.modal,.sw')).length);
for (const [cmd, title] of [['search.find', 'Find, Replace and Filter'], ['search.filter'], ['help.open', 'ForgePad Help'], ['settings.prefs', 'Preferences'], ['settings.toolbar', 'Configure Toolbar'], ['edit.columnEditor', 'Column Editor'], ['help.about', 'ForgePad']]) {
  const t0 = Date.now();
  await main.evaluate((c) => void window.forgePad.run(c), cmd);
  await main.waitForFunction(() => { const w = window.kids.at(-1); return w && !w.closed && w.document.documentElement.className.startsWith('float') && !w.document.documentElement.classList.contains('measure'); }, null, { timeout: 8000 }).catch((e) => console.log('NOT FILLED', e.message.split('\n')[0]));
  const ms = Date.now() - t0;
  await wait(900);
  console.log('\n' + cmd, ms + 'ms', JSON.stringify(await state().catch((e) => e.message)), '| front:', fg());
  shot(cmd);
  if (cmd === 'search.find') { keys('two{ENTER}'); await wait(500); console.log('found', await main.evaluate(() => { const v = window.forgePad.view, s = v.state.selection.main; return v.state.sliceDoc(s.from, s.to); })); move(title, 40, 60, 700, 300); await wait(700); console.log('moved', fg(), JSON.stringify(await state())); }
  if (cmd === 'settings.prefs') { keys('{F1}'); await wait(1500); console.log('F1', fg(), await count()); keys('{ESC}'); await wait(500); console.log('esc', fg(), await count()); xClose('Preferences'); }
  else keys('{ESC}');
  await wait(600);
  console.log('closed', await count(), fg(), JSON.stringify(await list()));
}
await main.evaluate(() => void window.forgePad.run('search.filter')); await wait(1200); console.log('\nagain', fg(), JSON.stringify(await state()));
keys('two'); await wait(400);
await main.evaluate(() => window.kids.at(-1).document.querySelector('[name=apply]').click()); await wait(1200);
console.log('question', fg(), JSON.stringify(await state())); shot('question');
keys('{ENTER}'); await wait(700); console.log('answered', fg(), JSON.stringify(await main.evaluate(() => window.forgePad.view.state.doc.toString())), await count());
console.log('errors', JSON.stringify(errors.filter((e) => !/ipc.localhost/.test(e))));
console.log('settings', await main.evaluate(() => JSON.stringify(window.forgePad.settings.floatPlaces)));
await main.evaluate(() => { document.title = 'MAINWIN'; }); console.log('list', JSON.stringify(await list())); ps(W + `[void][U]::PostMessage((Get-Process forgepad).MainWindowHandle,0x10,0,0)`); await wait(2500); shot('end'); console.log('front at the end', fg());
process.exit(0);
