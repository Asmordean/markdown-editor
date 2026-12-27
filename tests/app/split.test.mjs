// Split view: each pane has its own tabs, tabs and vault files are dragged between them, a file can be
// in both, commands go to the pane being used, and the split comes back at the next start.
import { readFileSync, readdirSync } from 'node:fs';
import { test, until, wait } from './app.mjs';

const files = { 'a.md': '# A\n\ntext\n', 'b.md': '# B\n\nmore\n', 'c.js': 'let x;\n', 'd.md': '# D\n', 'e.md': '# E\n', 'f.canvas': '{"nodes":[{"id":"1","type":"text","text":"card","x":0,"y":0,"width":200,"height":80}],"edges":[]}' };
await test({ files, settings: { side: true, sideTab: 'vault' } }, async (t) => {
  const { ev, ok, same, run, open, keys, text, vault, item } = t;
  /** The tabs of both panes, the shown one in brackets, and * on the pane being used. */
  const panes = () => ev(`return ['a','b'].map((p)=>{const e=document.getElementById('pane-'+p);if(e.hidden)return '-';return [...e.querySelectorAll('.tab')].map((b)=>{const n=b.querySelector('.nm').textContent.replace(/\\..*/,'');return b.classList.contains('active')?'['+n+']':n}).join(' ')+(e.classList.contains('focused')?'*':'')}).join(' | ')`);
  const is = async (name, want) => { await until(async () => (await panes()) === want, want, 4000).catch(() => {}); same(name, await panes(), want); };
  const mid = (sel, fx = 0.5, fy = 0.5) => ev(`const r=document.querySelector(arguments[0]).getBoundingClientRect();return [r.left+r.width*arguments[1],r.top+r.height*arguments[2]]`, sel, fx, fy);
  const tab = (p, name) => ev(`const b=[...document.querySelectorAll('#pane-'+arguments[0]+' .tab')].find((x)=>x.querySelector('.nm').textContent===arguments[1]).getBoundingClientRect();return [b.left+18,b.top+b.height/2]`, p, name);
  const row = (name) => ev(`const b=[...document.querySelectorAll('#vault-list .ol')].find((x)=>x.dataset.path.endsWith('/'+arguments[0])).getBoundingClientRect();return [b.left+20,b.top+b.height/2]`, name);
  const drag = async (from, to, held) => {
    const act = (actions) => t.call('POST', t.at('/actions'), { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions }] });
    const go = ([x, y], duration) => ({ type: 'pointerMove', duration, x: Math.round(x), y: Math.round(y) });
    await act([go(from, 0), { type: 'pointerDown', button: 0 }, go([from[0] + 10, from[1] + 12], 60), go(to, 200)]);
    await wait(700); await held?.();
    await act([{ type: 'pointerUp', button: 0 }]); await wait(400);
  };
  const windows = async () => (await t.call('GET', t.at('/window/handles'))).length;
  const rendered = () => ev(`return ['a','b'].map((p)=>!!document.querySelector('#pane-'+p+' .cm-rendered'))`);
  // Not a real right click: the driver lets go of the wrong button after it, and drags no longer start.
  const menuOf = async (p, name) => { const [x, y] = await tab(p, name); await ev(`document.elementFromPoint(arguments[0],arguments[1]).dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:arguments[0],clientY:arguments[1]}))`, x, y); await until(() => ev(`return !document.getElementById('popup').hidden`), 'tab menu'); };

  for (const f of ['a.md', 'b.md', 'c.js', 'd.md']) await open(f);
  await is('one pane to start with', 'a b c [d]* | -');

  // Dragging a tab to the right side of the note splits the view.
  await drag(await tab('a', 'c.js'), await mid('#pane-a-ed', 0.9), async () => ok('the place it would open is shown', await ev(`return !!document.querySelector('.pane-drop')`)));
  await is('a tab dropped on the right side opens a second pane there', 'a b [d] | [c]*');
  ok('nothing of the drag is left behind', !(await ev(`return !!document.querySelector('.drag-ghost, .tab-drop, .pane-drop, .tabs.reordering')`)));
  // …and in split view dragging goes to the other pane, not to a new window.
  await drag(await tab('a', 'b.md'), await mid('#pane-b-ed'));
  await is('a tab dropped on the other pane moves there', 'a [d] | c [b]*'); same('and not to a new window', await windows(), 1);
  await drag(await tab('b', 'b.md'), await mid('#pane-b-ed')); await is('dropped on its own pane, it stays', 'a [d] | c [b]*'); same('still one window', await windows(), 1);
  const c = await tab('b', 'c.js'); await drag(await tab('a', 'a.md'), [c[0] - 12, c[1]]); await is('dropped on the other tab bar, it goes to that place', '[d] | [a] c b*');

  const x = await ev(`const r=(s)=>document.querySelector(s).getBoundingClientRect(),b=r('#pane-b-close'),t=r('#tabs-b'),p=r('#pane-b');return [Math.abs(b.right-p.right)<1.5,Math.abs(b.top-t.top)<1.5&&Math.abs(b.bottom-t.bottom)<1.5,t.right<=b.left+.5]`);
  same('Close split view is at the far right of the tab bar', x, [true, true, true]);

  // Each pane has its own current tab, and commands go to the one being used.
  await t.click(...await tab('a', 'd.md')); await is('clicking a pane uses it', '[d]* | [a] c b');
  await keys(['ctrl', 'tab']); await is('Ctrl+Tab stays in the pane', '[d]* | [a] c b');
  await t.click(...await tab('b', 'b.md')); await keys(['ctrl', 'tab']); await is('and goes round its tabs', '[d] | [a] c b*');
  await t.click(...await row('e.md')); await is('a file from the vault opens in the pane being used', '[d] | a [e] c b*');
  await t.click(...await row('d.md')); await is('one that’s open is shown where it is', '[d]* | a [e] c b');
  ok('the status bar and title follow', (await ev(`return document.getElementById('title-hint').textContent`)).endsWith('/d.md'));
  await open('e.md').catch(() => {}); await run('file.close'); await is('Close closes the tab of the pane being used', '[d] | a [c] b*');
  await drag(await row('e.md'), await mid('#pane-a-ed')); await is('a file dragged from the vault opens where it’s dropped', 'd [e]* | a [c] b');
  await drag(await row('b.md'), await mid('#pane-a-ed')); await is('even one that’s in the other pane', 'd e [b]* | a [c] b');

  // The same file in both panes.
  await t.click(...await tab('b', 'b.md')); await is('now it’s shown in both', 'd e [b] | a c [b]*');
  await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,insert:'typed '},userEvent:'input.type'})`);
  const both = () => ev(`return ['a','b'].map((p)=>document.querySelector('#pane-'+p+' .cm-content').textContent.includes('typed'))`);
  same('typing in one shows in the other', await both(), [true, true]);
  same('and marks both tabs', await ev(`return [...document.querySelectorAll('.tab.dirty .nm')].map((e)=>e.textContent)`), ['b.md', 'b.md']);
  await t.click(...await tab('a', 'b.md')); await run('edit.undo'); same('undo works from either', await both(), [false, false]);
  await run('file.close'); await is('closing it in one pane keeps the other, and doesn’t ask', 'd [e]* | a c [b]');

  // Closing the split, and a pane that runs out of tabs.
  await t.click(...await tab('b', 'b.md')); await run('view.split'); await is('closing split view keeps every tab', 'd e a c [b]* | -');
  await menuOf('a', 'a.md'); await item('Open in Split View'); await is('Open in Split View puts another tab in the second pane', 'd e c [b] | [a]*');
  await run('file.close'); await is('a pane without tabs closes', 'd e c [b]* | -');

  // Source and rendered.
  await run('view.split'); await is('splitting shows the file twice', 'd e c [b] | [b]*'); same('source on the left, rendered on the right', await rendered(), [false, true]);
  await ev(`document.getElementById('pane-b-close').click()`); await is('its X closes it too', 'd e c [b]* | -'); await ev(`window.forgePad.settings.splitRendered='left'`); await run('view.split'); await until(async () => (await panes()).endsWith('[b]*'), 'split'); await wait(100);
  same('or the other way round, when chosen', await rendered(), [true, false]);
  await keys(['ctrl', '/']); same('Ctrl+/ is for the pane being used', await rendered(), [true, true]);

  // Unsaved text of both panes is kept, and the split with it.
  await menuOf('a', 'e.md'); await item('Move to Other Pane'); await is('Move to Other Pane', 'd c [b] | b [e]*');
  await ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,insert:'draft '},userEvent:'input.type'})`);
  const temp = () => readdirSync(vault + '/.temp').map((f) => readFileSync(vault + '/.temp/' + f, 'utf8'));
  await until(() => temp().includes('draft # E\n'), 'draft'); const s = await until(() => temp().map((f) => { try { return JSON.parse(f); } catch { return null; } }).find((f) => f?.split), 'session');
  same('the session knows the panes', [s.split.used, s.tabs.filter((r) => r.side && !r.twin).map((r) => r.name), s.tabs.filter((r) => r.twin).map((r) => r.name)], [1, ['e.md'], ['b.md']]);
  await ev(`void setTimeout(()=>location.reload(),0)`); await wait(500); await until(() => ev(`return !!window.forgePad&&!!document.querySelector('.tab')`), 'started again');
  await is('and it comes back at the next start', 'd c [b] | b [e]*'); same('with the unsaved text', await text(), 'draft # E\n');

  // A canvas has its board in either pane.
  const boards = () => ev(`return ['a','b'].map((p)=>{const c=document.querySelector('#pane-'+p+' .cv');return !!c&&!c.hidden&&c.textContent.includes('card')})`);
  await t.click(...await row('f.canvas')); await is('a canvas opens in the second pane', 'd c [b] | b e [f]*'); same('with its board there', await boards(), [false, true]);
  await drag(await tab('b', 'f.canvas'), await mid('#pane-a-ed')); await is('and moves', 'd c b [f]* | b [e]'); same('board and all', await boards(), [true, false]);
});
