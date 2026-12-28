// Find and replace in the editor: CodeMirror's search with a panel of ForgePad's own, for "extended" text
// as in Notepad++: \n for a line break, \t for a tab, \x41 and \u00e9 for any other character.
//
// The editor holds every line break as "\n" and a file gets its own back when it's saved, so \r\n, \n
// and (in a regular expression) \R all mean "a line break", whatever the file uses.
import { runScopeHandlers } from '@codemirror/view';
import {
  SearchQuery, setSearchQuery, getSearchQuery, search,
  findNext, findPrevious, selectMatches, replaceNext, replaceAll, closeSearchPanel
} from '@codemirror/search';

const CODES = { n: '\n', r: '\r', t: '\t', 0: '\0', '\\': '\\' };
const ESCAPE = /\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|([nrt0\\]))/g;
/** "a\tb" as typed, to the text it stands for. A backslash before anything else is just a backslash. */
const decode = (typed) => typed
  .replace(ESCAPE, (_, x, u, c) => (x || u ? String.fromCharCode(parseInt(x || u, 16)) : CODES[c]))
  .replace(/\r\n/g, '\n');
const encode = (text) => text.replace(/[\\\n\r\t\0]/g, (c) => '\\' + Object.keys(CODES).find((k) => CODES[k] === c));

/**
 * What to search for and put in its place, from what was typed: { find, replace, problem }, where `problem`
 * says why it can't be done. `find` stays a pattern with `regexp`; replacements in one always know \n and \t.
 */
export function searchText({ find, replace = '', extended, regexp }) {
  let problem = '';
  // An even number of backslashes before it: "\\R" is a backslash and an R.
  if (regexp) find = find.replace(/(?<!\\)((?:\\\\)*)(?:\\r\\n|\\R)/g, '$1\\n');
  else if (extended) {
    find = decode(find);
    if (find.includes('\r')) problem = 'Use \\n: it finds every line break, also \\r\\n';
  }
  if (regexp || extended) {
    replace = decode(replace).replace(/\r/g, '\n');
    // With a \0 the file would open as a binary one, and half a \uD83D\uDE00 can't be saved.
    if (/[\0\ud800-\udfff]/u.test(replace)) problem ||= 'Text files can’t have that character in them';
  }
  return { find, replace, problem };
}
/** Text from the editor, as it's typed in the search box. */
export const searchTyped = (text, extended) => (extended ? encode(text) : text);

let settings = {}, setSetting = () => {};
export function initSearch(deps) { ({ settings, setSetting } = deps); }
export const extendedOn = () => !!settings.searchExtended;
export const setExtended = (on) => { if (on !== extendedOn()) setSetting('searchExtended', on); };
export const EXTENDED_HELP = 'Extended: \\n line break, \\t tab, \\\\ backslash, \\x41 or \\u0041 any character';

// What was typed for a query, which itself has the decoded text.
const typedFor = new WeakMap();
function typed(q) {
  const known = typedFor.get(q);
  if (known) return known;
  // CodeMirror made it from the selected text. Several lines only fit in the box as \n.
  const extended = !q.regexp && (extendedOn() || q.search.includes('\n'));
  return { find: q.regexp ? q.search.replace(/\n/g, '\\n') : searchTyped(q.search, extended), replace: q.replace, extended };
}

function el(tag, attrs, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k in e && typeof v !== 'string') e[k] = v; else e.setAttribute(k, v);
  e.append(...children);
  return e;
}

function searchPanel(view) {
  let query, shown;
  const field = (name, label, more) => el('input', { class: 'cm-textfield', name, placeholder: label, 'aria-label': label, spellcheck: 'false', onchange: commit, onkeyup: commit, ...more });
  const box = (name, onchange = commit) => el('input', { type: 'checkbox', name, onchange });
  const button = (name, label, run) => el('button', { class: 'cm-button', name, type: 'button', onclick: () => { commit(); run(view); } }, label);
  const find = field('search', 'Find', { 'main-field': 'true' }), replace = field('replace', 'Replace');
  const matchCase = box('case'), word = box('word');
  // One or the other: a regular expression has its own \n and \t.
  const re = box('re', () => { if (re.checked) extended.checked = false; commit(); });
  const extended = box('extended', () => { if (extended.checked) re.checked = false; setExtended(extended.checked); commit(); });
  const note = el('span', { class: 'cm-search-note', role: 'status' });

  const values = () => ({ find: find.value, replace: replace.value, extended: extended.checked, regexp: re.checked, caseSensitive: matchCase.checked, wholeWord: word.checked });
  function commit() {
    const v = values(), now = JSON.stringify(v);
    if (now === shown) return;
    shown = now;
    const t = searchText(v);
    note.textContent = t.problem;
    // An empty search does nothing, which is what a problem should do.
    query = new SearchQuery({ search: t.problem ? '' : t.find, replace: t.replace, literal: true, regexp: v.regexp, caseSensitive: v.caseSensitive, wholeWord: v.wholeWord });
    typedFor.set(query, v);
    view.dispatch({ effects: setSearchQuery.of(query) });
  }
  function show(q) {
    query = q;
    const t = typed(q);
    find.value = t.find; replace.value = t.replace; extended.checked = t.extended;
    matchCase.checked = q.caseSensitive; re.checked = q.regexp; word.checked = q.wholeWord;
    typedFor.set(q, values());
    shown = JSON.stringify(values());
    note.textContent = searchText(values()).problem;
  }

  const dom = el('div', { class: 'cm-search' },
    find, button('next', 'next', findNext), button('prev', 'previous', findPrevious), button('select', 'all', selectMatches),
    el('label', {}, matchCase, 'match case'), el('label', {}, re, 'regexp'), el('label', {}, word, 'by word'),
    el('label', { title: EXTENDED_HELP }, extended, 'extended (\\n, \\t…)'), note,
    ...(view.state.readOnly ? [] : [el('br', {}), replace, button('replace', 'replace', replaceNext), button('replaceAll', 'replace all', replaceAll)]),
    el('button', { name: 'close', type: 'button', 'aria-label': 'close', onclick: () => closeSearchPanel(view) }, '×'));
  dom.addEventListener('keydown', (e) => {
    if (runScopeHandlers(view, e, 'search-panel')) { e.preventDefault(); return; }
    if (e.key !== 'Enter' || (e.target !== find && e.target !== replace)) return;
    e.preventDefault();
    commit();
    (e.target === replace ? replaceNext : e.shiftKey ? findPrevious : findNext)(view);
  });
  show(getSearchQuery(view.state));
  return {
    dom,
    mount: () => find.select(),
    update(u) {
      for (const tr of u.transactions) for (const e of tr.effects) if (e.is(setSearchQuery) && e.value !== query) show(e.value);
    }
  };
}

/** Editor extension: the panel above. `literal`, as the queries come decoded. */
export const searching = search({ literal: true, createPanel: searchPanel });
