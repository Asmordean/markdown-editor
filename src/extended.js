// Markdown beyond the standard that other tools read too: ==highlight==, ~one tilde~ for
// strikethrough, H~2~O and x^2^, and GitHub's coloured boxes ("> [!NOTE]"). For the editor's Markdown parser, and
// for markdown-it (print, PDF, HTML, Word, tables and canvas cards), by the same rules.
import { Tag, tags } from '@lezer/highlight';
import { INLINE_MATH } from './mathdiag.js';

// "x==1 && y==2" and "~/bin:~/lib" are left alone: the symbols have to stand at the edge of
// a word, and a ~ in front of a / is a folder. Letters outside English count as edges, since
// Chinese and Japanese don't put spaces between words.
const word = (c) => /\w/.test(c), space = (c) => !c || /\s/.test(c);
function sides(ch, before, after) {
  if (ch === '~' && after === '/') return { open: false, close: false };
  return { open: !space(after) && !word(before), close: !space(before) && !word(after) };
}
const SIZE = { '~': 1, '=': 2 };

/** The symbols at `pos`, read with at(position): { size, open, close }, or null. */
function symbols(at, pos) {
  const ch = at(pos), size = SIZE[ch];
  if (!size || at(pos - 1) === ch) return null;
  for (let i = 1; i < size; i++) if (at(pos + i) !== ch) return null;
  if (at(pos + size) === ch) return null;
  const s = sides(ch, at(pos - 1), at(pos + size));
  return s.open || s.close ? { size, ...s } : null;
}

// Sub- and superscript have no space inside, as in Pandoc. A ~ is subscript only right after a letter, a
// number or a bracket: elsewhere "~word~" is strikethrough, as on GitHub. Chinese and Japanese text
// stays with strikethrough. "](" and "][" are where a link's text ends, which the symbols can't reach across.
const SCRIPT = { '~': /~(?![/~])((?:(?!\][([])[^\s~`])+)~(?!~)/y, '^': /\^(?![[^])((?:(?!\][([])[^\s^`])+)\^(?!\^)/y };
const BASE = { '~': /[\w\p{Script=Greek})\]]/u, '^': /[^[#^\\]/ };

/** The sub- or superscript starting at `pos` of a piece of text: { name, end }, or null. */
function script(text, pos) {
  const ch = text[pos], re = SCRIPT[ch], before = text[pos - 1];
  if (!re || (before ? !BASE[ch].test(before) : ch === '~')) return null;
  re.lastIndex = pos;
  const m = re.exec(text);
  if (!m) return null;
  for (const x of text.includes('$') ? text.matchAll(INLINE_MATH) : []) if (pos > x.index && pos < x.index + x[0].length) return null; // $a^2+b^2$
  return { name: ch === '~' ? 'sub' : 'sup', end: pos + m[0].length };
}

// ---------------------------------------------------------------- the editor's parser

export const highlighted = Tag.define(tags.content);
const DELIM = { '~': { resolve: 'Strikethrough', mark: 'StrikethroughMark' }, '=': { resolve: 'Highlight', mark: 'HighlightMark' } };

const NODES = { sub: ['Subscript', 'SubscriptMark'], sup: ['Superscript', 'SuperscriptMark'] };

/** Markdown parser extension: Highlight with its HighlightMarks, Strikethrough with one tilde, Subscript and Superscript. */
export const extended = {
  defineNodes: [{ name: 'Highlight', style: { 'Highlight/...': highlighted } }, { name: 'HighlightMark', style: tags.processingInstruction }],
  // The parser comes with these two, by other rules.
  remove: ['Subscript', 'Superscript'],
  parseInline: [{
    name: 'Script',
    before: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== 94 && next !== 126) return -1;
      const s = script(cx.slice(cx.offset, cx.end), pos - cx.offset);
      if (!s) return -1;
      const [node, mark] = NODES[s.name], end = cx.offset + s.end;
      return cx.addElement(cx.elt(node, pos, end, [cx.elt(mark, pos, pos + 1), ...cx.parser.parseInline(cx.slice(pos + 1, end - 1), pos + 1), cx.elt(mark, end - 1, end)]));
    }
  }, {
    name: 'Highlight',
    after: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== 61 && next !== 126) return -1;
      const s = symbols((p) => (p < cx.offset || p >= cx.end ? '' : cx.slice(p, p + 1)), pos);
      return s ? cx.addDelimiter(DELIM[String.fromCharCode(next)], pos, pos + s.size, s.open, s.close) : -1;
    }
  }]
};

