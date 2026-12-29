// Colours in the Vault list, and the squares beside colour codes in Source mode.
import { existsSync, readFileSync } from 'node:fs';
import { test, until, wait } from './app.mjs';

const css = 'a { color: #f00; }\nb { color: #333; background: #1b6ac9; }\n/* fixes #123 */\nc { width: 1px; }\n';
const md = '# Notes\n\nBrand #1b6ac9 and #FFAA0080.\n\nSee #123 and #add, a #facade.\n\n`#abc` in code, page.html#ffffff\n';
await test({ files: { 'one.md': md, 'two.md': 'x\n', 'Work/deep.md': 'y\n', 'c.css': css }, settings: { side: true, sideTab: 'vault', minimap: false } }, async (t) => {
  const { ev, ok, same, run, open, vault, conf } = t, file = vault + '/.forgepad/colours.json';
  const row = `[...document.querySelectorAll('#vault-list .ol')].find((b)=>b.dataset.path.endsWith(arguments[0]))`;
  const colour = (name) => ev(`const e=${row};return e&&(e.style.color||'usual')`, name);
  const right = (name) => ev(`const b=${row},r=b.getBoundingClientRect();b.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+20,clientY:r.top+5}))`, name);
  const pick = async (name, label) => { await right(name); await t.item('Colour'); await until(() => ev(`return document.querySelectorAll('.popup').length>1`), 'submenu'); await ev(`[...[...document.querySelectorAll('.popup')].at(-1).querySelectorAll('.mi')].find((b)=>b.firstChild.textContent===arguments[0]).click()`, label); await wait(150); };
  await until(() => colour('two.md'), 'the list');
  await right('two.md'); await t.item('Colour'); await until(() => ev(`return document.querySelectorAll('.popup').length>1`), 'submenu');
  same('the menu has the usual colour and six more', await ev(`return [...[...document.querySelectorAll('.popup')].at(-1).querySelectorAll('.mi')].map((b)=>b.firstChild.textContent)`), ['Default', ...[1, 2, 3, 4, 5, 6].map((n) => 'Colour ' + n)]);
  await t.keys(['esc']);
  await pick('two.md', 'Colour 3'); await until(async () => (await colour('two.md')) === 'var(--vc3)', 'coloured'); ok('a file gets its colour', true);
  await pick('/Work', 'Colour 5'); await until(async () => (await colour('/Work')) === 'var(--vc5)', 'folder'); same('a folder too; others stay as they were', await colour('one.md'), 'usual');
  same('kept in the vault', JSON.parse(readFileSync(file, 'utf8')), { 'two.md': 3, Work: 5 });
  ok('themes say what the colours are', /"vaultColor6": "#/.test(readFileSync(conf + '/themes/dark.json', 'utf8')) && /^#/.test(await ev(`return getComputedStyle(document.documentElement).getPropertyValue('--vc3').trim()`)));
  await right('two.md'); await t.item('Rename'); await until(() => ev(`return !!document.getElementById('an-name')`), 'rename'); await ev(`document.getElementById('an-name').value='three.md';document.getElementById('an-ok').click()`);
  await until(async () => (await colour('three.md')) === 'var(--vc3)', 'renamed'); ok('it follows a rename', !('two.md' in JSON.parse(readFileSync(file, 'utf8'))));
  await pick('three.md', 'Default'); await until(async () => (await colour('three.md')) === 'usual', 'default'); same('Default takes it off', JSON.parse(readFileSync(file, 'utf8')), { Work: 5 });

  const squares = () => ev(`return [...document.querySelectorAll('#pane-a .colour-square')].map((s)=>s.getAttribute('aria-label'))`);
  await open('c.css'); await wait(100); same('a square beside each line with a colour, not beside #123', await squares(), ['#f00', '#333, #1b6ac9']);
  ok('between the number and the text', await ev(`const g=[...document.querySelectorAll('#pane-a .cm-gutter')].map((x)=>x.className),n=g.findIndex((c)=>c.includes('lineNumbers')),k=g.findIndex((c)=>c.includes('cm-colours'));return k===n+1`));
  same('in the colour', await ev(`return getComputedStyle(document.querySelector('.colour-square')).backgroundColor`), 'rgb(255, 0, 0)');
  ok('all of it shows', await ev(`const s=document.querySelector('.colour-square').getBoundingClientRect(),g=document.querySelector('.cm-colours').getBoundingClientRect();return s.left-g.left>=1&&g.right-s.right>=1`));
  // The editor measures its lines a moment after a file opens. Until then a click counts for another line.
  const measured = () => until(() => ev(`const v=window.forgePad.view,b=v.lineBlockAt(v.state.doc.line(2).from);return Math.abs(v.documentTop+b.top-v.contentDOM.querySelectorAll('.cm-line')[1].getBoundingClientRect().top)<2`), 'lines measured');
  const square = async (i) => { await measured(); const p = await ev(`const r=document.querySelectorAll('#pane-a .colour-square')[arguments[0]].getBoundingClientRect();return [r.left+5,r.top+5]`, i); await t.click(...p); };
  const cards = () => ev(`return [...document.querySelectorAll('.colour-card')].map((c)=>{const s=c.querySelector('.colour-swatch'),em=parseFloat(getComputedStyle(s).fontSize);return [c.querySelector('.colour-code').textContent,s.offsetWidth/em,s.offsetHeight/em,...[...c.querySelectorAll('input')].map((x)=>+x.value)]})`);
  const line = (n) => ev(`return window.forgePad.view.state.doc.line(arguments[0]).text`, n);
  await ev(`window.forgePad.view.dispatch({selection:{anchor:3}})`);
  await square(1); same('a click shows cards 8em by 3em with the code and its red, green and blue', await cards(), [['#333', 8, 3, 51, 51, 51], ['#1b6ac9', 8, 3, 27, 106, 201]]);
  ok('the sliders are right of the swatch', await ev(`const c=document.querySelector('.colour-card');return c.querySelector('.colour-sliders').getBoundingClientRect().left>c.querySelector('.colour-swatch').getBoundingClientRect().right`));
  same('the caret stays', await ev(`return window.forgePad.view.state.selection.main.head`), 3);
  const drag = async (card, i, part) => { const r = await ev(`const r=document.querySelectorAll('.colour-card')[arguments[0]].querySelectorAll('input')[arguments[1]].getBoundingClientRect();return [r.left,r.top+r.height/2,r.width]`, card, i); const v = (await cards())[card][3 + i]; await t.click(r[0] + 7 + (r[2] - 14) * v / 255, r[1], { to: [r[0] + r[2] * part, r[1]] }); };
  await drag(0, 0, 1); same('dragging a slider changes the code', await line(2), 'b { color: #ff3333; background: #1b6ac9; }'.replace('#ff3333', '#f33'));
  await drag(1, 2, 0); same('the second code on the line too', await line(2), 'b { color: #f33; background: #1b6a00; }');
  await t.keys(['right']); await t.keys(['right']); same('arrow keys go by one', await line(2), 'b { color: #f33; background: #1b6a02; }');
  same('the card follows', (await cards())[1], ['#1b6a02', 8, 3, 27, 106, 2]);
  await t.keys(['esc']); same('Esc closes it', await cards(), []); ok('with the editor in focus', await ev(`return window.forgePad.view.hasFocus`));
  await run('edit.undo'); await run('edit.undo'); await run('edit.undo'); same('a drag is one step to undo', await line(2), 'b { color: #f33; background: #1b6ac9; }');
  await square(0); same('a short code', (await cards())[0][0], '#f00'); await drag(0, 1, 0.5); ok('gets six digits when it needs them', /^a \{ color: #ff[0-9a-f]{2}00; \}$/.test(await line(1)), await line(1));
  await t.click(600, 400); same('a click elsewhere closes the card', await cards(), []);
  await square(0); await run('edit.undo'); same('and so does another change to the text', await cards(), []);
  await open('one.md'); await run('view.source'); await wait(100); same('in a note: real codes, not issue numbers, tags or links', await squares(), ['#1b6ac9, #FFAA0080', '#abc']);
  await square(0); await drag(1, 1, 0); ok('capitals and transparency stay', /#FF000080/.test(await t.text()), await t.text()); await t.keys(['esc']);
  await run('view.rendered'); await wait(60); same('none in Rendered mode', await squares(), []);
});
