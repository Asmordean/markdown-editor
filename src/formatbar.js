// The small toolbar over selected text in Rendered mode, and the box for a link's address (#25).
// Both work in the main editor and in the editor of a table cell. What the buttons do to the
// Markdown is in format.js.
import { Prec, StateEffect, StateField } from '@codemirror/state';
import { EditorView, keymap, showTooltip } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { preview, stayRendered } from './livepreview.js';
import { cellMode, fromCell } from './tableedit.js';
import { clearFormat, formatsIn, linkSelection, toggleFormat, writeUrl } from './format.js';

const hide = StateEffect.define();
const openBox = StateEffect.define(); // { from, to, url, urlFrom, urlTo }, or { url: '' } for the selected text
const closeBox = StateEffect.define();

/** { on: the toolbar may show for this selection, link: what the link box is open for } */
const bar = StateField.define({
  create: () => ({ on: false, link: null }),
  update(v, tr) {
    let { on, link } = v;
    if (tr.selection || tr.docChanged) {
      link = null;
      // Only for text the user selects: not for search hits, undo, or Tab into a cell.
      if (!tr.isUserEvent('input.format')) on = !tr.docChanged && !tr.annotation(fromCell) && tr.isUserEvent('select') && !tr.isUserEvent('select.search');
    }
    for (const e of tr.effects) {
      if (e.is(hide)) on = false;
      if (e.is(openBox)) link = e.value;
      if (e.is(closeBox)) link = null;
    }
    return on === v.on && link === v.link ? v : { on, link };
  }
});

const LONG = 20000; // characters: past this, looking up what is bold on every step would be slow
const known = new WeakMap();
/** formatsIn, looked up once per state. For very long selections just {}. */
function formats(state) {
  if (!known.has(state)) {
    const m = state.selection.main;
    known.set(state, m.to - m.from > LONG ? {} : formatsIn(state, state.facet(cellMode)));
  }
  return known.get(state);
}

/** Is this Rendered mode with everything kept drawn, in a note that can be edited? */
export const canFormat = (state) => state.field(bar, false) !== undefined && !state.readOnly && stayRendered(state);
const showing = (state) => {
  const sel = state.selection;
  return canFormat(state) && state.field(bar).on && !state.field(preview).held && sel.ranges.length === 1 && !sel.main.empty && !!formats(state);
};
/** Is the toolbar or the link box in view? */
export const formattingOpen = (state) => canFormat(state) && (!!state.field(bar).link || showing(state));

function tooltip(state) {
  const { link } = state.field(bar), m = state.selection.main, cell = state.facet(cellMode);
  if (!canFormat(state)) return null;
  if (link) return { pos: link.from ?? m.from, above: false, create: linkBox };
  if (!showing(state)) return null;
  // Near the end being dragged; under a cell, whose table has its own toolbar above it.
  const down = m.head > m.anchor && state.doc.lineAt(m.from).number !== state.doc.lineAt(m.to).number;
  return { pos: m.head, above: !cell && !down, create: toolbar };
}

/** Around the whole selection while it's in view, else at its moving end. */
function selectionBox(view) {
  const m = view.state.selection.main, a = view.coordsAtPos(m.from, 1), b = view.coordsAtPos(m.to, -1), s = view.scrollDOM.getBoundingClientRect();
  const inView = (r) => r && r.bottom > s.top && r.top < s.bottom;
  if (!a || !b || (!view.state.facet(cellMode) && !(inView(a) && inView(b)))) return view.coordsAtPos(m.head, m.head === m.from ? 1 : -1) || a || b;
  return { left: b.top > a.top + 4 ? Math.min(a.left, b.left) : a.left, right: b.right, top: a.top, bottom: b.bottom };
}

// ---------------------------------------------------------------- what the buttons do

const refused = () => window.dispatchEvent(new CustomEvent('fp-flash', { detail: 'That formatting doesn’t fit the symbols already there' }));

/** Formats the selected text ('strong', 'em', 'strike', 'sub', 'sup', 'code' or 'clear'). False where this doesn't apply: not Rendered mode, or nothing selected. */
export function formatSelection(view, kind) {
  const { state } = view, cell = state.facet(cellMode);
  if (!canFormat(state) || state.selection.ranges.every((r) => r.empty) || !formatsIn(state, cell)) return false;
  if (!(kind === 'clear' ? clearFormat(view, cell) : toggleFormat(view, kind, cell))) refused();
  view.focus();
  return true;
}

/** The [text](address) link at a position: { from, to, inFrom, inTo, url, urlFrom, urlTo }. */
export function linkPartsAt(state, pos, to = pos) {
  for (const side of [1, -1]) for (let n = syntaxTree(state).resolveInner(pos, side); n; n = n.parent) {
    if (n.name !== 'Link' || to > n.to) continue;
    const m = n.getChildren('LinkMark'), u = n.getChild('URL');
    if (m.length < 2 || !u) return null;
    return { from: n.from, to: n.to, inFrom: m[0].to, inTo: m[1].from, url: state.sliceDoc(u.from, u.to), urlFrom: u.from, urlTo: u.to };
  }
  return null;
}

