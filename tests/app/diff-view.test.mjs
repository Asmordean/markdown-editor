// Comparing two files picked in the Vault list, and File › Open Diff….
import { test, until, wait } from './app.mjs';

const files = { '1.md': 'same\none\n', '2.md': 'same\ntwo\n', '3.md': 'three\n', 'sub/1.md': 'other\n', 'bin.dat': 'a\u0000b' };
await test({ files, settings: { side: true, sideTab: 'vault' } }, async (t) => {
  const { ev, ok, same, run, item, vault, open } = t;
  const row = (name) => ev(`const b=[...document.querySelectorAll('#vault-list .ol')].find((x)=>x.dataset.path===arguments[0]).getBoundingClientRect();return [b.left+30,b.top+b.height/2]`, `${vault}/${name}`);
  const click = async (name, key) => { if (key) await ev(`const b=[...document.querySelectorAll('#vault-list .ol')].find((x)=>x.dataset.path===arguments[0]);b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,[arguments[1]]:true}))`, `${vault}/${name}`, key); else await t.click(...await row(name)); };
  const picked = () => ev(`return [...document.querySelectorAll('#vault-list .picked')].map((b)=>b.dataset.path.slice(arguments[0].length+1))`, vault);
  // Not a real right click: the driver sends a left click after it.
  const menu = async (name) => { const [x, y] = await row(name); await ev(`document.elementFromPoint(arguments[0],arguments[1]).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:arguments[0],clientY:arguments[1]}))`, x, y); await until(() => ev(`return !document.getElementById('popup').hidden`), 'menu'); return ev(`return Object.fromEntries([...document.querySelectorAll('#popup .mi')].map((b)=>[b.firstChild.textContent,!b.disabled]))`); };
  const banner = () => ev(`return document.querySelector('#banner .msg')?.textContent||''`);
  const tabs = () => ev(`return [...document.querySelectorAll('.tab .nm')].map((e)=>e.textContent)`);
  const close = () => ev(`[...document.querySelectorAll('#banner .bt')].find((b)=>b.textContent==='Close comparison').click()`);

  await until(() => row('1.md'), 'the vault');
  same('for one file, Diff View says how', (await menu('1.md'))['Diff View'], false); await t.keys(['esc']);
  const before = await tabs();
  await click('1.md', 'ctrlKey'); await click('2.md', 'ctrlKey'); same('Ctrl+click picks files', await picked(), ['1.md', '2.md']); same('and opens none', await tabs(), before);
  await click('3.md', 'ctrlKey'); same('three can’t be compared', (await menu('1.md'))['Diff View'], false); await t.keys(['esc']);
  await click('3.md', 'ctrlKey'); same('Ctrl+click again lets one go', await picked(), ['1.md', '2.md']);
  same('two can', (await menu('2.md'))['Diff View'], true); await item('Diff View');
  await until(async () => /Comparing 1\.md with 2\.md/.test(await banner()), 'comparison'); ok('Diff View compares them', await ev(`return !!document.querySelector('.cm-deletedChunk')&&!!document.querySelector('.cm-changedLine')`)); ok('as source, not rendered', !(await ev(`return !!document.querySelector('#pane-a .cm-rendered')`)));
  same('and the list has nothing picked', await picked(), []);
  await close(); await wait(100);
  await click('1.md'); await until(async () => (await tabs()).includes('1.md'), 'open'); await click('3.md', 'shiftKey'); same('Shift+click picks up to there', await picked(), ['1.md', '2.md', '3.md']);
  await click('1.md'); same('a plain click ends that', await picked(), []);

  // Unsaved text counts, in either order.
  await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,to:v.state.doc.length,insert:'same\\ntwo\\n'}})`);
  await click('2.md', 'ctrlKey'); await click('1.md', 'ctrlKey'); await menu('1.md'); await item('Diff View');
  await until(async () => /2\.md and 1\.md are the same/.test(await banner()), 'same').catch(() => {}); ok('an open file is compared as it is now', /2\.md and 1\.md are the same/.test(await banner()), await banner()); await close();

  // File › Open Diff…, with answers in place of the system's file dialog.
  const openDiff = (...answers) => ev(`const left=arguments[0];window.asked=[];void window.forgePad.openDiff(async (_,title)=>{window.asked.push(title);return left.shift()||[]})`, answers.map((a) => a.map((n) => `${vault}/${n}`)));
  await openDiff(['2.md', '3.md']); await until(async () => /Comparing 2\.md with 3\.md/.test(await banner()), 'both at once'); ok('Open Diff… takes two files at once', true); await close();
  await openDiff(['3.md'], ['sub/1.md']); await until(async () => /Comparing 3\.md with 1\.md/.test(await banner()), 'one by one'); ok('or one after the other', /3\.md/.test(await ev(`return window.asked[1]`))); await close();
  await openDiff(['1.md', 'sub/1.md']); await until(async () => /sub\/1\.md/.test(await banner()), 'folders'); ok('files with the same name are told apart', true); await close();
  await openDiff(['1.md', 'bin.dat']); const said = await until(() => ev(`return document.querySelector('.msgbox')?.innerText`), 'message'); ok('a file that isn’t text is refused', /can’t be compared/.test(said), said);
  await ev(`document.querySelector('.msgbox .bt').click()`);

  // In split view, the bar belongs to the pane with the comparison.
  await open('1.md'); await run('view.split'); await until(() => ev(`return !!document.querySelector('#pane-b .cm-editor')`), 'split');
  await openDiff(['2.md', '3.md']); await until(() => ev(`return /Comparing/.test(document.querySelector('#banner-b .msg')?.textContent)`), 'in the second pane');
  ok('the comparison’s bar is in its own pane', await ev(`return document.getElementById('banner').hidden`));
});
