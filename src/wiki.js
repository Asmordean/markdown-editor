// [[Wiki links]] and #tags inside the editor: autocomplete, and opening them.
// Ctrl+click opens a link or tag anywhere; in Rendered mode a plain click does too.
// The app listens for the "fp-wiki" and "fp-tag" window events.
import { EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { autocompletion } from '@codemirror/autocomplete';
import { notes, WIKI_RE, TAG_RE, splitWiki } from './notes.js';

const isMd = (state) => syntaxTree(state).type.name === 'Document';
const inCode = (state, pos) => {
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|InlineCode|CodeText|URL|HTMLBlock|Comment)/.test(n.name)) return true;
  }
  return false;
};

function wikiSource(ctx) {
  if (!isMd(ctx.state)) return null;
  const m = ctx.matchBefore(/\[\[[^[\]|\n]*$/);
  if (!m) return null;
  const from = m.from + 2;
  const after = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2);
  return {
    from,
    options: notes.all().map((n) => ({
      label: n.name,
      detail: notes.rel(n.path).includes('/') ? notes.rel(P_dir(n.path)) : '',
      type: 'text',
      apply: (view, c, f, t) => {
        const close = after === ']]' ? '' : ']]';
        view.dispatch({ changes: { from: f, to: t, insert: c.label + close }, selection: { anchor: f + c.label.length + (close ? 2 : 2) } });
      }
    })),
    validFor: /^[^[\]|\n]*$/
  };
}
const P_dir = (p) => p.replace(/[\\/][^\\/]*$/, '');

function tagSource(ctx) {
  if (!isMd(ctx.state)) return null;
  const m = ctx.matchBefore(/(?:^|[\s(,;])#[\p{L}\p{N}_/-]*$/u);
  if (!m || (!ctx.explicit && ctx.state.sliceDoc(m.to - 1, m.to) === '#' && /^\s*#$/.test(ctx.state.doc.lineAt(m.to).text.slice(0, m.to - ctx.state.doc.lineAt(m.to).from)))) return null;
  const hash = ctx.state.sliceDoc(m.from, m.to).indexOf('#');
  const from = m.from + hash + 1;
  if (inCode(ctx.state, from)) return null;
  const tags = [...notes.tags().entries()];
  if (!tags.length) return null;
  return {
    from,
    options: tags.map(([t, list]) => ({ label: t, detail: list.length + (list.length === 1 ? ' note' : ' notes'), type: 'keyword' })),
    validFor: /^[\p{L}\p{N}_/-]*$/u
  };
}

/** The link or tag at a document position, if any. */
export function refAt(state, pos) {
  const line = state.doc.lineAt(pos);
  const off = pos - line.from;
  for (const m of line.text.matchAll(WIKI_RE)) {
    if (off >= m.index && off <= m.index + m[0].length && !inCode(state, line.from + m.index + 2)) return { kind: 'wiki', ...splitWiki(m[1]) };
  }
  for (const m of line.text.matchAll(TAG_RE)) {
    const s = m.index + m[1].length;
    if (off >= s && off <= s + 1 + m[2].length && !inCode(state, line.from + s + 1)) return { kind: 'tag', tag: m[2].toLowerCase() };
  }
  return null;
}

function fire(ref) {
  if (ref.kind === 'wiki') window.dispatchEvent(new CustomEvent('fp-wiki', { detail: ref }));
  else window.dispatchEvent(new CustomEvent('fp-tag', { detail: ref }));
}

const clicks = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0 || e.shiftKey || e.altKey) return false;
    const ctrl = e.ctrlKey || e.metaKey;
    // Rendered mode: a plain click on a finished link or tag (not on the line being edited).
    const el = e.target.closest?.('.cm-lp-wiki, .cm-lp-tag');
    const plain = el && !el.closest('.cm-activeLine') && view.dom.classList.contains('cm-rendered');
    if (!ctrl && !plain) return false;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos == null) return false;
    const ref = refAt(view.state, pos);
    if (!ref || !isMd(view.state)) return false;
    e.preventDefault();
    fire(ref);
    return true;
  }
});

const theme = EditorView.baseTheme({
  '.cm-tooltip-autocomplete': { fontFamily: 'var(--ui)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: 'var(--sel) !important', color: 'var(--tx) !important' },
  '.cm-completionDetail': { color: 'var(--mu)', marginLeft: '1em', fontStyle: 'normal' }
});

export function wikiExtension() {
  return [autocompletion({ override: [wikiSource, tagSource], icons: false, activateOnTyping: true }), clicks, theme];
}
