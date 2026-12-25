// The toolbar people arrange, icons in the menus, each pane's own Source / Rendered button, split view
// in the other mode, and closing brackets.
import { test, until, wait } from './app.mjs';

await test({ files: { 'a.md': '# A\n\ntext\n', 'b.md': '# B\n\nmore\n', 'c.js': 'let x;\n' } }, async (t) => {
  const { ev, ok, same, run, open, keys, put, text, menu, saved } = t;
  const bar = () => ev(`return [...document.querySelectorAll('#toolbar > *')].filter((b)=>!b.hidden).map((b)=>b.dataset.cmd||(b.matches('.sep')?'|':'<>')).join(' ')`);
  await open('b.md'); await open('a.md'); const usual = await bar();
  ok('the usual toolbar', usual.startsWith('file.new note.today file.open file.save') && usual.includes('fmt.bold') && usual.endsWith('<> view.minimap view.theme'), usual);
  same('every button has an icon and a name', await ev(`return [...document.querySelectorAll('#toolbar .ib')].filter((b)=>!b.querySelector('svg > *')||!b.getAttribute('aria-label')).length`), 0);
  await open('c.js'); const code = await bar(); ok('no Markdown buttons for code, and no line left over', !code.includes('fmt.') && !/\| (\||<>)/.test(code), code);
  await open('a.md');

  // Icons in the menus.
  for (const name of ['File', 'Edit', 'Search', 'View', 'Format', 'Vault', 'Settings', 'Help']) {
    await menu(name);
    const bare = await ev(`return [...document.querySelectorAll('#popup .mi')].filter((b)=>!b.querySelector('svg > *')&&!b.querySelector('.arrow')&&!b.disabled).map((b)=>b.firstChild.textContent)`);
    same(`${name}: every item has an icon`, bare, []); await keys(['esc']);
  }

  // Configure Toolbar.
  const row = (box, name) => ev(`const r=[...document.querySelectorAll('#tbc-'+arguments[0]+' .tbc-row')].find((x)=>x.querySelector('span').textContent===arguments[1]);r.scrollIntoView({block:'nearest'});const b=r.getBoundingClientRect();return {x:Math.round(b.left+60),y:Math.round(b.top+b.height/2)}`, box, name);
  const drag = async (a, b) => { const act = (type, more) => ({ type, ...more }); await t.call('POST', t.at('/actions'), { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: [act('pointerMove', { duration: 0, ...a }), act('pointerDown', { button: 0 }), act('pointerMove', { duration: 80, x: a.x, y: a.y + 8 }), act('pointerMove', { duration: 80, ...b }), act('pointerUp', { button: 0 })] }] }); await wait(80); };
  const mine = () => ev(`return [...document.querySelectorAll('#tbc-mine .tbc-row span:first-of-type')].map((x)=>x.textContent)`);
  const press = (id) => ev(`document.getElementById(arguments[0]).click()`, 'tbc-' + id);
  await run('settings.toolbar'); await until(() => ev(`return !!document.querySelector('#tbc-mine .tbc-row')`), 'the window');
  same('it offers what isn’t on the toolbar yet', await ev(`return [...document.querySelectorAll('#tbc-all .tbc-row span:first-of-type')].map((x)=>x.textContent).filter((x)=>x==='Bold'||x==='Strikethrough')`), ['Strikethrough']);
  await drag(await row('mine', 'Open'), await row('mine', 'New').then((p) => ({ ...p, y: p.y - 6 }))); same('dragging a button changes the order', (await mine()).slice(0, 3), ['Open', 'New', 'Daily Note']);
  await drag(await row('all', 'New Window'), await row('mine', 'New').then((p) => ({ ...p, y: p.y - 6 }))); same('dragging one in adds it there', (await mine()).slice(0, 3), ['Open', 'New Window', 'New']);
  await drag(await row('mine', 'Daily Note'), { x: 420, y: 300 }); ok('dragging one out removes it', !(await mine()).includes('Daily Note'), await mine());
  await press('down'); await press('ok');
  const now = await bar(); ok('OK puts it to use', now.startsWith('file.open file.newWindow'), now);
  await until(() => saved().toolbar?.[0] === 'file.open', 'saved');
  await ev(`document.querySelector('#toolbar [data-cmd="file.save"]').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:100,clientY:50}))`);
  await t.item('Remove'); ok('right-click removes a button', !(await bar()).includes('file.save '), await bar());
  await run('settings.toolbar'); await press('reset'); await press('ok'); same('Reset brings the usual one back', await bar(), usual);
  await until(() => saved().toolbar === null, 'saved as the usual one');

  // Source / Rendered in the pane, and split view.
  const rendered = (pane) => ev(`return !!document.querySelector('#pane-'+arguments[0]+' .cm-rendered')`, pane);
  same('the note is rendered', await rendered('a'), true);
  await ev(`document.getElementById('pane-a-mode').click()`); same('its button shows the source', await rendered('a'), false);
  await keys(['ctrl', '/']); same('Ctrl+/ too', await rendered('a'), true);
  await wait(300);
  const clear = () => ev(`return ['a','b'].every((p)=>{const g=document.querySelector('#pane-'+p+' .cm-minimap-gutter'),b=document.querySelector('#pane-'+p+' .pane-tools');return !g||!b.offsetWidth||b.getBoundingClientRect().right<=g.getBoundingClientRect().left})`);
  ok('the button stays clear of the minimap', await clear());
  await run('view.split'); await until(() => ev(`return !!document.querySelector('#pane-b .cm-editor')`), 'split');
  same('splitting a rendered note shows its source beside it', [await rendered('a'), await rendered('b')], [true, false]);
  await wait(300); ok('both panes’ buttons are clear of the minimaps', await clear());
  await keys(['ctrl', '/']); same('Ctrl+/ switches the pane being used', [await rendered('a'), await rendered('b')], [true, true]);
  await run('view.split'); await run('view.source'); await run('view.split'); await wait(200);
  same('and a source beside it rendered', [await rendered('a'), await rendered('b')], [false, true]);
  await ev(`document.getElementById('pane-b-file').click()`); await t.item('b.md'); await until(() => ev(`return document.querySelector('#pane-b .cm-content').textContent.includes('more')`), 'other file'); ok('the pane’s file can be changed', await ev(`return document.getElementById('pane-b-file').textContent==='b.md'`));
  await run('view.split'); await run('view.rendered');

  // Brackets.
  await open('c.js'); await put('|'); await keys('('); same('a bracket is closed', await text(), '()'); await keys(['back']); same('and Backspace takes both', await text(), '');
  await run('settings.prefs'); await until(() => ev(`return !!document.querySelector('[data-k=autoClose]')`), 'preferences');
  await ev(`for(const k of ['autoClose','splitOther']) document.querySelector('[data-k='+k+']').click(); document.getElementById('pref-done').click()`);
  await put('|'); await keys('("'); same('turned off, only what is typed goes in', await text(), '("');
  await put('(|)'); await keys(['back']); same('and Backspace takes one', await text(), ')');
  await open('a.md'); await put('|'); await keys('['); same('in other tabs too', await text(), '[');
  await run('view.split'); await wait(200); same('split view in the same mode, when chosen', [await rendered('a'), await rendered('b')], [true, true]);
});
