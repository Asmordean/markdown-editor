// Editing a table in place in Rendered mode (#25). A table stays drawn; clicking a cell
// puts a small editor inside that cell. The document is still the only copy of the text:
// every edit in the cell becomes an edit of just those characters in the main editor, whose
// caret follows along, so undo, menus, search and the other pane work as usual.
import { Annotation, EditorSelection, EditorState, Facet, Prec, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, drawSelection, keymap, runScopeHandlers } from '@codemirror/view';
import { ensureSyntaxTree, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { isolateHistory, selectAll, standardKeymap } from '@codemirror/commands';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { extended } from './extended.js';
import { footnotes } from './footnotes.js';
import { outerReferences, references } from './references.js';
import { BR, docDir, docPath, livePreview, loadPicture, noPicture, pictureAnswerClick, startPressed } from './livepreview.js';
import { wikiExtension } from './wiki.js';
import { formatBar } from './formatbar.js';
import { highlight } from './editor.js';

/** On in the editor that sits inside a cell. */
export const cellMode = Facet.define({ combine: (v) => v.some(Boolean) });
/** On where tables may be edited in place (not in canvas cards). */
const allowed = Facet.define({ combine: (v) => v.some(Boolean) });
let enabled = true;
export function setTablesInPlace(on) { enabled = on; }
export const tablesInPlace = (state) => enabled && !state.readOnly && state.facet(allowed);

// ---------------------------------------------------------------- showing one table's source

/** Shows the table at this position as Markdown until the caret leaves it. */
export const showTableSource = StateEffect.define({ map: (p, ch) => ch.mapPos(p) });
const sourceAt = StateField.define({
  create: () => -1,
  update(v, tr) {
    if (v >= 0) v = tr.changes.mapPos(v);
    for (const e of tr.effects) if (e.is(showTableSource)) v = e.value;
    if (v < 0 || !(tr.selection || tr.docChanged)) return v;
    const t = tableAround(tr.state, v), head = tr.state.selection.main.head;
    return t && head >= t.from && head <= t.to ? v : -1;
  }
});
const sourcePos = (state) => state.field(sourceAt, false) ?? -1;
/** Should the table in these lines be drawn even though the caret is in it? */
export function drawnWhileActive(state, from, to) {
  const p = sourcePos(state);
  return tablesInPlace(state) && !(p >= from && p <= to);
}

// ---------------------------------------------------------------- where the cells are

/** Cells of one row: { s, e } between the bars, { from, to } the text without padding. */
function splitRow(text, base) {
  const out = [];
  let start = /^\s*/.exec(text)[0].length;
  if (text[start] === '|') start++;
  const push = (s, e) => {
    const t = text.slice(s, e);
    const lead = t.trim() ? t.length - t.trimStart().length : Math.min(1, t.length);
    const from = s + lead;
    out.push({ s: base + s, e: base + e, from: base + from, to: base + Math.max(from, s + t.trimEnd().length) });
  };
  for (let i = start; i < text.length; i++) {
    if (text[i] !== '|' || text[i - 1] === '\\') continue;
    push(start, i);
    start = i + 1;
  }
  if (text.slice(start).trim()) push(start, text.length);
  return out;
}

/** The table on the line at `pos`: { from, to (whole lines), rows: [{ from, to, cells }], sep, cols, plain }, or null. */
export function tableAround(state, pos) {
  const doc = state.doc;
  const ln = doc.lineAt(Math.max(0, Math.min(pos, doc.length)));
  const tree = ensureSyntaxTree(state, doc.length, 200) || syntaxTree(state);
  let node = null;
  tree.iterate({ from: ln.from, to: ln.to, enter: (n) => { if (!node && n.name === 'Table') node = n.node; return !node; } });
  if (!node) return null;
  const from = doc.lineAt(node.from).from, to = doc.lineAt(node.to).to;
  if (ln.from < from || ln.to > to) return null;
  const rows = [];
  let sep = null;
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.name === 'TableHeader' || c.name === 'TableRow') rows.push({ from: c.from, to: c.to, cells: splitRow(doc.sliceString(c.from, c.to), c.from) });
    else if (c.name === 'TableDelimiter' && !sep) sep = { from: c.from, to: c.to };
  }
  if (!rows.length || !sep) return null;
  // In a quote or list, lines start with more than the table: only whole-row edits are safe there.
  const plain = rows.every((r) => !doc.sliceString(doc.lineAt(r.from).from, r.from).trim());
  return { from, to, rows, sep, cols: rows[0].cells.length, plain };
}

/** A cell to edit. A row may be shorter than the header: `missing` cells have no text of their own yet. */
function cellAt(t, row, col) {
  const r = t.rows[row], c = r.cells[col];
  return c ? { row, col, from: c.from, to: c.to, missing: 0 } : { row, col, from: r.to, to: r.to, missing: col - r.cells.length + 1 };
}

const shift = (list, from, to) => { const out = [...list]; out.splice(to, 0, ...out.splice(from, 1)); return out; };

/** The edit that moves body row `from` to place `to`: its line is moved as it is. */
function rowMove(doc, t, from, to) {
  const a = doc.lineAt(t.rows[from].from), b = doc.lineAt(t.rows[to].from);
  return to > from
    ? [{ from: a.from, to: a.to + 1 }, { from: b.to, insert: '\n' + a.text }]
    : [{ from: b.from, insert: a.text + '\n' }, { from: a.from - 1, to: a.to }];
}

/**
 * Edits the columns: `fn` gets each line's pieces between the bars, spacing and all, and returns the new
 * ones. Lines it leaves alone aren't touched. Rows shorter than `need` cells are filled up first.
 */
function colEdit(doc, t, fn, need = 0) {
  const changes = [];
  for (const r of [...t.rows, { ...t.sep, cells: splitRow(doc.sliceString(t.sep.from, t.sep.to), t.sep.from) }]) {
    const last = r.cells[r.cells.length - 1], sep = r.from === t.sep.from;
    const old = r.cells.map((c) => doc.sliceString(c.s, c.e));
    const parts = fn([...old, ...Array(Math.max(0, need - old.length)).fill('  ')], sep);
    if (parts.join('|') === old.join('|')) continue;
    // Without a bar at both ends, an empty cell at the edge would vanish.
    const whole = old.length && parts.length && doc.sliceString(r.cells[0].s - 1, r.cells[0].s) === '|' && doc.sliceString(last.e, last.e + 1) === '|';
    if (whole) changes.push({ from: r.cells[0].s, to: last.e, insert: parts.join('|') });
    else changes.push({ from: r.from, to: r.to, insert: `|${(parts.length ? parts : [' ']).map((x) => ` ${x.trim()} `).join('|')}|` });
  }
  return changes;
}
const colMove = (doc, t, from, to) => colEdit(doc, t, (p) => shift(p, from, to), Math.max(from, to) + 1);
const colDelete = (doc, t, col) => colEdit(doc, t, (p) => p.filter((_, i) => i !== col));
const colAdd = (doc, t, col) => {
  const dashes = /^\|?\s/.test(doc.sliceString(t.sep.from, t.sep.to)) ? ' --- ' : '---'; // spaced like the others
  return colEdit(doc, t, (p, sep) => (col > p.length ? p : [...p.slice(0, col), sep ? dashes : ' '.repeat(dashes.length), ...p.slice(col)]));
};
const colAlign = (doc, t, col, to) => colEdit(doc, t, (p, sep) => (!sep ? p : p.map((x, i) => (i !== col ? x : x.replace(/:?-+:?/, (d) => {
  const n = Math.max(3, d.length);
  return (to === 'r' ? '-' : ':') + '-'.repeat(n - 2) + (to === 'l' ? '-' : ':');
})))));

