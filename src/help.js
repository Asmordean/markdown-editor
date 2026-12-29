// Help › ForgePad Help (F1): the pages of help.md, with a search. Loaded the first time it's opened.
// The window isn't modal, so people can try what they're reading about.
import MarkdownIt from 'markdown-it';
import * as P from './platform.js';
import { modal } from './prefs.js';
import { isFloating } from './float.js';
import { slug } from './links.js';
import source from './help.md?raw';

const make = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

/** help.md as [{ id, title, group, also, body }], body being an element with the page's content. */
function readPages() {
  const md = new MarkdownIt({ html: true, typographer: true }); // our own text, and its comments have to be found
  const tokens = md.parse(source, {}), pages = [];
  let group = '', from = 0;
  const finish = (to) => {
    const page = pages.at(-1);
    if (!page || page.body) return;
    page.body = make('div', 'hp-text');
    page.body.innerHTML = md.renderer.render(tokens.slice(from, to).filter((t) => t.type !== 'html_block'), md.options, {});
    page.also = tokens.slice(from, to).map((t) => (t.type === 'html_block' && /<!--\s*also:([^]*?)-->/.exec(t.content)?.[1]) || '').join(' ').trim();
  };
  tokens.forEach((t, i) => {
    if (t.type !== 'heading_open' || t.level || t.tag > 'h2') return;
    finish(i);
    const title = tokens[i + 1].content;
    if (t.tag === 'h1') group = title;
    else { pages.push({ id: slug(title), title, group }); from = i + 3; }
  });
  finish(tokens.length);
  for (const p of pages) p.words = { title: p.title.toLowerCase(), also: p.also.toLowerCase(), body: p.body.textContent.toLowerCase().replaceAll('’', "'") };
  return pages;
}

const SMALL = new Set('a an and the to of in on is it i do does how what where can my with for'.split(' '));

/** What to look for: the words typed, without the small ones and common endings (“sorting” finds “sort”). */
function wordsOf(query) {
  const all = query.toLowerCase().replaceAll('’', "'").split(/[\s,?]+/).filter(Boolean);
  const said = all.filter((w) => !SMALL.has(w));
  return (said.length ? said : all).map((w) => (/^[a-z]+$/.test(w) ? w.replace(/^(.{3,}?)(ing|ed|s)$/, '$1') : w));
}

/** The pages that have every word, best first. */
export function findPages(pages, query) {
  const words = wordsOf(query);
  const starts = (text, w) => text.startsWith(w) || text.includes(' ' + w);
  const score = (p) => {
    let sum = 0;
    for (const w of words) {
      const s = (starts(p.words.title, w) ? 40 : p.words.title.includes(w) ? 20 : 0) + (starts(p.words.also, w) ? 12 : p.words.also.includes(w) ? 4 : 0)
        + (p.words.body.includes(w) ? 2 + Math.min(6, p.words.body.split(w).length - 1) : 0);
      if (!s) return 0;
      sum += s;
    }
    return sum;
  };
  return pages.map((p) => ({ p, s: score(p) })).filter((x) => x.s).sort((a, b) => b.s - a.s).map((x) => x.p);
}

/** Marks the words in `el`. Returns the first mark. */
function markWords(el, words) {
  const nodes = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) nodes.push(walk.currentNode);
  const any = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  for (const n of nodes) {
    const parts = n.data.split(any);
    if (parts.length > 1) n.replaceWith(...parts.map((t, i) => (i % 2 ? make('mark', '', t) : t)));
  }
  return el.querySelector('mark');
}

/** The part of a page's text around the first of the words, for the list of results. */
function snippet(page, words) {
  const blocks = [...page.body.querySelectorAll('p, li, tr, pre')].map((b) => b.textContent.replace(/\s+/g, ' ').trim());
  const has = (b) => words.filter((w) => b.toLowerCase().includes(w)).length;
  const best = blocks.reduce((a, b) => (has(b) > has(a) ? b : a), blocks[0] || '');
  const at = Math.max(0, Math.min(...words.map((w) => best.toLowerCase().indexOf(w)).filter((i) => i >= 0), best.length));
  const from = at > 40 && at < best.length ? best.indexOf(' ', at - 30) + 1 : 0;
  return (from ? '…' : '') + best.slice(from, from + 110) + (best.length > from + 110 ? '…' : '');
}

