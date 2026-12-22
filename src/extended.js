// Markdown beyond the standard that other tools read too: ==highlight==, ~one tilde~ for
// strikethrough, and GitHub's coloured boxes ("> [!NOTE]"). For the editor's Markdown parser, and
// for markdown-it (print, PDF, HTML, Word, tables and canvas cards), by the same rules.
import { Tag, tags } from '@lezer/highlight';

// "x==1 && y==2", "H~2~O" and "~/bin:~/lib" are left alone: the symbols have to stand at the edge of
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

// ---------------------------------------------------------------- the editor's parser

export const highlighted = Tag.define(tags.content);
const DELIM = { '~': { resolve: 'Strikethrough', mark: 'StrikethroughMark' }, '=': { resolve: 'Highlight', mark: 'HighlightMark' } };

/** Markdown parser extension: Highlight with its HighlightMarks, and Strikethrough with one tilde. */
export const extended = {
  defineNodes: [{ name: 'Highlight', style: { 'Highlight/...': highlighted } }, { name: 'HighlightMark', style: tags.processingInstruction }],
  parseInline: [{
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

/** The same for markdown-it: <mark>, <s>, and quotes with the classes "alert alert-note". */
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