/** Opens the box for the link the caret or selection is in, or for making the selected text a link. */
export function editLink(view, link = null) {
  const { state } = view, m = state.selection.main;
  if (!canFormat(state) || state.selection.ranges.length > 1) return false;
  const at = link || linkPartsAt(state, m.from, m.to);
  if (!at && (m.empty || !formatsIn(state, state.facet(cellMode)))) return false;
  view.dispatch({ effects: openBox.of(at || { url: '' }) });
  return true;
}

/** Takes the link off and leaves its text. */
export function removeLink(view, link) {
  view.dispatch({ changes: [{ from: link.from, to: link.inFrom }, { from: link.inTo, to: link.to }], userEvent: 'input.format' });
  view.focus();
}

const ADDRESS = /^(https?:\/\/|mailto:)\S+$/i;
/** Pasting a web address over selected text makes it a link. False for any other paste. */
export function pasteLink(view, text) {
  const { state } = view, m = state.selection.main, url = text.trim();
  if (!canFormat(state) || state.selection.ranges.length > 1 || m.empty || !ADDRESS.test(url)) return false;
  if (ADDRESS.test(state.sliceDoc(m.from, m.to).trim())) return false; // one address over another
  for (let n = syntaxTree(state).resolveInner(m.from, 1); n; n = n.parent) if (/^(URL|Autolink|Image|FencedCode|CodeBlock)$/.test(n.name)) return false;
  return linkSelection(view, url, state.facet(cellMode));
}

// ---------------------------------------------------------------- how they look

const svg = (d) => `<svg viewBox="0 0 24 24">${d}</svg>`;
const BUTTONS = [
  ['strong', 'Bold (Ctrl+B)', '<b>B</b>'], ['em', 'Italic (Ctrl+I)', '<i>I</i>'], ['strike', 'Strikethrough (Ctrl+Shift+X)', '<s>S</s>'],
  ['sub', 'Subscript', 'x<sub>2</sub>'], ['sup', 'Superscript', 'x<sup>2</sup>'],
  ['code', 'Code (Ctrl+`)', svg('<path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>')],
  ['link', 'Link (Ctrl+K)', svg('<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.6-5.6L12 7.2M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.6 5.6l1.4-1.4"/>')],
  ['clear', 'Clear formatting', svg('<path d="M6 5h12M12 5l-2.5 9M4 20L20 4M8 19h4"/>')]
];

function button(label, html, run) {
  const b = document.createElement('button');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = html;
  b.addEventListener('mousedown', (e) => e.preventDefault()); // the selection stays
  b.addEventListener('click', run);
  return b;
}

function toolbar(view) {
  const dom = document.createElement('div'), all = {};
  dom.className = 'cm-formatbar';
  dom.setAttribute('role', 'toolbar');
  dom.setAttribute('aria-label', 'Formatting');
  dom.addEventListener('mousedown', (e) => e.preventDefault());
  for (const [kind, label, html] of BUTTONS) {
    if (kind === 'link') dom.append(Object.assign(document.createElement('i'), { className: 'gap' }));
    dom.append(all[kind] = button(label, html, () => (kind === 'link' ? editLink(view) : formatSelection(view, kind))));
  }
  const refresh = (state) => {
    const now = formats(state) || {}, m = state.selection.main;
    for (const k of ['strong', 'em', 'strike', 'sub', 'sup', 'code']) all[k].setAttribute('aria-pressed', String(!!now[k]));
    all.link.setAttribute('aria-pressed', String(!!linkPartsAt(state, m.from, m.to)));
  };
  refresh(view.state);
  return { dom, update: (u) => refresh(u.state), getCoords: () => selectionBox(view), offset: { x: 0, y: 6 } };
}

