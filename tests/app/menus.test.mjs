// What is in the File and Vault menus, commands that are in no menu, and the space above source text.
import { test, until, wait } from './app.mjs';

await test({ files: { 'a.md': 'First line, long enough to reach the other end of a narrow pane, where the icons are.\n', 'c.js': 'let x;\n' }, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, ok, same, run, open, keys, menu, item, put } = t;
  const labels = (el) => ev(`return [...arguments[0]==='sub'?[...document.querySelectorAll('.popup')].at(-1).children:document.getElementById('popup').children].map((b)=>b.matches('.msep')?'-':b.firstChild.textContent)`, el);
  const off = (label) => ev(`return [...document.querySelectorAll('.popup .mi')].find((b)=>b.firstChild.textContent===arguments[0]).disabled`, label);
  const sub = async (label) => { await ev(`[...document.querySelectorAll('#popup .mi')].find((b)=>b.firstChild.textContent===arguments[0]).click()`, label); await until(() => ev(`return document.querySelectorAll('.popup').length>1`), label); await wait(60); return labels('sub'); };
  await open('a.md');

  await menu('File');
  same('the File menu', await labels(), ['New', 'New Window', '-', 'New…', 'Open…', 'Open Diff…', 'Save', 'Save As…', 'Save to Vault…', 'Save All', '-', 'Export…', 'Print…', '-', 'Recent files', 'Compare…', '-', 'Exit']);
  same('New…', await sub('New…'), ['Canvas…', 'Note from Template…', 'Daily Note', 'Template…']);
  same('Export…', await sub('Export…'), ['PDF…', 'HTML…', 'DOCX…']);
  same('Compare…', await sub('Compare…'), ['With Saved File', 'With Another File…']);
  ok('comparing with the saved file needs changes', await off('With Saved File'));
  await keys(['esc']);
  same('Vault is between Macro and Settings', await ev(`return [...document.querySelectorAll('.mb')].map((b)=>b.textContent)`), ['File', 'Edit', 'Search', 'View', 'Format', 'Language', 'Macro', 'Vault', 'Settings', 'Help']);
  await menu('Vault');
  same('the Vault menu', await labels(), ['Change Vault Folder…', 'Refresh Vault', '-', 'Remote Vault…', 'Sync Now', '-', 'Version History…', 'Lock Secure Folders']);
  same('locking needs unlocked folders, version history a saved file', [await off('Lock Secure Folders'), await off('Version History…')], [true, false]);
  await keys(['esc']);

  await menu('Language'); const langs = await labels();
  ok('the Language menu is short', langs.filter((x) => x !== '-').length <= 18 && langs.at(-1) === 'Other…', langs);
  same('less common languages are under Other…', await sub('Other…'), ['C++', 'Dockerfile', 'Go', 'Java', 'PowerShell', 'Rust', 'TOML']);
  await item('Rust'); await until(() => ev(`return document.getElementById('st-lang').textContent==='Rust'`), 'Rust'); ok('and can be chosen there', true);
  await run('lang.menu'); await item('Markdown'); await until(() => ev(`return document.getElementById('st-lang').textContent==='Markdown'`), 'Markdown');

  // What left the menus is still in the command palette and can still be a button.
  await run('view.palette');
  const all = await ev(`const i=document.querySelector('.palette-in');const out={};for(const q of arguments[0]){i.value=q;i.dispatchEvent(new Event('input'));out[q]=[...document.querySelectorAll('.palette .pi span:first-child')].some((x)=>x.textContent.includes(q))}return out`, ['Open Note by Name', 'Close Tab', 'Close Other Tabs', 'Close Window', 'Recently Closed Windows', 'New › Daily Note']);
  same('the command palette has the rest', Object.entries(all).filter(([, v]) => !v), []);
  await keys(['esc']);
  same('the toolbar’s buttons have whole names', await ev(`return ['note.today','file.exportPdf','file.close'].map((c)=>document.querySelector('#toolbar [data-cmd="'+c+'"]')?.getAttribute('aria-label'))`), ['Daily Note', 'Export as PDF', 'Close Tab']);
  await run('file.closedWindows'); await until(() => ev(`return document.body.innerText.includes('no recently closed windows')`), 'said so'); ok('with no closed windows, it says so', true);

  // The icons at the top right cover no text.
  const clear = (pane) => ev(`const p=document.getElementById('pane-'+arguments[0]),b=p.querySelector('.pane-tools'),l=p.querySelector('.cm-line').getBoundingClientRect(),n=[...p.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find((x)=>x.textContent==='1'&&x.offsetHeight).getBoundingClientRect();return {tools:b.offsetWidth?b.getBoundingClientRect().bottom:0,text:l.top,number:n.top}`, pane);
  const below = (r) => r.tools > 0 && r.text >= r.tools && Math.abs(r.text - r.number) < 2;
  await put('|A line. '.repeat(30)); await wait(200);
  let r = await clear('a'); ok('source text starts below the icon', below(r), r);
  await run('view.split'); await until(() => ev(`return !!document.querySelector('#pane-b .cm-editor')`), 'split'); await wait(200);
  await ev(`document.getElementById('pane-b-mode').click()`); await wait(300);
  r = await clear('b'); ok('and in the second pane', below(r), r);
  await run('view.split'); await open('c.js'); await wait(200);
  const top = await ev(`const p=document.getElementById('pane-a-ed');return p.querySelector('.cm-line').getBoundingClientRect().top-p.getBoundingClientRect().top`);
  ok('a file without the icon has no space for it', top < 20, top);
});
