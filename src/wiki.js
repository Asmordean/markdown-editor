// [[Wiki links]] and #tags inside the editor: autocomplete, and opening them.
// Ctrl+click opens a link or tag anywhere; in Rendered mode a plain click does too.
// The app listens for the "fp-wiki" and "fp-tag" window events.
import { EditorView, ViewPlugin, Decoration, hoverTooltip, closeHoverTooltips } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { autocompletion } from '@codemirror/autocomplete';
import { notes, WIKI_RE, TAG_RE, splitWiki, tagHits, noteName } from './notes.js';
import { docPath, stayRendered } from './livepreview.js';
import { linkAt, describeTarget } from './links.js';
import { canFormat, editLink, formattingOpen, linkPartsAt, removeLink } from './formatbar.js';
import { keymap } from '@codemirror/view';
import { Prec } from '@codemirror/state';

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
    // Rendered mode: a plain click on a finished link or tag (not on the line being edited, unless
    // the link stays drawn there).
    const el = e.target.closest?.('.cm-lp-wiki, .cm-lp-tag');
    const plain = el && (!el.closest('.cm-activeLine') || (el.matches('.cm-lp-wiki') && stayRendered(view.state))) && view.dom.classList.contains('cm-rendered');
    if (!ctrl && !plain) return false;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos == null) return false;
    if (!isMd(view.state)) return false;
    const ref = refAt(view.state, pos);
    if (ref) { e.preventDefault(); fire(ref); return true; }
    // Ctrl+click on a Markdown link follows it (#20); a plain click still edits it.
    const link = ctrl && linkAt(view.state, pos);
    if (link) { e.preventDefault(); window.dispatchEvent(new CustomEvent('fp-link', { detail: { ...link, view } })); return true; }
    return false;
  }
});

// Ctrl+Enter with the caret in a link follows it.
const linkKeys = Prec.high(keymap.of([{
  key: 'Mod-Enter',
  run(view) {
    if (!isMd(view.state)) return false;
    const r = view.state.selection.main;
    const link = linkAt(view.state, r.head);
    if (!link) return false;
    window.dispatchEvent(new CustomEvent('fp-link', { detail: { ...link, view } }));
    return true;
  }
}]));

// Rendered mode: hovering a link shows a Navigate button with where it goes.
// A drawn table is one widget, so a link in it is found by its element, not its position.
let tableLink = null;
const linkHover = hoverTooltip((view, pos) => {
  if (!view.dom.classList.contains('cm-rendered') || !isMd(view.state) || formattingOpen(view.state)) return null;
  const el = tableLink = view.contentDOM.querySelector('.cm-lp-block a[href]:hover');
  const link = el ? { url: el.getAttribute('href'), from: pos, to: view.lineBlockAt(pos).to } : linkAt(view.state, pos);
  if (!link) return null;
  return {
    pos: link.from, end: link.to, above: false,
    create() {
      const dom = document.createElement('div');
      dom.className = 'cm-linkhover';
      const b = document.createElement('button');
      b.className = 'lh-go';
      b.textContent = 'Navigate';
      b.title = 'Follow the link (Ctrl+click, or Ctrl+Enter with the caret in it)';
      b.addEventListener('mousedown', (e) => {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('fp-link', { detail: { ...link, view } }));
      });
      const t = document.createElement('span');
      t.className = 'lh-target';
      t.textContent = link.note ?? describeTarget(link.url, view.state.facet(docPath));
      dom.append(b, t);
      // Looked up when pressed: the note may have changed since.
      const parts = () => linkPartsAt(view.state, link.from);
      if (!el && parts() && canFormat(view.state)) for (const [label, title, run] of [
        ['Edit', 'Change where the link goes (Ctrl+K with the caret in it)', (p) => editLink(view, p)], ['Remove', 'Take the link off and keep its text', (p) => removeLink(view, p)]
      ]) {
        const x = document.createElement('button');
        x.className = 'lh-go';
        x.textContent = label;
        x.title = title;
        x.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const p = parts();
          view.dispatch({ effects: closeHoverTooltips });
          if (p) run(p);
        });
        dom.append(x);
      }
      return el ? { dom, getCoords: () => el.getBoundingClientRect() } : { dom };
    }
  };
}, { hoverTime: 300 });
// The tooltip's range is the whole table, so leaving the link has to close it.
const tableLinkLeave = EditorView.domEventHandlers({
  mouseover(e, view) {
    if (!tableLink || tableLink.contains(e.target)) return false;
    tableLink = null;
    view.dispatch({ effects: closeHoverTooltips });
    return false;
  }
});

