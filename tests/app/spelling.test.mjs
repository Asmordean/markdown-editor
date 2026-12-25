// Spell check with ForgePad's own English dictionaries, and the user's dictionary.
import { test, until, wait } from './app.mjs';

const text = 'The colour of a mispeled word, a `wrod` in code, https://exmple.com/wrod, setings.json, code_nme, NASA and $wrod$.\n\nWe dont.\n\n```\nwrod\n```\n\n| hed |\n|---|\n| cel |\n';
await test({ files: { 'a.md': text, 'b.js': '// wrod\n', 'c.txt': 'plain wrod\n' }, settings: { spellLang: 'en_GB', minimap: false } }, async (t) => {
  const { ev, ok, same, run, open, keys, put, saved } = t;
  const marked = (at = '#pane-a') => ev(`return [...document.querySelectorAll(arguments[0]+' .cm-misspelled')].map((x)=>x.textContent)`, at);
  const menu = (word) => ev(`const e=[...document.querySelectorAll('.cm-misspelled')].find((x)=>x.textContent===arguments[0]),r=e.getBoundingClientRect();return !e.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+r.width/2,clientY:r.top+r.height/2}))`, word);
  const items = () => ev(`return [...document.querySelectorAll('#popup .mi')].map((b)=>b.firstChild.textContent)`);
  await open('a.md'); await run('view.source');
  await until(async () => (await marked()).length, 'marks');
  same('misspelled words are marked, code, addresses, names and formulas aren’t', await marked(), ['mispeled', 'dont', 'hed', 'cel']);
  ok('with a wavy line', /wavy/.test(await ev(`return getComputedStyle(document.querySelector('.cm-misspelled')).textDecoration + getComputedStyle(document.querySelector('.cm-misspelled')).textDecorationStyle`)));
  await run('view.rendered'); await wait(100); same('in Rendered mode too', (await marked()).slice(0, 2), ['mispeled', 'dont']);

  ok('a right-click on one opens our menu', await menu('mispeled')); const list = await items();
  ok('with suggestions', list[0] === 'misspelled' && list.includes('Add to Dictionary'), list);
  await t.item('misspelled'); ok('which replace the word', (await t.text()).startsWith('The colour of a misspelled word'), await t.text());
  await put('Teh |cat'); await until(async () => (await marked()).length, 'Teh'); await menu('Teh'); same('swapped letters are put right first', (await items())[0], 'The'); await keys(['esc']);

  // Real clicks: they take the caret to the word, and it has to come back.
  const rightClick = async (word) => { const r = await ev(`const r=[...document.querySelectorAll('.cm-misspelled')].find((x)=>x.textContent===arguments[0]).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]`, word); await t.click(...r, { button: 2 }); };
  const caret = () => ev(`const s=window.forgePad.view.state,m=s.selection.main;return s.sliceDoc(0,m.anchor)+'|'+s.sliceDoc(m.anchor,m.head)+(m.empty?'':'|')+s.sliceDoc(m.head)`);
  await put('A mispeled word and then| more.'); await until(async () => (await marked()).length, 'word'); await rightClick('mispeled'); await t.item('misspelled');
  same('the caret stays where it was after a correction', await caret(), 'A misspelled word and then| more.');
  await run('edit.undo'); same('and after undoing it', await caret(), 'A mispeled word and then| more.');
  await put('|Start of a mispeled word'); await until(async () => (await marked()).length, 'word'); await rightClick('mispeled'); await t.item('misspelled'); same('also before the word', await caret(), '|Start of a misspelled word');
  await put('Just a mispeled| word'); await until(async () => (await marked()).length, 'word'); await rightClick('mispeled'); await t.item('misspelled'); same('and right after it', await caret(), 'Just a misspelled| word');
  await put('A mispeled word and then| more.'); await until(async () => (await marked()).length, 'word'); await rightClick('mispeled'); await t.item('Add to Dictionary'); same('and after Add to Dictionary', await caret(), 'A mispeled word and then| more.'); await ev(`window.forgePad.settings.dictionary=[]`);

  await put('A Frobnitz|'); await run('edit.addWord'); await until(() => saved().dictionary?.includes('Frobnitz'), 'saved'); await wait(60); same('Edit › Add Word to Dictionary', await marked(), []);
  await put('My wordz here. Wordz again.|'); await until(async () => (await marked()).length === 2, 'both'); await menu('wordz'); await t.item('Add to Dictionary'); await wait(80); same('Add to Dictionary takes the marks off, with a capital too', await marked(), []);
  await put('|'); await keys('a wrod'); same('a word isn’t marked while it’s typed', await marked(), []); await keys(' '); same('but once it’s finished', await marked(), ['wrod']);

  await run('settings.prefs'); await until(() => ev(`return !!document.getElementById('edit-words')`), 'preferences');
  await ev(`document.getElementById('edit-words').click()`); same('Edit words… lists them', await ev(`return document.querySelector('.dict-words').value`), 'Frobnitz\nwordz');
  await ev(`document.querySelector('.dict-words').value='wrod';document.getElementById('dw-save').click();document.getElementById('pref-cancel').click()`); await wait(80); same('and what is changed there counts at once', await marked(), []);
  await ev(`window.forgePad.settings.dictionary=[]`);

  await put('colour color|'); await wait(80); same('British spelling', await marked(), ['color']);
  await run('settings.prefs'); await ev(`const s=document.querySelector('[data-k=spellLang]');s.value='en_US';s.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('pref-done').click()`);
  await until(async () => (await marked())[0] === 'colour', 'American'); ok('another dictionary', true);

  await open('b.js'); same('code files aren’t checked', await marked(), []);
  await open('c.txt'); await until(async () => (await marked())[0] === 'wrod', 'text file'); ok('text files are', true);
  await run('settings.spell'); await wait(60); same('and it can be turned off', await marked(), []);
  same('the webview’s own checker is off with ours', await ev(`return document.querySelector('.cm-content').getAttribute('spellcheck')`), 'false');
});
