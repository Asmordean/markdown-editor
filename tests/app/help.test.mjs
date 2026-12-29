// Help › ForgePad Help: the pages of src/help.md, their links and the search.
import { test, until, wait } from './app.mjs';

const at = `document.querySelector('.hp-modal')`;

await test({ files: { 'a.md': 'Some text\n' } }, async (t) => {
  const { ev, ok, same, keys } = t;
  const title = () => ev(`return ${at}?.querySelector('.hp-title')?.textContent`);
  const listed = () => ev(`return [...${at}.querySelectorAll('.pf-cat')].map((b)=>b.firstChild.textContent)`);
  const search = async (q) => { await ev(`const s=${at}.querySelector('.pf-search');s.value=arguments[0];s.dispatchEvent(new Event('input'))`, q); return listed(); };
  await t.open('a.md');

  // The menu closes if the window is still settling after the start: open it until the item is there.
  await until(async () => { await t.menu('Help'); await t.item('ForgePad Help'); return true; }, 'Help menu');
  await until(() => ev(`return document.activeElement?.matches('.hp-modal .pf-search')`), 'help open with the search focused');
  same('starts at the first page', await title(), 'Unsaved work');

  // Every page has text, and every link inside the help leads to a page.
  const pages = await ev(`return [...${at}.querySelectorAll('.pf-cat')].map((b)=>{b.click();const a=${at}.querySelector('.hp-page');
    return {id:b.dataset.page,title:b.textContent,length:a.textContent.length,raw:/<!--|also:/.test(a.textContent),links:[...a.querySelectorAll('a')].map((l)=>l.getAttribute('href'))}})`);
  ok('has its pages', pages.length > 30, pages.length);
  same('no page is empty or shows its comments', pages.filter((p) => p.length < 60 || p.raw), []);
  same('page names are used once', new Set(pages.map((p) => p.id)).size, pages.length);
  same('links lead somewhere', pages.flatMap((p) => p.links).filter((h) => !/^https:/.test(h) && !pages.some((p) => '#' + p.id === h)), []);

  // What someone might type, and the page that should come first.
  for (const [q, page] of [['encrypt', 'Secure folders'], ['hot exit', 'Unsaved work'], ['how do I sort lines', 'Line tools'], ['multiple cursors', 'Several carets'],
    ['sync', 'Remote Vault'], ['side by side diff', 'Compare files'], ['encoding', 'New files and languages'], ['crlf', 'Line endings'], ['dos2unix', 'Line endings'], ['replace \\r\\n', 'Line breaks and tabs in searches'], ['extended', 'Line breaks and tabs in searches'], ['column mode', 'Block selection'], ['backlinks', 'Links between notes'], ['MERMAID', 'Diagrams'], ['{{cursor}}', 'Templates'], ['ctrl+alt+d', 'Several carets'], ['f1', 'Keyboard shortcuts']]) {
    same(`“${q}” finds ${page}`, (await search(q))[0], page);
  }
  same('shows the best result', await title(), 'Keyboard shortcuts');
  await search('sudo');
  same('a word that’s only in the search words', await title(), 'System files');
  await search('typewriter');
  ok('marks the matches', await ev(`return ${at}.querySelector('.hp-text mark')?.textContent.toLowerCase()==='typewriter'`));
  same('nothing found', await search('zzxqy'), []);
  ok('says so', await ev(`return !${at}.querySelector('.pf-none').hidden`));

  // Keys: the arrows go through the results, Esc clears the search and then closes the help.
  await search('');
  await ev(`${at}.querySelector('.pf-search').focus()`);
  await keys('macro');
  const results = await listed();
  await keys(['down']);
  same('Down shows the next result', await title(), results[1]);
  await keys(['esc']);
  ok('Esc clears the search', await ev(`return ${at}.querySelector('.pf-search').value===''`) && (await listed()).length === pages.length);

  // The note can be used while the help is open.
  const [x, y] = await ev(`const h=${at}.getBoundingClientRect(),n=document.querySelector('.cm-scroller').getBoundingClientRect();return [n.left+n.width/2,(h.bottom+n.bottom)/2]`);
  await t.click(x, y);
  await keys('X');
  ok('typing goes to the note', (await t.text()).includes('X') && await ev(`return !!${at}`), await t.text());
  await keys(['\uE031']); // F1
  await until(() => ev(`return document.activeElement?.matches('.hp-modal .pf-search')`), 'F1 goes back to the help');
  same('only one help window', await ev(`return document.querySelectorAll('.hp-modal').length`), 1);
  await keys(['esc']);
  await wait(50);
  ok('Esc closes it', await ev(`return !${at}`));
});