// Source mode: tags are underlined like links (Rendered mode draws them as chips).
const tagMark = Decoration.mark({ class: 'cm-tagref' });
function tagDecos(view) {
  const out = [];
  if (!isMd(view.state)) return Decoration.none;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos);
      for (const m of line.text.matchAll(TAG_RE)) {
        const a = line.from + m.index + m[1].length;
        if (!inCode(view.state, a + 1)) out.push(tagMark.range(a, a + 1 + m[2].length));
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(out, true);
}
const tagUnderline = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = tagDecos(view); }
  update(u) { if (u.docChanged || u.viewportChanged || u.transactions.some((t) => t.reconfigured)) this.decorations = tagDecos(u.view); }
}, { decorations: (v) => v.decorations });

// Source mode: a wrapped list line hangs under its text, not its "- " (#19).
// Monospace, so the marker's width in ch is exact.
const LIST_RE = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)/;
function hangDecos(view) {
  if (!isMd(view.state) || view.dom.classList.contains('cm-rendered')) return Decoration.none;
  const out = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to;) {
      const line = view.state.doc.lineAt(pos);
      const m = LIST_RE.exec(line.text);
      if (m && !inCode(view.state, line.from + m[1].length - 1)) {
        const ch = m[1].replace(/\t/g, '    ').length;
        out.push(Decoration.line({ class: 'cm-src-li', attributes: { style: `--src-hang:${ch}ch` } }).range(line.from));
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(out);
}
const sourceHang = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = hangDecos(view); }
  update(u) { if (u.docChanged || u.viewportChanged || u.transactions.some((t) => t.reconfigured)) this.decorations = hangDecos(u.view); }
}, { decorations: (v) => v.decorations });

/** Where a tag is used: this document (live text) first, then the other notes. */
function tagPlaces(view, tag) {
  const path = view.state.facet(docPath);
  const here = tagHits(view.state.doc.toString()).filter((h) => h.tag === tag)
    .map((h) => ({ ...h, path, name: path ? noteName(path) : 'this card', here: true }));
  const others = notes.tagPlaces(tag).filter((h) => !path || h.path !== path);
  return [...here, ...others];
}

const MAX_PLACES = 200;
// Hovering a tag (either mode) lists every place it's used; a click goes there.
const tagHover = hoverTooltip((view, pos) => {
  if (!isMd(view.state)) return null;
  const ref = refAt(view.state, pos);
  if (!ref || ref.kind !== 'tag') return null;
  const line = view.state.doc.lineAt(pos);
  let start = pos, end = pos;
  for (const m of line.text.matchAll(TAG_RE)) {
    const a = line.from + m.index + m[1].length, b = a + 1 + m[2].length;
    if (pos >= a && pos <= b) { start = a; end = b; break; }
  }
  return {
    pos: start, end, above: false,
    create() {
      const places = tagPlaces(view, ref.tag);
      const dom = document.createElement('div');
      dom.className = 'cm-taghover';
      const head = document.createElement('div');
      head.className = 'th-head';
      head.textContent = '#' + ref.tag + ' · ' + places.length + (places.length === 1 ? ' place' : ' places');
      dom.append(head);
      const ol = document.createElement('ol');
      const nth = new Map();
      places.slice(0, MAX_PLACES).forEach((h) => {
        const k = h.path || '';
        const n = nth.get(k) || 0; nth.set(k, n + 1);
        const li = document.createElement('li');
        const snip = document.createElement('span');
        snip.className = 'th-snip';
        const b = document.createElement('b'); b.textContent = h.label;
        snip.append('“' + h.before, b, h.after + '”');
        const file = document.createElement('span');
        file.className = 'th-file';
        file.textContent = h.here ? (h.path ? h.name + ' (this file)' : h.name) : h.name;
        if (h.path) file.title = h.path;
        li.append(snip, file);
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          if (h.here) { view.dispatch({ selection: { anchor: h.pos + h.label.length }, scrollIntoView: true }); view.focus(); }
          else window.dispatchEvent(new CustomEvent('fp-open-at', { detail: { path: h.path, tag: h.tag, nth: n, pos: h.pos } }));
        });
        ol.append(li);
      });
      dom.append(ol);
      return { dom };
    }
  };
}, { hoverTime: 350 });

