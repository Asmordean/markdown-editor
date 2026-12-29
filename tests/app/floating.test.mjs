// Dialogs in windows of their own (src/float.js, multiwindow.rs). The other tests turn that off, as they look for
// the dialogs in the page.
import { test, until, wait } from './app.mjs';

await test({ files: { 'a.txt': 'one\ntwo\nthree two\n' }, settings: { floatWindows: true, defaultMode: 'source', theme: 'dark' } }, async (t) => {
  const { ev, ok, same } = t;
  await t.open('a.txt');
  const main = await t.call('GET', t.at('/window'));
  const to = (handle) => t.call('POST', t.at('/window'), { handle });
  const others = async () => (await t.call('GET', t.at('/window/handles'))).filter((h) => h !== main);
  const seen = new Set();
  /** Goes to the window that opened last, once it's drawn. */
  const next = async () => {
    const h = await until(async () => (await others()).find((x) => !seen.has(x)), 'a new window');
    seen.add(h);
    await to(h);
    await until(() => ev(`return document.documentElement.className.startsWith('float')&&!document.documentElement.classList.contains('measure')&&innerHeight>1&&!!document.querySelector('.modal,.sw')`), 'the dialog in it');
    await wait(150);
    return h;
  };
  const gone = async (h, what) => { await to(main); ok(what, await until(async () => !(await others()).includes(h), what, 4000).catch(() => false)); };
  // Closing takes the window away before the driver has its answer.
  const click = (css) => ev(`const b=document.querySelector(arguments[0]);setTimeout(()=>b.click(),0)`, css).catch(() => {});
  const esc = () => ev(`setTimeout(()=>(document.activeElement||document.body).dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})),0)`).catch(() => {});
  const shaded = () => ev(`return !!document.querySelector('.float-shade')`);
  const fits = () => ev(`const m=document.querySelector('.modal,.sw');return Math.abs(m.offsetHeight-innerHeight)<=2&&[...m.querySelectorAll('.dlg-body,.sw-body')].every((b)=>b.scrollHeight<=b.clientHeight+1)`);

  // Search: works on the text in the other window, which stays usable.
  await t.run('search.find');
  const find = await next();
  ok('the window is as high as the dialog', await until(fits, 'fits', 3000).catch(() => false), await ev(`return [innerWidth,innerHeight,document.querySelector('.sw').offsetHeight]`));
  same('the theme comes along', await ev(`return [document.documentElement.dataset.theme,getComputedStyle(document.body).backgroundColor!=='rgba(0, 0, 0, 0)',document.compatMode]`), ['dark', true, 'CSS1Compat']);
  ok('the field has the focus', await ev(`return document.activeElement.name==='search'`));
  await ev(`const f=document.querySelector('[name=search]');f.value='two';f.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[name=next]').click()`);
  await to(main);
  same('it finds in the text', await ev(`const s=window.forgePad.view.state;return s.sliceDoc(s.selection.main.from,s.selection.main.to)`), 'two');
  ok('nothing covers the text', !(await shaded()));
  ok('the dialog is not in the page', await ev(`return !document.querySelector('.sw')`));

  // Another tab of it needs more room. A question waits in front of it.
  await to(find);
  const small = await ev(`return innerHeight`);
  await click('[data-tab=filter]');
  ok('the window grows with what is in it', await until(async () => (await ev(`return innerHeight`)) > small + 60 && fits(), 'grew', 3000).catch(() => false));
  await ev(`const f=document.querySelector('[name=rule]');f.value='two';f.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[name=keep]').click()`);
  await until(() => ev(`return !document.querySelector('[name=apply]').disabled`), 'counted');
  await click('[name=apply]');
  const question = await next();
  ok('a question about it', (await ev(`return document.querySelector('.mb-text').textContent`)).includes('deletes 1 line '));
  await to(find);
  ok('covers the search window', await shaded());
  await to(main);
  ok('and the text', await shaded());
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'n',ctrlKey:true,bubbles:true,cancelable:true}))`);
  await wait(200);
  same('shortcuts wait too', await ev(`return window.forgePad.tabs.length`), 1);
  await to(question);
  await click('.bt.primary');
  await gone(question, 'answering closes it');
  await until(async () => (await t.text()) === 'two\nthree two\n', 'the other lines deleted', 3000).catch(() => {});
  same('and the answer counts', await t.text(), 'two\nthree two\n');
  ok('the text can be used again', !(await shaded()));

  // The theme changes in open windows as well.
  await ev(`window.forgePad.setSetting?window.forgePad.setSetting('theme','light'):window.forgePad.run('view.theme')`).catch(() => {});
  const theme = await ev(`return document.documentElement.dataset.theme`);
  await to(find);
  same('the theme follows', await ev(`return document.documentElement.dataset.theme`), theme);
  await esc();
  await gone(find, 'Esc closes the search');

  // Preferences: listeners set before the window was filled still work, and its Help makes room for itself.
  await t.run('settings.prefs');
  const prefs = await next(), wide = await ev(`return innerWidth`);
  same('named by its heading', await ev(`return document.querySelector('h2').textContent`), 'Preferences');
  await click('[data-page=markdown]');
  ok('its pages', await until(() => ev(`return !document.querySelector('.pf-page[data-page=markdown]').hidden`), 'page', 2000).catch(() => false));
  await click('[data-help]');
  ok('Help beside it', await until(() => ev(`const h=document.querySelector('.dlg-help');return !!h&&innerWidth>=arguments[0]+298&&h.getBoundingClientRect().left>=arguments[0]-2`, wide), 'help', 3000).catch(() => false));
  await click('#pref-cancel');
  await gone(prefs, 'Cancel closes it');

  // Turned off, dialogs show in the page.
  await t.run('settings.prefs');
  const again = await next();
  await ev(`document.querySelector('[data-k=floatWindows]').click()`);
  await click('#pref-done');
  await gone(again, 'OK closes it');
  await t.run('search.find');
  ok('turned off, it is in the page', await until(() => ev(`return !!document.querySelector('.sw')`), 'in the page', 3000).catch(() => false));
  same('and no window opens', (await others()).length, 0);
});
