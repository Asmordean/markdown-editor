// Comparisons with the two texts beside each other.
import { test, until, wait } from './app.mjs';

const lines = (n, f = (i) => 'line ' + i) => Array.from({ length: n }, (_, i) => f(i + 1));
const one = lines(300), two = lines(300);
two.splice(9, 1, 'LINE ten, changed'); two.splice(20, 0, 'added a', 'added b', 'added c'); two.splice(250, 4); // 10 changed, 3 more, 4 fewer
await test({ files: { '1.txt': one.join('\n') + '\n', '2.txt': two.join('\n') + '\n', 'n.md': '# A\n\none\ntwo\n' }, settings: { defaultMode: 'source', minimap: false } }, async (t) => {
  const { ev, ok, same, run, open, keys, text, vault } = t;
  const press = (label) => ev(`[...document.querySelectorAll('#banner .bt')].find((b)=>b.textContent===arguments[0]).click()`, label);
  const sides = () => ev(`return [...document.querySelectorAll('#pane-a-ed > .cm-editor')].map((e)=>e.querySelector('.cm-sideName')?.textContent||'')`);
  const beside = () => until(() => ev(`return !!document.querySelector('.cm-original .cm-line')`), 'side by side');
  // How far apart the same line is on the two sides, for every line on screen that both have.
  const apart = () => ev(`const at=(q)=>new Map([...document.querySelectorAll(q+' .cm-line')].map((l)=>[l.textContent,l.getBoundingClientRect().top]));
    const a=at('.cm-original'),b=at('.cm-sideRight');let most=0,n=0;for(const [s,y] of a)if(b.has(s)){n++;most=Math.max(most,Math.abs(y-b.get(s)))}return [n>10,most<1.5]`);
  const scroll = (q, y) => ev(`document.querySelector(arguments[0]+' > .cm-scroller').scrollTop=arguments[1]`, q, y);
  const marks = () => ev(`return [document.querySelectorAll('.cm-original .cm-removedLine').length,document.querySelectorAll('.cm-sideRight .cm-changedLine').length,document.querySelectorAll('.side-undo button').length]`);

  await ev(`const left=arguments[0];void window.forgePad.openDiff(async ()=>left)`, ['1.txt', '2.txt'].map((n) => `${vault}/${n}`)); await beside(); await wait(400);
  same('the first file is on the left', await sides(), ['1.txt', '2.txt']); same('the second is the one to edit', (await text()).split('\n')[9], 'LINE ten, changed');
  await scroll('.cm-sideRight', 0); await wait(300); await t.shot('/tmp/side-by-side.png');
  same('changes are marked on their own side', await marks(), [1, 4, 2]); same('− on the left, + on the right', await ev(`return ['.cm-original','.cm-sideRight'].map((q)=>[...new Set([...document.querySelectorAll(q+' .cm-diffSign .cm-gutterElement')].filter((e)=>e.style.visibility!=='hidden').map((e)=>e.textContent).filter(Boolean))].join())`), ['−', '+']);
  same('and the lines are level', await apart(), [true, true]);
  await scroll('.cm-sideRight', 2500); await wait(300); same('also further down', await apart(), [true, true]);
  await scroll('.cm-original', 1e6); await wait(400); same('scrolling the left side moves the right one', await apart(), [true, true]);
  await ev(`window.forgePad.view.focus()`); await keys(['ctrl', 'f']); await wait(300); await scroll('.cm-sideRight', 1e6); await wait(400); same('level at the end with the search bar open', await apart(), [true, true]); await keys(['esc']);

  await scroll('.cm-sideRight', 0); await wait(400);
  await ev(`document.querySelector('.side-undo button').click()`); await wait(300); same('the arrow puts the left side’s text back', [(await text()).split('\n')[9], (await marks())[2]], ['line 10', 1]);
  await run('edit.undo'); await wait(200); same('and Undo takes that back', (await text()).split('\n')[9], 'LINE ten, changed');
  await ev(`const v=window.forgePad.view;v.dispatch({selection:{anchor:v.state.doc.line(9).from}});v.focus()`); const ln = () => ev(`const s=window.forgePad.view.state;return s.doc.lineAt(s.selection.main.head).number`);
  await keys(['down']); await keys(['down']); const down = await ln(); await keys(['up']); await keys(['up']); same('the arrow keys pass a change line by line', [down, await ln()], [11, 9]);
  const [x, y] = await ev(`const b=[...document.querySelectorAll('.cm-original .cm-line')].find((l)=>l.textContent==='line 12').getBoundingClientRect();return [b.left+20,b.top+8]`); const was = await text(); await t.click(x, y); await keys('q');
  same('the left side can be clicked but not typed in', [await ev(`return !!document.activeElement.closest('.cm-original')`), await text() === was], [true, true]); await ev(`window.forgePad.view.focus()`);
  await run('view.wrap'); await wait(400); same('level with word wrap too', await apart(), [true, true]); await run('view.wrap');

  await press('Inline'); await wait(200); ok('Inline shows one text', !(await ev(`return !!document.querySelector('.cm-original,.side-undo')`)) && await ev(`return !!document.querySelector('.cm-deletedChunk .cm-deletedLine')&&document.querySelector('.cm-deletedChunk').offsetHeight>0`));
  await until(() => t.saved().diffSideBySide === false, 'remembered'); ok('and that’s remembered', true);
  await press('Side by side'); await beside(); ok('Side by side brings it back', true); await press('Close comparison'); await wait(200);
  ok('closing it leaves nothing behind', !(await ev(`return !!document.querySelector('.cm-original,.side-undo,.side-by-side')`)));

  // Unsaved changes against the saved file.
  await open('n.md'); await t.put('# A\n\nONE|\ntwo\n'); await run('file.compare'); await beside(); await wait(300);
  same('unsaved text is on the right of the saved file', await sides(), ['n.md (saved file)', 'n.md (your text)']); same('with the change marked', await marks(), [1, 1, 1]);
  await keys('x'); await wait(200); same('typing goes on the right', await ev(`return [document.querySelector('.cm-original .cm-content').innerText.includes('ONEx'),document.querySelector('.cm-sideRight .cm-content').innerText.includes('ONEx')]`), [false, true]);
  await open('1.txt'); ok('another tab has no left side', !(await ev(`return !!document.querySelector('.cm-original')`))); await open('n.md'); await beside(); ok('and coming back shows it again', true);
  await press('Done'); await wait(150); ok('Done ends it', !(await ev(`return !!document.querySelector('.cm-original')`)));
});