const theme = EditorView.baseTheme({
  '.cm-tooltip.cm-tooltip-hover:has(.cm-linkhover)': { border: '1px solid var(--border)', borderRadius: '6px', background: 'var(--panel, var(--bg))', padding: '0' },
  '.cm-linkhover': { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 8px 4px 4px', fontFamily: 'var(--ui)', fontSize: '12px', maxWidth: '520px' },
  '.cm-linkhover .lh-go': { flex: 'none', whiteSpace: 'nowrap', font: 'inherit', fontWeight: '600', border: '1px solid var(--border)', borderRadius: '4px', background: 'var(--sel)', color: 'var(--tx)', padding: '2px 8px', cursor: 'pointer' },
  '.cm-linkhover .lh-go:hover': { borderColor: 'var(--ac)' },
  '.cm-linkhover .lh-target': { flex: '1 1 auto', minWidth: '0', color: 'var(--mu)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontFamily: 'var(--mono)' },
  '&:not(.cm-rendered) .cm-line.cm-src-li': { paddingLeft: 'calc(6px + var(--src-hang))', textIndent: 'calc(-1 * var(--src-hang))' },
  '&:not(.cm-rendered) .cm-src-li *': { textIndent: '0' },
  '&:not(.cm-rendered) .cm-tagref': { color: 'var(--ac)', textDecoration: 'underline', textUnderlineOffset: '2px' },
  '.cm-tooltip.cm-tooltip-hover:has(.cm-taghover)': { padding: 0, border: '1px solid var(--border)', borderRadius: '6px', overflow: 'hidden', background: 'var(--panel, var(--bg))' },
  '.cm-taghover': { fontFamily: 'var(--ui)', fontSize: '13px', minWidth: '260px', maxWidth: '520px' },
  '.cm-taghover .th-head': { padding: '5px 10px', color: 'var(--mu)', borderBottom: '1px solid var(--border)', fontSize: '12px' },
  '.cm-taghover ol': { margin: 0, padding: '2px 0', maxHeight: 'calc(8 * 28px)', overflowY: 'auto', listStyle: 'decimal inside' },
  '.cm-taghover li': { display: 'list-item', padding: '0 10px', lineHeight: '28px', height: '28px', whiteSpace: 'nowrap', cursor: 'pointer', color: 'var(--tx)' },
  '.cm-taghover li:hover': { background: 'var(--sel)' },
  '.cm-taghover .th-snip': { marginLeft: '2px' },
  '.cm-taghover .th-file': { float: 'right', marginLeft: '18px', color: 'var(--mu)', fontSize: '12px' },

  '.cm-tooltip-autocomplete': { fontFamily: 'var(--ui)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { background: 'var(--sel) !important', color: 'var(--tx) !important' },
  '.cm-completionDetail': { color: 'var(--mu)', marginLeft: '1em', fontStyle: 'normal' }
});

export function wikiExtension() {
  return [autocompletion({ override: [wikiSource, tagSource], icons: false, activateOnTyping: true }), clicks, linkKeys, linkHover, tableLinkLeave, tagUnderline, tagHover, sourceHang, theme];
}