/** The cell holding the whole selection, with the selection moved inside its text; null if there's none. */
function locate(state, sel) {
  const t = tableAround(state, sel.head);
  if (!t || sel.from < t.from || sel.to > t.to) return null;
  const find = (pos) => {
    let row = t.rows.findIndex((r) => pos <= state.doc.lineAt(r.from).to);
    if (row === 1 && pos < state.doc.lineAt(t.rows[1].from).from) row = 0; // the |---| line
    if (row < 0) row = t.rows.length - 1;
    const cells = t.rows[row].cells;
    let col = cells.findIndex((c) => pos <= c.e);
    if (col < 0) col = cells.length - 1;
    return cellAt(t, row, Math.max(0, Math.min(col, t.cols - 1)));
  };
  const c = find(sel.head), a = sel.empty ? c : find(sel.anchor);
  if (a.row !== c.row || a.col !== c.col) return null;
  const clamp = (p) => Math.max(c.from, Math.min(c.to, p));
  return { t, cell: c, anchor: clamp(sel.anchor), head: clamp(sel.head) };
}

/**
 * Where the tables start that a selection is partly in without fitting in one cell, or that hold one of
 * several carets. They show their Markdown, or you couldn't see what is selected.
 */
export function spannedTables(state) {
  const { ranges } = state.selection, out = [];
  if (!tablesInPlace(state) || (ranges.length === 1 && ranges[0].empty)) return out;
  for (const r of ranges) {
    for (const pos of r.empty ? [r.from] : [r.from, r.to]) {
      const t = tableAround(state, pos);
      if (!t || out.includes(t.from) || (r.from <= t.from && r.to >= t.to)) continue;
      if (ranges.length > 1 || !locate(state, r)) out.push(t.from);
    }
  }
  return out;
}

// ---------------------------------------------------------------- the drawn table

const CONTROLS = '.cm-lp-cell, .cm-lp-tabletools, .cm-lp-grip, .cm-lp-hint'; // parts of a drawn table that handle their own events
const htmlOf = new WeakMap(); // table element -> the HTML it shows
const sizeWatch = new WeakMap(); // table element -> its ResizeObserver

const drawnAs = new WeakMap(); // cell -> the HTML it was drawn from; a missing picture may have been swapped since

const sameShape = (a, b) => !!a && !!b && a.rows.length === b.rows.length && [...a.rows].every((r, i) => r.cells.length === b.rows[i].cells.length);

/** Updates a drawn table cell by cell, leaving alone the one being edited. */
function paint(dom, html) {
  htmlOf.set(dom, html);
  const next = document.createElement('div');
  next.innerHTML = html;
  const a = dom.querySelector('table'), b = next.querySelector('table');
  if (!sameShape(a, b)) { dom.replaceChildren(...next.childNodes); return; }
  [...a.rows].forEach((r, i) => [...r.cells].forEach((td, j) => {
    const n = b.rows[i].cells[j];
    if (td.style.cssText !== n.style.cssText) td.style.cssText = n.style.cssText;
    if (!td.querySelector('.cm-lp-cell') && (drawnAs.get(td) ?? td.innerHTML) !== n.innerHTML) { drawnAs.set(td, n.innerHTML); td.innerHTML = n.innerHTML; }
  }));
}

// Heights of drawn tables, by their HTML. Off screen, CodeMirror only has a widget's estimate to
// go on: without one it counts a table as one line, so everything below it (and the minimap)
// jumped when it came on screen, and again whenever the editor had forgotten its real height.
const heightOf = new Map();
const rememberHeight = (html, h) => {
  if (!(h > 0)) return;
  heightOf.delete(html);
  heightOf.set(html, h);
  if (heightOf.size > 500) heightOf.delete(heightOf.keys().next().value);
};
/**
 * A first guess for a table not drawn yet: a row per <tr>, as tall as its tallest cell, a cell
 * wrapping at its share of about 90 characters across, and a picture adding its own height.
 */
function guessHeight(html) {
  let h = 35; // the block's padding and the space under the table (measured)
  for (const row of html.split(/<tr[\s>]/).slice(1)) {
    const cells = row.split(/<t[dh][\s>]/).slice(1), across = Math.max(8, 90 / Math.max(1, cells.length));
    let lines = 1;
    for (const c of cells) lines = Math.max(lines, Math.ceil(c.replace(/<[^>]*>/g, '').replace(/&#?\w+;/g, ' ').trim().length / across));
    h += 38 + 25 * (lines - 1) + (/<img[\s>]/.test(row) ? 120 : 0);
  }
  return h;
}

export class TableWidget extends WidgetType {
  constructor(html, dir) { super(); this.html = html; this.dir = dir; }
  eq(o) { return o.html === this.html; }
  get estimatedHeight() { return heightOf.get(this.html) ?? guessHeight(this.html); }
  toDOM(view) {
    const d = document.createElement('div');
    d.className = 'cm-lp-block';
    d.innerHTML = this.html;
    // Remembered as it's drawn and whenever it changes size (pictures loading, the window resized).
    const ro = new ResizeObserver(() => { if (d.isConnected) rememberHeight(htmlOf.get(d), d.offsetHeight); });
    ro.observe(d);
    sizeWatch.set(d, ro);
    htmlOf.set(d, this.html);
    for (const td of d.querySelectorAll('td, th')) drawnAs.set(td, td.innerHTML);
    d.addEventListener('error', (e) => {
      const i = e.target;
      if (i.tagName === 'IMG' && !i.closest('.cm-lp-cell')) i.replaceWith(noPicture(i.dataset.src, i.alt, this.dir));
    }, true);
    const linkOf = (e) => e.target.closest?.('a[href]');
    d.addEventListener('mousedown', (e) => {
      if (e.target.closest(CONTROLS)) return;
      if (pictureAnswerClick(e, view.state.facet(docPath))) return;
      if (e.target.closest('.cm-lp-picask')) { e.preventDefault(); e.stopPropagation(); return; }
      const web = e.button === 0 && e.target.closest('.cm-lp-remote');
      if (web) { e.preventDefault(); e.stopPropagation(); loadPicture(view, web.dataset.src); return; }
      // Ctrl+click follows a link in the table, like anywhere else; a plain click edits.
      const a = e.button === 0 && (e.ctrlKey || e.metaKey) && linkOf(e);
      if (a) {
        e.preventDefault();
        e.stopPropagation(); // the editor would add a second caret
        window.dispatchEvent(new CustomEvent('fp-link', { detail: { url: a.getAttribute('href') } }));
        return;
      }
      const editor = tablesInPlace(view.state) && view.plugin(tableEditor);
      if (editor && e.shiftKey) return; // extends the main editor's selection
      e.preventDefault();
      if (editor) { editor.click(d, e); return; }
      view.dispatch({ selection: { anchor: view.posAtDOM(d) } });
      view.focus();
    });
    // These are real links: never let the window itself go to one.
    for (const type of ['click', 'auxclick']) d.addEventListener(type, (e) => { if (linkOf(e)) e.preventDefault(); });
    return d;
  }
  updateDOM(dom) { paint(dom, this.html); return true; }
  destroy(dom) { sizeWatch.get(dom)?.disconnect(); dom.dispatchEvent(new CustomEvent('fp-tablegone')); }
  // Keys, mouse and clipboard inside the cell being edited are the cell's own business.
  ignoreEvent(e) { return e.type !== 'mouseover' && !!e.target?.closest?.(CONTROLS); }
}

// ---------------------------------------------------------------- the editor in a cell

const fromOutside = Annotation.define(); // the cell was brought up to date with the document
export const fromCell = Annotation.define();    // the document was changed by typing in the cell

// A cell holds one line of text: no headings, lists or other blocks.
const cellLanguage = () => markdown({
  base: markdownLanguage, addKeymap: false, completeHTMLTags: false,
  extensions: [{ defineNodes: footnotes.defineNodes, parseInline: footnotes.parseInline }, extended, { remove: ['ATXHeading', 'SetextHeading', 'Blockquote', 'BulletList', 'OrderedList', 'FencedCode', 'IndentedCode', 'HorizontalRule', 'HTMLBlock', 'LinkReference', 'Table', 'TaskList'] }]
});

/** Keeps the text in one cell: a typed or pasted | is written \|, line breaks become spaces. */
const oneCell = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(fromOutside)) return tr;
  const text = tr.newDoc.toString(), changes = [];
  for (const m of text.matchAll(/[ \t]*\n\s*|\|/g)) {
    if (m[0] !== '|') changes.push({ from: m.index, to: m.index + m[0].length, insert: ' ' });
    else if (text[m.index - 1] !== '\\') changes.push({ from: m.index, insert: '\\' });
  }
  return changes.length ? [tr, { changes, sequential: true }] : tr;
});