// ---------------------------------------------------------------- GitHub's boxes

export const ALERTS = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };
/** Middling colours, to read on light and dark. */
export const ALERT_COLOURS = { note: '#3f7fdd', tip: '#2f9350', important: '#8f5fe0', warning: '#b07a10', caution: '#d9483f' };
const ALERT = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;
/** Which box a quote is, from its text without the ">": 'note'..., or ''. */
export const alertKind = (text) => ALERT.exec(text)?.[1].toLowerCase() || '';

// ---------------------------------------------------------------- markdown-it

/** The same for markdown-it: <mark>, <s>, <sub>, <sup>, and quotes with the classes "alert alert-note". */
export function extendedMarkdown(md) {
  // Its own markers, so "~a~~" doesn't pair one tilde with two.
  const OPEN = { '~': 0xe07e, '=': 0xe03d }, TAG = { 0xe07e: 's', 0xe03d: 'mark' };
  md.inline.ruler.after('strikethrough', 'extended', (state, silent) => {
    if (silent) return false;
    const s = symbols((p) => state.src[p] || '', state.pos);
    if (!s) return false;
    const ch = state.src[state.pos];
    state.push('text', '', 0).content = ch.repeat(s.size);
    state.delimiters.push({ marker: OPEN[ch], length: 0, token: state.tokens.length - 1, end: -1, open: s.open, close: s.close });
    state.pos += s.size;
    return true;
  });
  md.inline.ruler.before('strikethrough', 'script', (state, silent) => {
    const from = state.pos, max = state.posMax, s = script(state.src.slice(0, max), from);
    if (!s) return false;
    if (!silent) {
      state.push(s.name + '_open', s.name, 1).markup = state.src[from];
      state.pos = from + 1;
      state.posMax = s.end - 1;
      state.md.inline.tokenize(state);
      state.posMax = max;
      state.push(s.name + '_close', s.name, -1).markup = state.src[from];
    }
    state.pos = s.end;
    return true;
  });
  const pair = (state, delimiters) => {
    for (const d of delimiters) {
      const tag = TAG[d.marker];
      if (!tag || d.end < 0) continue;
      for (const [at, nesting] of [[d.token, 1], [delimiters[d.end].token, -1]]) {
        const t = state.tokens[at];
        Object.assign(t, { type: tag + (nesting > 0 ? '_open' : '_close'), tag, nesting, markup: t.content, content: '' });
      }
    }
  };
  md.inline.ruler2.after('strikethrough', 'extended', (state) => {
    pair(state, state.delimiters);
    for (const m of state.tokens_meta) if (m?.delimiters) pair(state, m.delimiters);
  });
  md.core.ruler.before('inline', 'alerts', (state) => {
    const { tokens } = state;
    for (let i = 0; i < tokens.length - 2; i++) {
      const q = tokens[i], p = tokens[i + 1], text = tokens[i + 2];
      if (q.type !== 'blockquote_open' || q.level || p.type !== 'paragraph_open') continue;
      const kind = alertKind(text.content);
      if (!kind) continue;
      q.meta = { alert: kind };
      q.attrJoin('class', `alert alert-${kind}`);
      text.content = text.content.replace(ALERT, '');
      const open = new state.Token('paragraph_open', 'p', 1), title = new state.Token('inline', '', 0), close = new state.Token('paragraph_close', 'p', -1);
      for (const t of [open, close]) { t.block = true; t.level = 1; }
      open.attrSet('class', 'alert-title');
      open.meta = { alertTitle: kind };
      Object.assign(title, { content: ALERTS[kind], children: [], level: 2, block: true });
      tokens.splice(i + 1, text.content.trim() ? 0 : 3, open, title, close);
    }
  });
}