let pages, open = null, last = '';

/** Opens the help, or brings it to the front when it's open. */
export function openHelp() {
  if (open?.el.isConnected) { if (!isFloating(open.el)) document.body.append(open.el); open.focus(); return; }
  pages ||= readPages();
  const m = modal(`
    <h2>ForgePad Help</h2>
    <div class="pf-side hp-side">
      <input type="search" class="pf-search" placeholder="Search help…" aria-label="Search help" spellcheck="false">
      <nav class="pf-cats" aria-label="Help pages"></nav>
      <p class="pf-none hint" role="status" hidden>Nothing found. Try another word.</p>
    </div>
    <article class="hp-page" tabindex="0"></article>`, { modeless: true, key: 'help' });
  const box = m.el.querySelector('.modal'), search = m.el.querySelector('.pf-search'), list = m.el.querySelector('.pf-cats'), article = m.el.querySelector('.hp-page');
  box.classList.add('hp-modal');
  open = { el: m.el, focus: () => { m.focus(); search.focus(); search.select(); } };

  let shown = pages, words = [];
  const show = (id) => {
    const page = pages.find((p) => p.id === id) || pages[0];
    last = page.id;
    const body = page.body.cloneNode(true);
    article.replaceChildren(make('h3', 'hp-title', page.title), body);
    article.scrollTop = 0;
    const first = words.length && markWords(body, words);
    // Close to the top, the page is better seen from its start.
    if (first && first.getBoundingClientRect().bottom > article.getBoundingClientRect().bottom) first.scrollIntoView({ block: 'center' });
    for (const b of list.querySelectorAll('.pf-cat')) {
      const on = b.dataset.page === page.id;
      b.classList.toggle('on', on);
      if (on) { b.setAttribute('aria-current', 'page'); b.scrollIntoView({ block: 'nearest' }); } else b.removeAttribute('aria-current');
    }
  };
  const draw = () => {
    const query = search.value.trim();
    words = query ? wordsOf(query) : [];
    shown = query ? findPages(pages, query) : pages;
    let group = '';
    list.replaceChildren(...shown.flatMap((p) => {
      const b = make('button', 'pf-cat');
      b.dataset.page = p.id;
      b.append(make('span', '', p.title));
      if (query) {
        const s = make('span', 'hp-snip', snippet(p, words));
        markWords(s, words);
        b.append(s);
        return [b];
      }
      const head = p.group === group ? [] : [make('div', 'hp-group', p.group)];
      group = p.group;
      return [...head, b];
    }));
    m.el.querySelector('.pf-none').hidden = !!shown.length;
    if (shown.length) show(query ? shown[0].id : last);
    else article.replaceChildren();
  };
  const step = (by) => {
    const next = shown[shown.findIndex((p) => p.id === last) + by];
    if (next) show(next.id);
    return next;
  };

  search.addEventListener('input', draw);
  list.addEventListener('click', (e) => { const b = e.target.closest('.pf-cat'); if (b) show(b.dataset.page); });
  article.addEventListener('click', (e) => {
    const href = e.target.closest('a')?.getAttribute('href');
    if (!href) return;
    e.preventDefault();
    if (!href.startsWith('#')) { P.openUrl(href).catch((err) => P.showError(String(err))); return; }
    if (search.value) { search.value = ''; draw(); } // the page may not be among the results
    show(href.slice(1));
  });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && search.value) { e.preventDefault(); e.stopPropagation(); search.value = ''; draw(); search.focus(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); open.focus(); }
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !article.contains(e.target)) {
      e.preventDefault();
      if (step(e.key === 'ArrowDown' ? 1 : -1) && e.target !== search) list.querySelector('.on').focus();
    }
  });
  draw();
  setTimeout(open.focus, 0);
}