/** A selection of one caret. (A bare EditorSelection.cursor loses its side and column when dispatched.) */
const caretAt = (pos, assoc, goal) => EditorSelection.create([EditorSelection.cursor(pos, assoc, undefined, goal)]);

class Break extends WidgetType {
  eq() { return true; }
  toDOM() { return document.createElement('br'); }
}
/** Holds the empty line after a break that ends the cell, so the caret can be drawn on it. */
class LastLine extends WidgetType {
  eq() { return true; }
  toDOM() { const s = document.createElement('span'); s.textContent = '\u200b'; return s; }
}
/** Draws <br> as a line break. The caret steps over it and Backspace deletes it as one character. */
const breaks = StateField.define({
  create: findBreaks,
  update: (v, tr) => (tr.docChanged ? findBreaks(tr.state) : v),
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((v) => v.state.field(f)), EditorState.transactionFilter.of(lineEnds)]
});
function findBreaks(state) {
  const out = [];
  (ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state)).iterate({ enter: (n) => {
    if (n.name === 'HTMLTag' && BR.test(state.sliceDoc(n.from, n.to))) out.push(Decoration.replace({ widget: new Break() }).range(n.from, n.to));
  } });
  const end = state.doc.length;
  if (out.length && out[out.length - 1].to === end) out.push(Decoration.widget({ widget: new LastLine(), side: 1 }).range(end));
  return Decoration.set(out);
}
/** The break that starts (or with `end`, ends) at this position. */
function breakAt(state, pos, end = false) {
  let hit = null;
  state.field(breaks).between(pos, pos, (from, to) => { if (from < to && (end ? to : from) === pos) hit = { from, to }; });
  return hit;
}
/** A caret sent to the end of a line by a click, Up or Down stops before the break, not after it. */
function lineEnds(tr) {
  const m = tr.newSelection.main;
  if (!tr.selection || tr.docChanged || !m.empty || m.assoc >= 0) return tr;
  const b = breakAt(tr.startState, m.head, true);
  if (!b) return tr;
  const past = tr.startState.selection.main.head === b.from; // Right: over the break
  return [tr, { selection: caretAt(past ? b.to : b.from, 1, m.goalColumn), sequential: true }];
}
/** End, and Shift+End: to the break that ends this line. */
const toLineEnd = (select) => (v) => {
  const m = v.state.selection.main;
  let head = m.head;
  if (!breakAt(v.state, head)) {
    head = v.moveToLineBoundary(m, true).head;
    const b = breakAt(v.state, head, true);
    if (b && b.from >= m.head) head = b.from;
  }
  v.dispatch({ selection: select ? EditorSelection.range(m.anchor, head) : caretAt(head, breakAt(v.state, head) ? 1 : -1), scrollIntoView: true, userEvent: 'select' });
  return true;
};

/** The nearest place from here on where <br> is a line break: in code, an address or a picture it would be text. */
function breakPlace(state, pos) {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);
  for (let x = tree.resolveInner(pos, 0); x; x = x.parent) {
    const address = x.name === 'Link' && x.getChildren('LinkMark')[1]; // "](…)": past the link's text
    if (pos > x.from && pos < x.to && (/^(InlineCode|Image|URL|Autolink)$/.test(x.name) || (address && pos > address.from))) pos = x.to;
  }
  return pos;
}

/** Starts a new line in the cell, in place of the selection. */
function lineBreak(v) {
  const { state } = v;
  let { from, to } = state.selection.main;
  // With all of some code selected, its backticks go too: left empty they would take in the <br>.
  if (from < to) {
    for (let x = syntaxTree(state).resolveInner(from, 1); x; x = x.parent) {
      if (x.name !== 'InlineCode' || to > x.to) continue;
      const a = x.firstChild.to, b = x.lastChild.from;
      if (from >= a && to <= b && !state.sliceDoc(a, from).trim() && !state.sliceDoc(to, b).trim()) ({ from, to } = x);
    }
  }
  // What the place is in can change with the selection gone, so look then.
  const cut = state.update({ changes: { from, to } }), text = cut.newDoc.toString();
  let a = breakPlace(cut.state, cut.changes.mapPos(from)), b = a;
  // Spaces around a break don't show in the drawn table.
  while (a > 0 && text[a - 1] === ' ') a--;
  while (text[b] === ' ') b++;
  const put = cut.state.changes({ from: a, to: b, insert: '<br>' });
  v.dispatch({ changes: cut.changes.compose(put), selection: { anchor: a + 4 }, scrollIntoView: true, userEvent: 'input' });
  return true;
}

/** Where the caret is drawn. At the end of a wrapped line that isn't where the next character is. */
const caretBox = (v) => { const m = v.state.selection.main; return v.coordsAtPos(m.head, m.assoc || 1); };
/** Are these on the same drawn line? Code is in smaller type, so their tops may differ a little. */
const sameLine = (a, b) => a.top < b.bottom && b.top < a.bottom;
/** How far across the caret is, or was before Up and Down took it over shorter lines. */
function caretX(v) {
  const { goalColumn } = v.state.selection.main;
  return goalColumn != null ? v.contentDOM.getBoundingClientRect().left + goalColumn : caretBox(v)?.left;
}
/** Puts the caret as near as it gets to `x`, on the same drawn line as `pos`. */
function landAt(v, pos, x) {
  const line = v.coordsAtPos(pos, 1);
  if (x == null || !line) return;
  const to = v.posAndSideAtCoords({ x, y: (line.top + line.bottom) / 2 }, false);
  v.dispatch({ selection: caretAt(to.pos, to.assoc, x - v.contentDOM.getBoundingClientRect().left), userEvent: 'select' });
}

const ICONS = {
  l: '<path d="M4 6h16M4 12h10M4 18h13"/>', c: '<path d="M4 6h16M7 12h10M5.5 18h13"/>', r: '<path d="M4 6h16M10 12h10M7 18h13"/>',
  source: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/>'
};

