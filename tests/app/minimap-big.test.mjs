// Files that are a lot of work for the minimap: one huge line, and more lines than it has the patience for.
import { test, until, wait } from './app.mjs';

const svg = `<svg xmlns="http://www.w3.org/2000/svg">\n<image href="data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(150000)}"/>\n${'<path d="M1 2"/>\n'.repeat(300)}</svg>\n`;
await test({ files: { 'book.svg': svg, 'many.txt': 'a\n'.repeat(8e6), 'small.txt': 'hello\n' }, settings: { wrap: true, side: false, spell: false } }, async (t) => {
  const { ev, ok, same, open, run, saved, vault } = t;
  const shown = () => ev(`return !!document.querySelector('#pane-a .cm-minimap-gutter')`);
  const dialog = () => ev(`return document.querySelector('.modal, .dialog, [role=dialog], [role=alertdialog]')?.textContent || ''`);
  const press = (label) => ev(`[...document.querySelectorAll('button')].find((b)=>b.textContent===arguments[0]&&b.offsetParent).click()`, label);
  let began = Date.now(); await open('book.svg'); await wait(300); await ev(`return 1`);
  ok('a line of 3.6 million characters opens quickly, word wrap on', Date.now() - began < 8000, Date.now() - began);
  ok('and has its minimap', await shown());
  const rows = await ev(`return document.querySelector('.cm-minimap-gutter canvas').fpRows`); ok('with the rows of that line in it', rows > 5000 && rows < 200000, rows);
  began = Date.now(); for (let i = 1; i < 6; i++) await ev(`window.forgePad.view.scrollDOM.scrollTop=arguments[0]`, i * 500);
  ok('scrolling stays quick', Date.now() - began < 3000, Date.now() - began);

  await ev(`void window.forgePad.openPaths([arguments[0]])`, vault + '/many.txt');
  await until(async () => (await ev(`return document.querySelector('.tab.active .nm').textContent`)) === 'many.txt' && !(await shown()), 'minimap off', 60000);
  ok('a file that takes too long opens without the minimap', true);
  ok('and the status bar says so', /minimap is off for many\.txt/.test(await ev(`return document.getElementById('st-session').textContent`)));
  same('the setting stays on', await ev(`return window.forgePad.settings.minimap`), true);
  await run('view.minimap'); await until(dialog, 'a warning'); ok('asking for it warns first', /isn’t recommended/.test(await dialog()), await dialog());
  await press('Cancel'); await wait(100); ok('Cancel leaves it off', !(await shown()));
  await open('small.txt'); await wait(100); ok('other files have theirs', await shown());
  await open('many.txt'); await wait(300); ok('back in the big one it’s still off', !(await shown()));
  await run('view.minimap'); await until(dialog, 'the warning again'); await press('Show anyway');
  await until(async () => (await shown()) && (await ev(`return document.querySelector('.cm-minimap-gutter canvas').width`)) > 0, 'shown', 60000);
  await wait(500); ok('Show anyway shows it, however long it takes', await shown());
  await run('view.minimap'); await wait(200); ok('and it can be turned off again', !(await shown()));
});
