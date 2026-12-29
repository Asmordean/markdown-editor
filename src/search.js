// What find and replace look for: text as it's typed, or "extended" as in Notepad++: \n for a line break,
// \t for a tab, \x41 and \u00e9 for any other character. The window itself is searchwindow.js.
//
// The editor holds every line break as "\n" and a file gets its own back when it's saved, so \r\n, \n
// and (in a regular expression) \R all mean "a line break", whatever the file uses.
import { Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { search, searchPanelOpen } from '@codemirror/search';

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

// The window with the search boxes (searchwindow.js), told what happens in the editors.
let hooks = { open() {}, step: () => false, closed() {}, changed() {}, escape: () => false };
export const initSearchHooks = (h) => { hooks = h; };

// CodeMirror highlights matches only while its search panel is open, so it gets an empty one.
const noPanel = () => ({ dom: Object.assign(document.createElement('span'), { className: 'cm-search-none' }) });

/** Editor extension: CodeMirror's search, with ForgePad's own window. `literal`, as the queries come decoded. */
export const searching = [
  search({ literal: true, createPanel: noPanel }),
  Prec.high(keymap.of([
    { key: 'Mod-f', run: () => { hooks.open('find'); return true; } },
    { key: 'F3', run: (v) => hooks.step(v, 1), shift: (v) => hooks.step(v, -1), preventDefault: true },
    { key: 'Shift-Mod-g', run: (v) => hooks.step(v, -1), preventDefault: true }
  ])),
  Prec.lowest(keymap.of([{ key: 'Escape', run: () => hooks.escape() }])),
  EditorView.updateListener.of((u) => { if (searchPanelOpen(u.startState) && !searchPanelOpen(u.state)) hooks.closed(u.view); else if (u.docChanged || u.selectionSet) hooks.changed(u.view, u.docChanged); }),
  // Not display: none, as CodeMirror keeps found text clear of the panels by where they are.
  EditorView.theme({ '.cm-panels:has(> .cm-search-none:only-child)': { height: '0', border: '0', overflow: 'hidden' } })
];