const tableEditor = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.cell = null;    // the open cell: { row, col, from, to, missing, td, dom, inner, tools, focused, stale }
    this.queued = false;
    this.peek = false;   // a search hit in a table opens its cell without taking the focus
    this.gone = false;
    this.held = false;   // Backspace is being held down
    this.spent = false;  // the press that is held down has deleted a row
    // A web picture was loaded by clicking it elsewhere: the open cell may show it too.
    this.redraw = () => this.cell?.inner.dispatch({});
    window.addEventListener('fp-redraw', this.redraw);
  }

  update(u) {
    const c = this.cell;
    if (u.docChanged && c) {
      if (u.transactions.every((t) => !t.docChanged || t.annotation(fromCell))) c.to = c.from + c.inner.state.doc.length;
      else c.stale = true;
    }
    if (u.selectionSet && u.transactions.some((t) => t.isUserEvent('select.search'))) this.peek = true;
    if (u.docChanged || u.selectionSet || u.viewportChanged || u.transactions.length) this.queue();
  }

  destroy() { this.gone = true; window.removeEventListener('fp-redraw', this.redraw); this.close(); }

  queue() {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => { this.queued = false; if (!this.gone) this.sync(); });
  }

  /** Opens, moves or closes the cell editor so it matches the main editor's selection. */
  sync() {
    const { view, cell: c } = this, state = view.state, sel = state.selection;
    const on = tablesInPlace(state) && sel.ranges.length === 1;
    const outerFocus = view.root.activeElement === view.contentDOM;
    if (on && c && !c.stale && c.td.isConnected && sourcePos(state) < 0 && sel.main.from >= c.from && sel.main.to <= c.to) {
      this.pull(sel.main.anchor, sel.main.head);
      if (outerFocus) c.inner.focus();
      return;
    }
    const at = on ? locate(state, sel.main) : null;
    const p = sourcePos(state);
    if (!at || (p >= at.t.from && p <= at.t.to)) {
      this.peek = false;
      if (c) { const had = c.focused; this.close(); if (had) view.focus(); }
      return;
    }
    if (!outerFocus && !c && !this.peek) return;
    const focus = outerFocus || !!c?.focused;
    if (c && c.td.isConnected && c.row === at.cell.row && c.col === at.cell.col && !at.cell.missing && view.posAtDOM(c.dom) === at.t.from) {
      Object.assign(c, at.cell, { stale: false });
      this.pull(at.anchor, at.head);
      if (focus) c.inner.focus();
      return;
    }
    this.open(at.t, at.cell, at.anchor, at.head, { focus, reveal: true });
  }

  /** Brings the cell's text and caret up to date with the document. */
  pull(anchor, head) {
    const { view, cell: c } = this;
    const text = view.state.sliceDoc(c.from, c.to), old = c.inner.state.doc.toString(), m = c.inner.state.selection.main;
    const a = anchor - c.from, h = head - c.from;
    if (text === old && m.anchor === a && m.head === h) return;
    c.inner.dispatch({
      changes: text === old ? undefined : { from: 0, to: old.length, insert: text },
      selection: { anchor: a, head: h },
      annotations: fromOutside.of(true)
    });
  }

  /** Passes an edit or a caret move in the cell on to the document. */
  push(u) {
    const { view, cell: c } = this;
    if (!c || c.inner !== u.view) return;
    const text = u.state.doc.toString(), sel = u.state.selection.main;
    const changes = [];
    if (u.docChanged && c.missing) {
      const before = view.state.sliceDoc(view.state.doc.lineAt(c.from).from, c.from);
      const lead = (/(^|[^\\])\|\s*$/.test(before) ? '' : ' |') + ' |'.repeat(c.missing - 1) + ' ';
      changes.push({ from: c.from, insert: lead + text + ' |' });
      c.from += lead.length;
      c.missing = 0;
    } else if (u.docChanged) {
      u.changes.iterChanges((fA, tA, fB, tB, ins) => changes.push({ from: c.from + fA, to: c.from + tA, insert: ins.toString() }));
      // "\" right before the closing bar would hide it.
      if (text.endsWith('\\') && view.state.sliceDoc(c.to, c.to + 1) === '|') changes.push({ from: c.to, insert: ' ' });
    }
    const event = u.transactions.map((t) => t.annotation(Transaction.userEvent)).find(Boolean);
    view.dispatch({
      changes,
      selection: EditorSelection.single(c.from + sel.anchor, c.from + sel.head),
      annotations: fromCell.of(true),
      ...(event ? { userEvent: event } : {})
    });
  }

  open(t, cell, anchor, head, { focus = true, reveal = false, pressed = false } = {}) {
    const { view } = this;
    const dom = [...view.contentDOM.querySelectorAll('.cm-lp-block')].find((d) => view.posAtDOM(d) === t.from);
    if (!dom) { this.close(); if (focus) view.focus(); return false; } // scrolled out of sight: opens when it's drawn
    const table = dom.querySelector('table');
    this.close();
    this.peek = false;
    const ok = table && dom.querySelectorAll('table').length === 1 && table.rows.length === t.rows.length && table.rows[0].cells.length === t.cols;
    if (!ok) { this.source(t.from, anchor); return false; }
    const td = table.rows[cell.row].cells[cell.col];
    const host = document.createElement('div');
    host.className = 'cm-lp-cell';
    const c = this.cell = { ...cell, td, dom, focused: focus, stale: false };
    c.inner = new EditorView({ parent: host, state: this.cellState(view.state.sliceDoc(c.from, c.to), anchor - c.from, head - c.from, pressed) });
    td.replaceChildren(host);
    c.tools = this.toolbar(t);
    dom.append(c.tools);
    c.grips = this.grips(t, c);
    c.onGone = () => { if (this.cell === c) { this.close(); if (c.focused && !this.gone) queueMicrotask(() => { if (!this.gone && !this.cell) view.focus(); }); } };
    dom.addEventListener('fp-tablegone', c.onGone);
    const m = view.state.selection.main;
    if (m.anchor !== anchor || m.head !== head || view.state.selection.ranges.length > 1) {
      view.dispatch({ selection: { anchor, head }, annotations: fromCell.of(true) });
    }
    if (focus) c.inner.focus();
    if (reveal) td.scrollIntoView({ block: 'nearest' });
    return true;
  }

  close() {
    const c = this.cell;
    if (!c) return;
    this.cell = null;
    c.dom.removeEventListener('fp-tablegone', c.onGone);
    c.inner.destroy();
    c.td.replaceChildren();
    drawnAs.delete(c.td);
    c.hint?.remove();
    c.tools.remove();
    c.grips.remove();
    if (c.td.isConnected && htmlOf.has(c.dom)) paint(c.dom, htmlOf.get(c.dom));
  }

  source(pos, anchor = pos) {
    this.close();
    this.view.dispatch({ selection: { anchor }, effects: showTableSource.of(pos) });
    this.view.focus();
  }

  /** A click on the drawn table: the caret goes into the cell, right where it was clicked. */
  click(dom, e) {
    const { view } = this;
    const t = tableAround(view.state, view.posAtDOM(dom));
    const table = dom.querySelector('table');
    if (!t || !table) { this.source(view.posAtDOM(dom)); return; }
    let td = e.target.closest('td, th');
    if (!td) {
      // Beside the table: the nearest cell.
      const near = (els, lo, hi, p) => [...els].reduce((best, el) => {
        const r = el.getBoundingClientRect(), gap = Math.max(r[lo] - p, p - r[hi], 0);
        return !best || gap < best.gap ? { el, gap } : best;
      }, null).el;
      td = near(near(table.rows, 'top', 'bottom', e.clientY).cells, 'left', 'right', e.clientX);
    }
    const row = td.parentNode.rowIndex, col = td.cellIndex;
    if (row >= t.rows.length || col >= t.cols) { this.source(t.from); return; }
    const cell = cellAt(t, row, col);
    view.contentDOM.focus({ preventScroll: true }); // tells the app which pane is in use
    if (!this.open(t, cell, cell.to, cell.to, { pressed: e.button === 0 })) return;
    if (e.button !== 0) return;
    // Hand the press on, so dragging and double-clicking select text straight away.
    this.cell.inner.contentDOM.dispatchEvent(new MouseEvent('mousedown', {
      bubbles: true, cancelable: true, view: window, button: 0, buttons: 1, detail: e.detail, clientX: e.clientX, clientY: e.clientY
    }));
  }

  cellState(doc, anchor, head, pressed) {
    const { view } = this, outer = view.state;
    return EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [
        cellMode.of(true), startPressed.of(pressed),
        docDir.of(outer.facet(docDir)), docPath.of(outer.facet(docPath)), outerReferences.of(references(outer)),
        cellLanguage(), syntaxHighlighting(highlight), livePreview(),
        drawSelection(), closeBrackets(), oneCell, breaks,
        wikiExtension(), formatBar(),
        EditorView.contentAttributes.of({ spellcheck: view.contentDOM.getAttribute('spellcheck') || 'false', 'aria-label': 'Table cell' }),
        Prec.highest(EditorView.domEventHandlers({ keydown: (e) => this.backspaceHeld(e) })),
        Prec.high(keymap.of(this.keys())),
        keymap.of([...closeBracketsKeymap, ...standardKeymap]),
        Prec.lowest(EditorView.domEventHandlers({ keydown: (e) => this.otherKey(e) })),
        Prec.high(EditorView.domEventHandlers({ paste: (e) => this.pasteFiles(e) })),
        EditorView.domEventHandlers({
          focus: () => { if (this.cell) this.cell.focused = true; return false; },
          blur: () => { setTimeout(() => this.left(), 0); return false; }
        }),
        EditorView.updateListener.of((u) => {
          if ((u.docChanged || u.selectionSet) && !u.transactions.some((t) => t.annotation(fromOutside))) this.push(u);
          if (u.geometryChanged) view.requestMeasure();
        })
      ]
    });
  }

  /** The focus went somewhere else in the app (not just to another window): stop editing. */
  left() {
    const c = this.cell;
    if (!c || this.gone || c.inner.hasFocus || c.dom.contains(document.activeElement) || !c.td.isConnected) return;
    if (document.activeElement === c.inner.contentDOM || document.activeElement?.closest('.popup')) return; // in a handle's menu
    c.focused = false;
    if (!this.view.dom.contains(document.activeElement)) this.close();
  }

  /** Shortcuts the cell doesn't know (undo, bold, find, …) go to the main editor, whose caret is in the same place. */
  otherKey(e) {
    const shortcut = (e.ctrlKey || e.metaKey || e.altKey) && !e.getModifierState('AltGraph');
    if (!shortcut && !/^F\d+$/.test(e.key)) return false;
    if (/^(Arrow|Page|Home|End|Backspace|Delete|Enter|Tab)/.test(e.key)) return false;
    return runScopeHandlers(this.view, e, 'editor');
  }

  /** A pasted picture is saved and linked by the main editor. */
  pasteFiles(e) {
    if (![...(e.clipboardData?.items || [])].some((i) => i.kind === 'file' && i.type.startsWith('image/'))) return false;
    const copy = new ClipboardEvent('paste', { clipboardData: e.clipboardData, bubbles: true, cancelable: true });
    this.view.contentDOM.dispatchEvent(copy);
    if (copy.defaultPrevented) e.preventDefault();
    return copy.defaultPrevented;
  }

  // -------------------------------------------------------------- moving between cells

  go(row, col, where = 'start') {
    const t = this.cell && tableAround(this.view.state, this.cell.from);
    if (!t) return true;
    if (row < 0) return this.leave(-1);
    if (row >= t.rows.length) return this.leave(1);
    const c = cellAt(t, row, Math.max(0, Math.min(col, t.cols - 1)));
    this.open(t, c, where === 'end' ? c.to : c.from, where === 'start' ? c.from : c.to, { reveal: true });
    return true;
  }

  /** To the line above or below the table. With `make`, a line is added if the table ends the note. */
  leave(dir, make = false, x = null) {
    const { view } = this, doc = view.state.doc;
    const t = this.cell && tableAround(view.state, this.cell.from);
    if (!t) return true;
    let spec = null;
    if (dir < 0 && t.from > 0) spec = { selection: { anchor: t.from - 1 } };
    else if (dir > 0 && t.to < doc.length) spec = { selection: { anchor: t.to + 1 } };
    else if (dir > 0 && make) spec = { changes: { from: t.to, insert: '\n\n' }, selection: { anchor: t.to + 2 }, userEvent: 'input' };
    if (!spec) return true;
    this.close();
    view.dispatch({ ...spec, scrollIntoView: true });
    view.focus();
    landAt(view, spec.selection.anchor, x);
    return true;
  }

  /** Up and Down keep the caret as far across as it was, as they do in plain text. */
  upDown(dir) {
    const c = this.cell, t = tableAround(this.view.state, c.from), row = c.row + dir, x = caretX(c.inner);
    if (!t) return true;
    if (row < 0 || row >= t.rows.length) return this.leave(dir, false, x);
    this.go(row, c.col, dir > 0 ? 'start' : 'end');
    const v = this.cell?.inner;
    if (v) landAt(v, dir > 0 ? 0 : v.state.doc.length, x);
    return true;
  }

  tab(dir) {
    const c = this.cell, t = tableAround(this.view.state, c.from);
    if (!t) return true;
    let { row } = c, col = c.col + dir;
    if (col >= t.cols) { col = 0; row++; }
    if (col < 0) { col = t.cols - 1; row--; }
    if (row < 0) return true;
    if (row >= t.rows.length) return this.addRow(1, 0);
    return this.go(row, col, 'all');
  }

  keys() {
    const at = (v) => v.state.selection.main;
    const edge = (v, dir) => {
      const here = caretBox(v), end = v.coordsAtPos(dir > 0 ? v.state.doc.length : 0);
      return !here || !end || sameLine(here, end);
    };
    const upDown = (dir) => (v) => edge(v, dir) && this.upDown(dir);
    const first = (v) => at(v).empty && at(v).head === 0, last = (v) => at(v).empty && at(v).head === v.state.doc.length;
    const side = (dir) => (v) => {
      if (!(dir > 0 ? last(v) : first(v))) return false;
      const t = tableAround(this.view.state, this.cell.from);
      let { row, col } = this.cell;
      col += dir;
      if (col < 0) { row--; col = t.cols - 1; } else if (col >= t.cols) { row++; col = 0; }
      return this.go(row, col, dir > 0 ? 'start' : 'end');
    };
    return [
      { key: 'Tab', run: () => this.tab(1), shift: () => this.tab(-1) },
      { key: 'Enter', run: () => (this.isLast() ? this.leave(1, true) : this.go(this.cell.row + 1, this.cell.col, 'end')), shift: lineBreak },
      { key: 'Mod-Enter', run: () => this.addRow(1) }, // in a link, wiki.js follows it first
      { key: 'ArrowUp', run: upDown(-1) }, { key: 'ArrowDown', run: upDown(1) },
      { key: 'ArrowLeft', run: side(-1) }, { key: 'ArrowRight', run: side(1) },
      { key: 'Alt-ArrowUp', run: () => this.moveBy('row', -1) }, { key: 'Alt-ArrowDown', run: () => this.moveBy('row', 1) },
      { key: 'Alt-Shift-ArrowLeft', run: () => this.moveBy('col', -1) }, { key: 'Alt-Shift-ArrowRight', run: () => this.moveBy('col', 1) },
      // Alt+F10 is the usual key for an editor's toolbar, but graphics drivers take it on many computers.
      ...['Alt-t', 'Alt-F10'].map((key) => ({ key, run: () => { this.controls()[0].focus(); return true; } })),
      { key: 'End', run: toLineEnd(false), shift: toLineEnd(true) },
      { key: 'Escape', run: () => this.leave(1) },
      // Never eat the bars around the cell.
      { key: 'Backspace', run: (v) => first(v) && this.emptyRow(), shift: first }, { key: 'Mod-Backspace', run: first },
      { key: 'Delete', run: last }, { key: 'Mod-Delete', run: last },
      // Once for the cell, twice for the whole note.
      { key: 'Mod-a', run: (v) => {
        if (at(v).to - at(v).from < v.state.doc.length) return false;
        this.close();
        selectAll(this.view);
        this.view.focus();
        return true;
      } }
    ];
  }

  isLast() {
    const t = tableAround(this.view.state, this.cell.from);
    return !t || this.cell.row >= t.rows.length - 1;
  }

  // -------------------------------------------------------------- rows and columns

  /** Adds an empty row above (-1) or below (1) without touching the other lines. */
  addRow(dir, col = this.cell.col) {
    const { view } = this, doc = view.state.doc, c = this.cell;
    const t = tableAround(view.state, c.from);
    if (!t) return true;
    const header = c.row === 0;
    const line = doc.lineAt(header ? t.sep.from : t.rows[c.row].from);
    const start = (header ? t.sep.from : t.rows[c.row].from) - line.from;
    const text = line.text.slice(start);
    // Same bars in the same places, so lined-up tables stay lined up.
    const closed = /^\s*\|.*[^\\]\|\s*$/.test(text);
    const blank = header || !closed ? '|' + '  |'.repeat(t.cols) : text.replace(/\\\||[^|]/g, (m) => ' '.repeat(m.length));
    const row = line.text.slice(0, start) + (header && closed ? text.replace(/[^|]/g, ' ') : blank);
    const above = dir < 0 && !header;
    view.dispatch({ changes: above ? { from: line.from, insert: row + '\n' } : { from: line.to, insert: '\n' + row }, userEvent: 'input' });
    this.reopen(t.from, above ? c.row : c.row + 1, col);
    return true;
  }

  deleteRow(up = false) {
    const { view } = this, doc = view.state.doc, c = this.cell;
    const t = tableAround(view.state, c.from);
    if (!t || c.row === 0 || t.rows.length < 3) return;
    const line = doc.lineAt(t.rows[c.row].from);
    view.dispatch({ changes: { from: line.from - 1, to: line.to }, userEvent: 'delete', annotations: isolateHistory.of('full') });
    if (up) this.reopen(t.from, c.row - 1, c.col, Infinity);
    else this.reopen(t.from, Math.min(c.row, t.rows.length - 2), c.col);
  }

  /** Notes whether Backspace is held down. The rest of a press that deleted a row does nothing. */
  backspaceHeld(e) {
    this.held = e.key === 'Backspace' && e.repeat;
    if (!this.held) this.spent = false;
    return this.held && this.spent;
  }

  /** Backspace in an empty cell: in an empty row, one press asks and the next deletes the row. Holding it down does neither. */
  emptyRow() {
    const c = this.cell, t = tableAround(this.view.state, c.from);
    if (this.held || !t || c.row === 0 || t.rows.length < 3 || t.rows[c.row].cells.some((x) => x.to > x.from)) return true;
    if (c.hint) { this.spent = true; this.deleteRow(true); }
    else c.hint = this.hint(c, 'Press Backspace again to delete this row');
    return true;
  }

  /** A short message under the cell, until another key, a click or a few seconds. */
  hint(c, text) {
    const { dom, td } = c, el = document.createElement('div');
    el.className = 'cm-lp-hint';
    el.setAttribute('role', 'status');
    el.textContent = text;
    dom.append(el);
    const o = dom.getBoundingClientRect(), a = td.getBoundingClientRect(), h = el.getBoundingClientRect(), s = this.view.scrollDOM.getBoundingClientRect();
    const below = a.bottom + 5 + h.height < s.bottom;
    el.style.left = `${Math.max(0, Math.min(a.left, s.right - h.width - 20) - o.left)}px`;
    el.style.top = `${(below ? a.bottom + 5 : a.top - h.height - 5) - o.top}px`;
    const stop = new AbortController(), on = { capture: true, signal: stop.signal };
    const remove = () => { stop.abort(); clearTimeout(timer); el.remove(); if (c.hint?.el === el) c.hint = null; };
    const timer = setTimeout(remove, 4000);
    window.addEventListener('keydown', (e) => { if (e.key !== 'Backspace' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) remove(); }, on);
    for (const type of ['mousedown', 'blur']) window.addEventListener(type, remove, on);
    return { el, remove };
  }

  addCol(dir) {
    const { view } = this, c = this.cell, t = tableAround(view.state, c.from);
    if (!t) return;
    const col = c.col + (dir > 0 ? 1 : 0);
    view.dispatch({ changes: colAdd(view.state.doc, t, col), userEvent: 'input.table' });
    this.reopen(t.from, c.row, col);
  }

  deleteCol() {
    const { view } = this, c = this.cell, t = tableAround(view.state, c.from);
    if (!t || t.cols < 2) return;
    view.dispatch({ changes: colDelete(view.state.doc, t, c.col), userEvent: 'delete' });
    this.reopen(t.from, c.row, Math.min(c.col, t.cols - 2));
  }

  align(to) {
    const { view } = this, t = this.cell && tableAround(view.state, this.cell.from);
    if (t) view.dispatch({ changes: colAlign(view.state.doc, t, this.cell.col, to), userEvent: 'input.table' });
  }

  /** The toolbar's buttons and the two handles, in the order the arrow keys go through them. */
  controls() { return [...this.cell.dom.querySelectorAll('.cm-lp-tabletools button, .cm-lp-grip')]; }

  /** Keys on a toolbar button or handle. Enter and Space press a button by themselves. */
  controlKey(e, kind) {
    const all = this.cell ? this.controls() : [], i = all.indexOf(e.currentTarget);
    if (i < 0) return;
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) all[(to + all.length) % all.length].focus();
    else if (e.key === 'Escape' || e.key === 'Tab') this.cell.inner.focus();
    else if (kind && (e.key === 'Enter' || e.key === ' ')) this.menu(kind, e.currentTarget, true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  /** The menu of a handle: what can be done with the row or column. */
  menu(kind, anchor, byKey = false) {
    const c = this.cell, t = c && tableAround(this.view.state, c.from);
    if (!t) return;
    const item = (label, run, keys = '', off = false) => [label, () => { if (this.cell) run(); }, keys, null, off];
    const items = kind === 'row'
      ? [item('Add row above', () => this.addRow(-1), '', c.row === 0), item('Add row below', () => this.addRow(1), 'Ctrl+Enter'), '-',
        item('Delete row', () => this.deleteRow(), '', c.row === 0 || t.rows.length < 3)]
      : [item('Add column left', () => this.addCol(-1)), item('Add column right', () => this.addCol(1)), '-',
        item('Delete column', () => this.deleteCol(), '', t.cols < 2)];
    window.dispatchEvent(new CustomEvent('fp-menu', { detail: { items, anchor, back: byKey ? () => anchor.focus() : null } }));
  }

  moveBy(kind, dir) {
    const t = tableAround(this.view.state, this.cell.from);
    if (t) this.move(kind, this.cell[kind] + dir);
    return true;
  }

  /** Moves the row or column being edited to another place; the caret goes along. The header stays on top. */
  move(kind, to) {
    const { view } = this, c = this.cell, from = c[kind];
    const t = tableAround(view.state, c.from);
    if (!t || to === from) return;
    if (kind === 'row' ? from < 1 || to < 1 || to >= t.rows.length : to < 0 || to >= t.cols) return;
    const caret = c.inner.state.selection.main.head;
    view.dispatch({ changes: (kind === 'row' ? rowMove : colMove)(view.state.doc, t, from, to), userEvent: 'move.table' });
    this.reopen(t.from, kind === 'row' ? to : c.row, kind === 'col' ? to : c.col, caret);
  }

  /** The handles on the table's left and bottom edge, for the row and column being edited. */
  grips(t, c) {
    const { dom, td } = c, table = td.closest('table'), made = [];
    const grip = (kind, moves, keys) => {
      const g = document.createElement('div'), rail = document.createElement('div');
      g.className = `cm-lp-grip by${kind}${moves ? '' : ' fixed'}`;
      g.title = moves ? `Click for options, drag to move (${keys})` : 'Click for options';
      g.setAttribute('role', 'button');
      g.tabIndex = -1; // Alt+F10 goes to the toolbar, the arrows from there to here
      g.addEventListener('keydown', (e) => this.controlKey(e, kind));
      g.setAttribute('aria-label', kind === 'row' ? 'Row options' : 'Column options');
      g.setAttribute('aria-haspopup', 'menu');
      g.innerHTML = '<i></i><i></i><i></i>';
      g.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays in the cell
      g.addEventListener('pointerdown', (e) => { if (e.button === 0) { e.preventDefault(); this.drag(kind, g, e, moves); } });
      rail.className = `cm-lp-griprail by${kind}`;
      rail.append(g);
      dom.append(rail);
      made.push(rail);
      return rail;
    };
    const row = grip('row', c.row > 0 && t.rows.length > 2, 'Alt+Up / Alt+Down'); // the header stays on top
    const col = grip('col', t.cols > 1, 'Alt+Shift+Left / Right');
    const place = () => {
      const o = dom.getBoundingClientRect(), a = td.getBoundingClientRect(), b = table.getBoundingClientRect();
      Object.assign(row.style, { left: `${b.left - o.left}px`, top: `${a.top - o.top}px`, height: `${a.height}px` });
      Object.assign(col.style, { left: `${a.left - o.left}px`, width: `${a.width}px`, top: `${b.top - o.top}px`, height: `${b.height + 6}px` });
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(table);
    watch.observe(td);
    return { remove() { watch.disconnect(); made.forEach((x) => x.remove()); } };
  }

  /** A handle was pressed: released where it was, it opens its menu. Dragged, the row or column follows the mouse, the others make room, and the text changes on release. */
  drag(kind, grip, down, moves) {
    const { view } = this, c = this.cell, doc = view.state.doc, scroller = view.scrollDOM;
    const rows = [...c.td.closest('table').rows].map((r) => [...r.cells]);
    const byRow = kind === 'row', from = c[kind];
    const lanes = byRow ? rows : rows[0].map((_, i) => rows.map((r) => r[i])); // the cells that move together
    const box = lanes.map((l) => { const r = l[0].getBoundingClientRect(); return byRow ? [r.top, r.bottom] : [r.left, r.right]; });
    const first = byRow ? 1 : 0, size = box[from][1] - box[from][0];
    const at = (e) => (byRow ? e.clientY : e.clientX);
    const scroll0 = scroller.scrollTop;
    let mouse = at(down), to = from, moving = false, frame = 0;
    const slide = (l, px) => l.forEach((x) => { x.style.transform = px ? `translate${byRow ? 'Y' : 'X'}(${px}px)` : ''; });
    const draw = () => {
      const want = mouse - at(down) + (byRow ? scroller.scrollTop - scroll0 : 0);
      if (!moves || (!moving && Math.abs(want) < 4)) return;
      if (!moving) { moving = true; c.dom.classList.add('cm-lp-dragging'); lanes[from].forEach((x) => x.classList.add('cm-lp-dragged')); }
      const off = Math.max(box[first][0] - box[from][0], Math.min(box[box.length - 1][1] - box[from][1], want));
      // It takes the place of whatever its leading edge has gone halfway past.
      to = from;
      box.forEach(([a, b], i) => {
        const mid = (a + b) / 2;
        if (i > from && box[from][1] + off > mid) to = Math.max(to, i);
        if (i >= first && i < from && box[from][0] + off < mid) to = Math.min(to, i);
      });
      lanes.forEach((l, i) => slide(l, i === from ? off : i > from && i <= to ? -size : i < from && i >= to ? size : 0));
      grip.style.transform = byRow ? `translateY(${off}px)` : `translateX(${off}px)`;
    };
    // Near the top or bottom of the window, a long table scrolls along.
    const tick = () => {
      frame = requestAnimationFrame(tick);
      if (!byRow || !moving) return;
      const r = scroller.getBoundingClientRect(), up = r.top + 50 - mouse, dn = mouse - (r.bottom - 50);
      const step = up > 0 && to > first ? -Math.min(up, 50) / 4 : dn > 0 && to < box.length - 1 ? Math.min(dn, 50) / 4 : 0;
      if (step) { scroller.scrollTop += step; draw(); }
    };
    const end = (drop) => {
      cancelAnimationFrame(frame);
      grip.removeEventListener('pointermove', onMove);
      grip.removeEventListener('pointerup', onUp);
      grip.removeEventListener('pointercancel', onCancel);
      grip.removeEventListener('lostpointercapture', onCancel);
      window.removeEventListener('keydown', onKey, true);
      c.dom.classList.remove('cm-lp-dragging');
      lanes.forEach((l) => l.forEach((x) => { x.style.transform = ''; x.classList.remove('cm-lp-dragged'); }));
      grip.style.transform = '';
      if (drop && moving && this.cell === c && view.state.doc.eq(doc)) this.move(kind, to);
    };
    const onMove = (e) => { mouse = at(e); draw(); };
    const onUp = () => { end(true); if (!moving && this.cell === c) this.menu(kind, grip); }, onCancel = () => end(false);
    const onKey = (e) => { e.preventDefault(); e.stopPropagation(); if (e.key === 'Escape') end(false); };
    grip.setPointerCapture(down.pointerId);
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onUp);
    grip.addEventListener('pointercancel', onCancel);
    grip.addEventListener('lostpointercapture', onCancel);
    window.addEventListener('keydown', onKey, true);
    frame = requestAnimationFrame(tick);
  }

  /** Opens a cell of the table at `pos` after its rows changed. */
  reopen(pos, row, col, caret = 0) {
    const t = tableAround(this.view.state, pos);
    if (!t || row >= t.rows.length) return;
    const cell = cellAt(t, row, Math.min(col, t.cols - 1));
    const at = Math.min(cell.from + caret, cell.to);
    this.open(t, cell, at, at, { reveal: true });
  }

  /** Above the table: align the column, show the Markdown. Rows and columns have their handles. */
  toolbar(t) {
    const bar = document.createElement('div');
    bar.className = 'cm-lp-tabletools';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Table');
    const button = (icon, label, run) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.tabIndex = -1;
      b.title = label;
      b.setAttribute('aria-label', label);
      b.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[icon]}</svg>`;
      b.addEventListener('click', run);
      b.addEventListener('keydown', (e) => this.controlKey(e));
      bar.append(b);
    };
    const gap = () => bar.append(Object.assign(document.createElement('i'), { className: 'gap' }));
    bar.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays in the cell
    button('l', 'Align column left', () => this.align('l'));
    button('c', 'Align column centre', () => this.align('c'));
    button('r', 'Align column right', () => this.align('r'));
    gap();
    button('source', 'Edit this table as Markdown', () => this.source(t.from, this.cell?.from ?? t.from));
    // As tall as the table, so the toolbar can stay in sight while a long one scrolls.
    const rail = document.createElement('div');
    rail.className = 'cm-lp-tablerail';
    rail.append(bar);
    return rail;
  }
}, { eventObservers: { focus() { this.queue(); } } });

// ---------------------------------------------------------------- walking in from the text around it

/** The drawn table directly above or below the caret's line, if the caret is about to step into it. */
function neighbour(view, dir) {
  const { state } = view, sel = state.selection;
  if (!tablesInPlace(state) || sel.ranges.length > 1 || !sel.main.empty) return null;
  const ln = state.doc.lineAt(sel.main.head), n = ln.number + dir;
  if (n < 1 || n > state.doc.lines || tableAround(state, ln.from)) return null;
  const t = tableAround(state, state.doc.line(n).from);
  return t && { t, ln, head: sel.main.head };
}

const step = (dir, sideways) => (view) => {
  const at = neighbour(view, dir), editor = view.plugin(tableEditor);
  if (!at || !editor) return false;
  const { t, ln, head } = at;
  const row = dir > 0 ? 0 : t.rows.length - 1;
  let col = dir > 0 ? 0 : t.cols - 1, x = null;
  if (sideways) { if (head !== (dir > 0 ? ln.to : ln.from)) return false; }
  else {
    const here = caretBox(view), end = view.coordsAtPos(dir > 0 ? ln.to : ln.from);
    if (here && end && !sameLine(here, end)) return false; // more wrapped lines to go
    const dom = [...view.contentDOM.querySelectorAll('.cm-lp-block')].find((d) => view.posAtDOM(d) === t.from);
    const cells = dom?.querySelector('table')?.rows[row]?.cells;
    x = caretX(view);
    if (x != null && cells) col = Math.max(0, [...cells].findLastIndex((td) => td.getBoundingClientRect().left <= x));
  }
  const c = cellAt(t, row, Math.min(col, t.cols - 1));
  const pos = dir > 0 ? c.from : c.to;
  const ok = editor.open(t, c, pos, pos, { reveal: true });
  if (ok && x != null) landAt(editor.cell.inner, pos - editor.cell.from, x);
  return ok;
};

/** Text typed on the line right under a table would become a row of it: start a paragraph instead. */
const belowTable = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view;
  if (!tablesInPlace(state) || sourcePos(state) >= 0 || from !== to || state.selection.ranges.length > 1 || !text.trim() || text === '|') return false;
  const ln = state.doc.lineAt(from);
  if (ln.number === 1 || ln.text.trim() || tableAround(state, ln.from) || !tableAround(state, ln.from - 1)?.plain) return false;
  view.dispatch({ changes: { from: ln.from, to: ln.to, insert: '\n' + text }, selection: { anchor: ln.from + 1 + text.length }, userEvent: 'input.type', scrollIntoView: true });
  return true;
});

const cellRoot = '&.cm-rendered .cm-lp-cell .cm-editor';
const theme = EditorView.theme({
  '.cm-lp-block': { position: 'relative' },
  // The cell's editor takes on the look of the cell around it, so nothing moves.
  [cellRoot]: { height: 'auto', color: 'inherit', background: 'transparent', fontSize: 'inherit', outline: 'none' },
  [`${cellRoot} .cm-scroller`]: { fontFamily: 'inherit', lineHeight: 'inherit', overflow: 'visible', height: 'auto' },
  [`${cellRoot} .cm-scroller .cm-content`]: {
    fontSize: 'inherit !important', lineHeight: 'inherit !important', maxWidth: 'none !important', minWidth: '2px', minHeight: '0',
    margin: '0 !important', padding: '0 !important', whiteSpace: 'pre-wrap', wordBreak: 'normal', overflowWrap: 'break-word'
  },
  [`${cellRoot} .cm-scroller .cm-content .cm-line`]: { padding: '0' },
  // Popups in a cell are not part of the table: no bold from the header, no breaking inside words.
  '.cm-lp-cell .cm-tooltip': { fontWeight: 'normal', fontSize: '14px', lineHeight: '1.4', textAlign: 'left', wordBreak: 'normal', overflowWrap: 'normal', whiteSpace: 'normal' },
  // The main editor's copy of the selection sits behind the whole table: the cell shows it instead.
  '&:has(.cm-lp-cell) > .cm-scroller > .cm-selectionLayer, &:has(.cm-lp-cell) > .cm-scroller > .cm-selectionRows': { display: 'none' },
  '.cm-lp-block :is(td, th):has(.cm-lp-cell)': { boxShadow: 'inset 0 0 0 1px var(--ac)' },
  '.cm-lp-block :is(td, th)': { scrollMarginTop: '36px' }, // clear of the toolbar
  '.cm-lp-tablerail': { position: 'absolute', left: '0', top: '-30px', bottom: '0', width: 'max-content', zIndex: '6', pointerEvents: 'none' },
  '.cm-lp-tabletools': {
    position: 'sticky', top: '0', pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: '1px', padding: '2px', cursor: 'default',
    background: 'var(--pn)', border: '1px solid var(--bd)', borderRadius: '6px', boxShadow: '0 4px 14px rgba(0,0,0,.25)', userSelect: 'none'
  },
  '.cm-lp-tabletools button': { all: 'unset', boxSizing: 'border-box', display: 'inline-flex', padding: '4px', borderRadius: '4px', color: 'var(--mu)', cursor: 'default' },
  '.cm-lp-tabletools button:hover': { background: 'var(--sel)', color: 'var(--tx)' },
  '.cm-lp-tabletools svg': { width: '15px', height: '15px' },
  // Handles sit on the table's edge; the column's stays in sight while a long table scrolls.
  '.cm-lp-griprail': { position: 'absolute', zIndex: '5', display: 'flex', justifyContent: 'center', pointerEvents: 'none' },
  '.cm-lp-griprail.byrow': { width: '0', alignItems: 'center' },
  '.cm-lp-griprail.bycol': { alignItems: 'flex-end' },
  '.cm-lp-grip': {
    flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '2px', boxSizing: 'border-box', borderRadius: '6px', pointerEvents: 'auto',
    background: 'var(--pn)', border: '1px solid var(--mu)', color: 'var(--mu)', cursor: 'grab', touchAction: 'none', userSelect: 'none'
  },
  '.cm-lp-grip.byrow': { width: '11px', height: '24px', flexDirection: 'column' },
  '.cm-lp-grip.bycol': { width: '24px', height: '11px', position: 'sticky', bottom: '1px' },
  '.cm-lp-grip i': { width: '2px', height: '2px', borderRadius: '1px', background: 'currentColor' },
  '.cm-lp-grip.fixed': { cursor: 'pointer' },
  '.cm-lp-grip:focus-visible, .cm-lp-tabletools button:focus-visible': { outline: '2px solid var(--ac)', outlineOffset: '1px' },
  '.cm-lp-grip:hover': { borderColor: 'var(--ac)', color: 'var(--ac)' },
  '.cm-lp-hint': {
    position: 'absolute', zIndex: '7', width: 'max-content', padding: '4px 9px', borderRadius: '6px', fontSize: '12.5px', lineHeight: '1.5', pointerEvents: 'none',
    background: 'var(--pn)', color: 'var(--tx)', border: '1px solid var(--bd)', boxShadow: '0 4px 14px rgba(0,0,0,.25)'
  },
  '.cm-lp-dragging, .cm-lp-dragging *': { cursor: 'grabbing !important' },
  '.cm-lp-dragging :is(td, th):not(.cm-lp-dragged)': { transition: 'transform .15s' },
  '.cm-lp-dragging .cm-lp-dragged': { position: 'relative', zIndex: '2', background: 'var(--ch)', boxShadow: '0 0 0 1px var(--ac)' },
  '.cm-lp-tabletools .gap': { width: '1px', alignSelf: 'stretch', margin: '3px 3px', background: 'var(--bd)' }
});

/** The editor of the open cell, if there is one. */
export const cellView = (view) => view.plugin(tableEditor)?.cell?.inner || null;

/** Part of Rendered mode. */
export const tableEditing = () => [
  allowed.of(true), sourceAt, tableEditor, belowTable, theme,
  Prec.high(keymap.of([
    { key: 'ArrowDown', run: step(1, false) }, { key: 'ArrowUp', run: step(-1, false) },
    { key: 'ArrowRight', run: step(1, true) }, { key: 'ArrowLeft', run: step(-1, true) }
  ]))
];
