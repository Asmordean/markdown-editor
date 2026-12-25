// The mark for unsaved changes in a tab's corner, and blank space at the end of a file, which is no change:
// not for the mark, and not in comparisons.
import { readFileSync, writeFileSync } from 'node:fs';
import { test, until, wait } from './app.mjs';

const A = '# A\n\none\ntwo\n';
await test({ files: { 'a.md': A, 'b.md': A + '\n  \n\n', 'c.md': '# A\n\none\nthree' }, settings: { defaultMode: 'source' } }, async (t) => {
  const { ev, ok, same, run, open, keys, put, text, vault } = t;
  const dirty = () => ev(`return document.querySelector('.tab.active').classList.contains('dirty')`);
  const mark = () => ev(`const b=document.querySelector('.tab.active'),m=b.querySelector('.mark'),r=m.getBoundingClientRect(),q=b.getBoundingClientRect(),s=document.createElement('i');b.append(s);const c=(v)=>{s.style.color=v;return getComputedStyle(s).color};const out={is:getComputedStyle(m).stroke,dim:c('var(--bd)'),accent:c('var(--ac)'),corner:Math.abs(r.left-q.left)<2&&Math.abs(r.bottom-q.bottom)<2};s.remove();return out`);
  const caretEnd = () => ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:v.state.doc.length}});v.focus()`);
  const signs = () => ev(`return [document.querySelectorAll('#pane-a .cm-changedLine').length,document.querySelectorAll('#pane-a .cm-deletedChunk').length]`);
  const banner = () => ev(`const b=document.getElementById('banner');return b.hidden?'':b.innerText`);
  const disk = (n) => readFileSync(`${vault}/${n}`, 'utf8');

  // The mark.
  await open('a.md'); let m = await mark();
  ok('a saved file has a dim mark in the corner', m.is === m.dim && m.corner, m);
  await caretEnd(); await keys('x'); m = await mark();
  ok('unsaved changes give it the colour of the tab’s highlight', await dirty() && m.is === 'rgb(63, 185, 80)', m);
  await keys(['back']); m = await mark(); ok('and undoing them dims it again', !(await dirty()) && m.is === m.dim, m);

  // Blank space at the end.
  await caretEnd(); await keys(['enter'], ' ', ['enter']); same('blank lines at the end are no unsaved change', [await dirty(), (await text()).length > A.length], [false, true]);
  await keys('z'); ok('text after them is', await dirty()); await keys(['back']); ok('and without it they aren’t again', !(await dirty()));
  await put('# A\n\n\none\ntwo\n'); ok('a blank line further up is a change', await dirty());
  await put('# A\n\none \ntwo\n'); ok('and so is a space at the end of a line', await dirty());
  await put(A + '\n\n'); await run('file.save'); await until(() => disk('a.md') === A + '\n\n', 'saved'); ok('saving writes them', true);
  // The file is written again as it was: nothing typed since may be lost to a reload.
  await caretEnd(); await keys(['enter']); const mine = await text(); await wait(1100); writeFileSync(`${vault}/a.md`, A + '\n\n'); await wait(2600);
  same('a file touched by another program isn’t loaded again', await text(), mine);
  await caretEnd(); await keys('mine'); await wait(1100); writeFileSync(`${vault}/a.md`, A); await wait(2600);
  same('nor is a change at its end only worth a question', [await banner(), await dirty()], ['', true]);

  // Comparing with the saved file.
  await put('# A\n\nONE\ntwo\n\n\n'); await run('file.compare'); await until(() => ev(`return !!document.querySelector('#pane-a .cm-deletedChunk')`), 'comparison');
  same('a comparison shows the changed line only', await signs(), [1, 1]);
  await caretEnd(); await keys(['enter'], ['enter']); await wait(100); same('also after more blank lines', await signs(), [1, 1]);
  await keys('more'); await wait(100); ok('but text at the end shows', (await signs())[0] > 1, await signs());
  await run('edit.undo'); await wait(100); await put('# A\n\none\ntwo\n\n\n\n'); await wait(100);
  same('and with the old text back, nothing does', [await signs(), await dirty()], [[0, 0], false]);

  // Comparing two files.
  const compare = async (n) => { await run('file.compareWith'); await until(() => ev(`return [...document.querySelectorAll('.palette .pi')].some((x)=>x.innerText.includes(arguments[0]))`, n), 'the list'); await ev(`[...document.querySelectorAll('.palette .pi')].find((x)=>x.innerText.includes(arguments[0])).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}))`, n); await until(async () => (await banner()).includes(n), 'compared'); await wait(150); };
  await open('c.md'); await open('b.md'); await open('a.md'); await put(A); await run('file.save'); await until(() => disk('a.md') === A, 'saved');
  await compare('b.md'); same('files that differ only at the end show no changes', await signs(), [0, 0]); ok('and are said to be the same', /are the same, except for blank space at the end/.test(await banner()), await banner());
  await open('a.md'); await compare('c.md'); same('other changes show', await signs(), [1, 1]);
});
