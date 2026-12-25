// Spell check for Markdown and plain text, without its code, addresses and formulas.
// English is checked here, with dictionaries that come with ForgePad, so it works on a computer that has
// none. For other languages the webview's own checker is used, with the system's dictionaries.
// Either way, words from your own dictionary (Settings › Preferences › Writing) are never marked.
import { EditorView, ViewPlugin, Decoration } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, Facet, StateEffect } from '@codemirror/state';
import { INLINE_MATH } from './mathdiag.js';

const noSpell = Decoration.mark({ attributes: { spellcheck: 'false' } });
const noSpellLine = Decoration.line({ attributes: { spellcheck: 'false' } });
const wrong = Decoration.mark({ class: 'cm-misspelled' });
const SKIP = /^(InlineCode|URL|Autolink|HTMLTag|HTMLBlock|CodeText|LinkLabel|Comment|CommentBlock)$/;
const BLOCKS = /^(FencedCode|CodeBlock|FrontMatter)$/;

const DICTIONARIES = {
  en_CA: () => Promise.all([import('../node_modules/dictionary-en-ca/index.aff?raw'), import('../node_modules/dictionary-en-ca/index.dic?raw')]),
  en_GB: () => Promise.all([import('../node_modules/dictionary-en-gb/index.aff?raw'), import('../node_modules/dictionary-en-gb/index.dic?raw')]),
  en_US: () => Promise.all([import('../node_modules/dictionary-en/index.aff?raw'), import('../node_modules/dictionary-en/index.dic?raw')])
};
/** The dictionary for English as it's set up on this computer, or '' for other languages. */
function systemEnglish() {
  const [lang, place = 'US'] = (navigator.languages?.[0] || navigator.language || '').split(/[-_]/);
  if (lang !== 'en') return '';
  return { CA: 'en_CA', US: 'en_US' }[place.toUpperCase()] || 'en_GB';
}
/** Which of our dictionaries a setting means; '' for the webview's own checker. */
export const dictionaryFor = (setting, isWindows) => (DICTIONARIES[setting] ? setting : setting || isWindows ? '' : systemEnglish());

let turnedOn = true, ours = '', speller = null, mine = new Set(), known = new Map();
const refresh = StateEffect.define();
const checked = Facet.define({ combine: (v) => v.some(Boolean) });
const plain = (w) => w.replace(/’/g, '\'').normalize('NFC');

export const spellOn = () => turnedOn;
/** Puts the settings to use: `lang` from dictionaryFor(), `words` the user's own. The editors in `views()` are drawn again. */
export async function setSpelling(on, lang, words, views) {
  turnedOn = on;
  if (!on) lang = '';
  mine = new Set(words.map(plain));
  known = new Map();
  const redraw = () => { for (const v of views()) if (v) v.dispatch({ effects: refresh.of(null) }); };
  if (lang === ours) { redraw(); return; }
  ours = lang;
  speller = null;
  redraw();
  if (!lang) return;
  try {
    const [{ default: nspell }, [aff, dic]] = await Promise.all([import('nspell'), DICTIONARIES[lang]()]);
    if (ours !== lang) return; // changed again meanwhile
    speller = nspell(aff.default, dic.default);
    known = new Map();
    redraw();
  } catch (e) { console.warn('dictionary', lang, e); }
}