function linkBox(view) {
  const { link } = view.state.field(bar), isNew = link.from == null, dom = document.createElement('form'), input = document.createElement('input');
  dom.className = 'cm-linkbox';
  input.type = 'text';
  input.spellcheck = false;
  input.placeholder = 'Web address, note.md or #heading';
  input.setAttribute('aria-label', 'Link address');
  input.value = link.url.replace(/^<(.*)>$/, '$1');
  const close = () => { view.dispatch({ effects: closeBox.of(null) }); view.focus(); };
  const save = () => {
    const url = input.value.trim();
    if (!url) { if (isNew) close(); else removeLink(view, link); return; }
    if (isNew) { if (!linkSelection(view, url, view.state.facet(cellMode))) { close(); refused(); } else view.focus(); return; }
    const insert = writeUrl(url);
    if (insert === link.url) { close(); return; }
    view.dispatch({ changes: { from: link.urlFrom, to: link.urlTo, insert }, userEvent: 'input.format' });
    view.focus();
  };
  const ok = button(isNew ? 'Make it a link (Enter)' : 'Save (Enter)', isNew ? 'Add link' : 'Save', save);
  ok.className = 'main';
  dom.append(input, ok);
  if (!isNew) {
    dom.append(button('Follow the link', 'Open', () => { const url = input.value.trim(); close(); if (url) window.dispatchEvent(new CustomEvent('fp-link', { detail: { url } })); }));
    dom.append(button('Take the link off and keep its text', 'Remove', () => removeLink(view, link)));
  }
  dom.addEventListener('submit', (e) => e.preventDefault());
  dom.addEventListener('keydown', (e) => {
    e.stopPropagation(); // the keys belong to this box, not to the note
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Enter' && e.target === input && !e.isComposing) { e.preventDefault(); save(); }
  });
  // A click somewhere else closes it. Going to another window and back doesn't.
  dom.addEventListener('focusout', (e) => {
    if (dom.contains(e.relatedTarget) || !document.hasFocus()) return;
    setTimeout(() => { if (dom.isConnected && !dom.contains(document.activeElement)) view.dispatch({ effects: closeBox.of(null) }); }, 0);
  });
  return { dom, mount() { input.focus(); input.select(); }, offset: { x: 0, y: 6 }, ...(isNew ? { getCoords: () => selectionBox(view) } : {}) };
}

const theme = EditorView.theme({
  '.cm-tooltip:has(> .cm-formatbar), .cm-tooltip.cm-formatbar, .cm-tooltip.cm-linkbox': {
    background: 'var(--pn)', border: '1px solid var(--bd)', borderRadius: '6px', boxShadow: '0 1px 4px rgba(0,0,0,.3)', zIndex: '60', fontFamily: 'var(--ui)', fontWeight: 'normal'
  },
  '.cm-formatbar': { display: 'flex', alignItems: 'center', gap: '1px', padding: '2px', cursor: 'default', userSelect: 'none', whiteSpace: 'nowrap' },
  '.cm-formatbar button': {
    all: 'unset', boxSizing: 'border-box', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '27px', height: '25px', borderRadius: '4px', color: 'var(--mu)', cursor: 'default', fontSize: '14px', lineHeight: '1'
  },
  '.cm-formatbar button:hover': { background: 'var(--sel)', color: 'var(--tx)' },
  '.cm-formatbar button[aria-pressed=true]': { color: 'var(--ac)', background: 'color-mix(in srgb, var(--ac) 16%, transparent)' },
  '.cm-formatbar i': { fontFamily: 'Georgia, serif' },
  '.cm-formatbar svg': { width: '15px', height: '15px', fill: 'none', stroke: 'currentColor', strokeWidth: '2', strokeLinecap: 'round', strokeLinejoin: 'round' },
  '.cm-formatbar .gap': { width: '1px', alignSelf: 'stretch', margin: '3px', background: 'var(--bd)' },
  '.cm-linkbox': { display: 'flex', alignItems: 'center', gap: '5px', padding: '5px', fontSize: '12.5px', whiteSpace: 'nowrap' },
  '.cm-linkbox input': {
    width: '270px', minWidth: '0', font: 'inherit', padding: '4px 7px', borderRadius: '4px', border: '1px solid var(--bd)', background: 'var(--bg)', color: 'var(--tx)', outline: 'none'
  },
  '.cm-linkbox input:focus': { borderColor: 'var(--ac)' },
  '.cm-linkbox button': { font: 'inherit', padding: '4px 9px', borderRadius: '4px', border: '1px solid var(--bd)', background: 'transparent', color: 'var(--tx)', cursor: 'pointer' },
  '.cm-linkbox button.main': { background: 'var(--sel)', fontWeight: '600' },
  '.cm-linkbox button:hover, .cm-linkbox button:focus-visible': { borderColor: 'var(--ac)', outline: 'none' }
});

const key = (k, kind) => ({ key: k, run: (v) => formatSelection(v, kind) });

/** Part of Rendered mode, and of the editor in a table cell. */
export const formatBar = () => [
  bar, theme, showTooltip.compute([bar, preview, 'selection', 'doc'], tooltip),
  Prec.highest(keymap.of([
    key('Mod-b', 'strong'), key('Mod-i', 'em'), key('Mod-Shift-x', 'strike'), key('Mod-`', 'code'),
    { key: 'Mod-k', run: (v) => editLink(v) },
    { key: 'Escape', run: (v) => showing(v.state) && (v.dispatch({ effects: hide.of(null) }), true) }
  ])),
  Prec.high(EditorView.domEventHandlers({
    paste(e, view) {
      if (!pasteLink(view, e.clipboardData?.getData('text/plain') || '')) return false;
      e.preventDefault();
      return true;
    }
  }))
];