const isMine = (w) => mine.has(w) || mine.has(w[0].toLowerCase() + w.slice(1)) || (/'s$/.test(w) && isMine(w.slice(0, -2)));
function isRight(word) {
  const w = plain(word);
  let ok = known.get(w);
  if (ok === undefined) {
    // Capitals only are initials; letters from other alphabets aren't English to begin with.
    ok = w.length < 2 || w === w.toUpperCase() || !/^[\p{Script=Latin}']+$/u.test(w) || isMine(w) || speller.correct(w) || (/'s$/.test(w) && speller.correct(w.slice(0, -2)));
    if (known.size > 20000) known.clear();
    known.set(w, ok);
  }
  return ok;
}

const WORD = /\p{L}[\p{L}\p{M}'’]*/gu;
/** Words of a line worth checking: not parts of file names, addresses, tags, code_names or things with numbers in them. */
function* wordsOf(text) {
  for (const piece of text.matchAll(/\S+/g)) {
    const t = piece[0];
    if (/[@\\_\d]|:\/\/|[\p{L}]\.[\p{L}]|^#[\p{L}]|^[~.]?\//u.test(t)) continue;
    for (const m of t.matchAll(WORD)) {
      const w = m[0].replace(/['’]+$/, '');
      yield { from: piece.index + m.index, to: piece.index + m.index + w.length, word: w };
    }
  }
}

const marks = ViewPlugin.fromClass(class {
  constructor(view) { this.typing = false; this.decorations = this.build(view); }
  update(u) {
    const again = u.transactions.some((t) => t.effects.some((e) => e.is(refresh)));
    if (u.docChanged) this.typing = u.transactions.some((t) => t.isUserEvent('input.type') || t.isUserEvent('delete.backward'));
    else if (u.selectionSet || u.focusChanged) this.typing = false;
    if (u.docChanged || u.selectionSet || u.focusChanged || u.viewportChanged || again || syntaxTree(u.state) !== syntaxTree(u.startState)) this.decorations = this.build(u.view);
  }
  build(view) {
    const { state } = view, { doc } = state, tree = syntaxTree(state), out = [], skip = [], lines = new Set();
    for (const { from, to } of view.visibleRanges) {
      tree.iterate({ from, to, enter(n) {
        if (BLOCKS.test(n.name)) { for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) lines.add(doc.line(l).from); return false; }
        if (SKIP.test(n.name)) { if (n.to > n.from) skip.push([n.from, n.to]); return false; }
      } });
    }
    if (!ours) {
      for (const l of lines) out.push(noSpellLine.range(l));
      for (const [a, b] of skip) out.push(noSpell.range(a, b));
    }
    if (ours ? speller : mine.size) {
      const caret = this.typing && state.selection.main.empty ? state.selection.main.head : -1; // a word isn't wrong before it's finished
      let last = -1;
      for (const { from, to } of view.visibleRanges) {
        for (let ln = doc.lineAt(from); ; ln = doc.line(ln.number + 1)) {
          if (ln.from > last && !lines.has(ln.from) && ln.length < 20000) {
            last = ln.from;
            const math = ln.text.includes('$') ? [...ln.text.matchAll(INLINE_MATH)].map((m) => [ln.from + m.index, ln.from + m.index + m[0].length]) : [];
            for (const w of wordsOf(ln.text)) {
              const a = ln.from + w.from, b = ln.from + w.to, touches = ([x, y]) => a < y && b > x;
              if (ours ? isRight(w.word) || b === caret : !isMine(plain(w.word))) continue;
              if (!skip.some(touches) && !math.some(touches)) out.push((ours ? wrong : noSpell).range(a, b));
            }
          }
          if (ln.to >= to || ln.number === doc.lines) break;
        }
      }
    }
    return Decoration.set(out, true);
  }
}, { decorations: (v) => v.decorations });

/** The word at a position, if it's marked as misspelled: { from, to, word }. */
export function misspelledAt(view, pos) {
  let hit = null;
  view.plugin(marks)?.decorations.between(pos, pos, (from, to, d) => { if (d === wrong) hit = { from, to, word: view.state.sliceDoc(from, to) }; });
  return hit;
}
// A right-click on a marked word: main.js shows the menu. Elsewhere the webview's own menu stays.
// The click takes the caret to the word, so where it was goes along (`was`), to be put back afterwards.
let before = null;
const menu = EditorView.domEventHandlers({
  mousedown(e, view) { before = e.button === 2 ? { view, state: view.state } : null; },
  contextmenu(e, view) {
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }), hit = pos === null ? null : misspelledAt(view, pos);
    if (!hit) return false;
    e.preventDefault();
    const was = before?.view === view && before.state.doc.eq(view.state.doc) ? before.state.selection : view.state.selection;
    before = null;
    window.dispatchEvent(new CustomEvent('fp-spell', { detail: { view, ...hit, was, x: e.clientX, y: e.clientY } }));
    return true;
  }
});
/** The word at the caret or the selected one, for adding it to the dictionary. */
export function wordAt(state) {
  const m = state.selection.main, r = m.empty ? state.wordAt(m.head) : m, w = r ? state.sliceDoc(r.from, r.to).trim().replace(/^['’]+|['’]+$/g, '') : '';
  return /^[\p{L}\p{M}'’-]+$/u.test(w) ? w : '';
}

/** What a misspelled word may have been meant to be, likeliest first. */
export function suggestions(word) {
  if (!speller) return [];
  const w = plain(word), swapped = [];
  // Two letters the wrong way round is the commonest slip, and the one nspell is worst at.
  for (let i = 0; i < w.length - 1; i++) { const s = w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2); if (s !== w && speller.correct(s)) swapped.push(s); }
  return [...new Set([...swapped, ...speller.suggest(w)])].slice(0, 6);
}

/** Puts `insert` in place of a word, with the caret (`was`, a selection) staying where it is in the text. */
export function replaceWord(view, { from, to, word, was }, insert) {
  if (view.state.sliceDoc(from, to) !== word) return;
  const end = from + insert.length;
  const moved = (p) => (p <= from ? p : p >= to ? p + end - to : Math.min(p, end));
  view.dispatch({ selection: was }); // first, so that undo comes back to it too
  view.dispatch({
    changes: { from, to, insert }, userEvent: 'input.replace',
    selection: EditorSelection.create(was.ranges.map((r) => EditorSelection.range(moved(r.anchor), moved(r.head))), was.mainIndex)
  });
}

/** Extension for a tab: on for Markdown (minus code) and plain text, off for code files. */
export function spellcheck(enabled, lang) {
  const on = !!enabled && (lang === 'md' || lang === 'txt');
  if (!on) return EditorView.contentAttributes.of({ spellcheck: 'false' });
  return [checked.of(true), EditorView.contentAttributes.of(() => ({ spellcheck: String(!ours), autocorrect: 'off', autocapitalize: 'off' })), marks, menu];
}
/** The same for a small editor inside another one, such as a table's cell. */
export const spellcheckLike = (state) => spellcheck(state.facet(checked), 'md');
