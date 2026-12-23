// Block (column) selection, Kate-style, plus Notepad++-style column tools.
//
//  - Block selection mode (Ctrl+Shift+B, like Kate): plain drag and Shift+arrows
//    make rectangular selections. Outside the mode, Alt+drag / Alt+Shift+arrows do.
//  - Alt+Shift+click: block from the caret to the clicked point.
//  - A dashed border is drawn around a block; drag any edge or corner to resize it.
//  - A block goes where the mouse goes, past the ends of lines too: the empty part counts as spaces.
//  - Drag from inside a block to move it (Ctrl copies). Spaces fill the place it leaves.
//  - Typing, Backspace, Delete and paste apply on every line of the block. A copied block pastes
//    as a block: one row per line, from the caret down.
//  - Column Editor (Alt+C): insert text or a number sequence down a column.
import { ChangeSet, EditorSelection, StateField, StateEffect, Prec, countColumn, findClusterBreak, findColumn } from '@codemirror/state';
import { EditorView, layer } from '@codemirror/view';

// ------------------------------------------------------------------ block mode flag

let blockMode = false;
const modeListeners = new Set();
export const isBlockMode = () => blockMode;
export function setBlockMode(on) {
  blockMode = !!on;
  for (const fn of modeListeners) fn(blockMode);
}
export const onBlockModeChange = (fn) => modeListeners.add(fn);

// Overwrite mode (Insert key), shared by every editor.
let overwrite = false;
const ovrListeners = new Set();
export const isOverwrite = () => overwrite;
export function setOverwrite(on) {
  overwrite = !!on;
  for (const fn of ovrListeners) fn(overwrite);
}
export const onOverwriteChange = (fn) => ovrListeners.add(fn);

// ------------------------------------------------------------------ block state

/**
 * A block: lines top..bottom (1-based), columns left..right. Columns are the ones on screen (a tab
 * counts as several) and may pass the ends of lines, which the editor's own selection can't.
 */
const setBlock = StateEffect.define();

const blockCols = (b) => [Math.min(b.anchorCol, b.headCol), Math.max(b.anchorCol, b.headCol)];
const isRendered = (view) => view.dom.classList.contains('cm-rendered');

/** Where columns l..r are in a line's text, and how many spaces it lacks to reach column l. */
function cells(text, l, r, tab) {
  const from = findColumn(text, l, tab), to = Math.max(from, findColumn(text, r, tab));
  return { from, to, pad: from === text.length ? Math.max(0, l - countColumn(text, tab)) : 0 };
}

function blockSelection(doc, tab, b) {
  const ranges = [];
  for (let n = b.top; n <= b.bottom; n++) {
    const line = doc.line(n);
    ranges.push(EditorSelection.range(line.from + findColumn(line.text, b.anchorCol, tab), line.from + findColumn(line.text, b.headCol, tab)));
  }
  const mainLine = b.headLine ?? b.bottom;
  return EditorSelection.create(ranges, Math.max(0, Math.min(ranges.length - 1, mainLine - b.top)));
}

const sameRanges = (a, b) => a.ranges.length === b.ranges.length && a.ranges.every((r, i) => r.anchor === b.ranges[i].anchor && r.head === b.ranges[i].head);

/** Works out the block from a multi-line rectangular selection, or null. */
function deriveBlock(state) {
  const rs = [...state.selection.ranges].sort((x, y) => x.from - y.from);
  if (rs.length < 2) return null;
  const doc = state.doc, tab = state.tabSize;
  const first = doc.lineAt(rs[0].from).number;
  let anchorCol = 0, headCol = 0, sameCol = true;
  for (let i = 0; i < rs.length; i++) {
    const line = doc.lineAt(rs[i].from);
    if (line.number !== first + i || rs[i].to > line.to) return null;
    const a = countColumn(line.text, tab, rs[i].anchor - line.from);
    if (i && a !== anchorCol) sameCol = false;
    anchorCol = Math.max(anchorCol, a);
    headCol = Math.max(headCol, countColumn(line.text, tab, rs[i].head - line.from));
  }
  // Carets at the ends of lines of different lengths are just carets.
  if (anchorCol === headCol && !sameCol) return null;
  const b = { top: first, bottom: first + rs.length - 1, anchorCol, headCol, derived: true };
  b.headLine = doc.lineAt(state.selection.main.head).number;
  return sameRanges(blockSelection(doc, tab, b), EditorSelection.create(rs)) ? b : null;
}

export const blockField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setBlock)) return e.value;
    if (tr.selection || tr.docChanged) return deriveBlock(tr.state);
    return value;
  }
});

/** The column of the block's caret for the status bar, counted from 1: it can be past the line's end. */
export function blockColumn(state) {
  const b = state.field(blockField, false);
  return b && !b.derived ? b.headCol + 1 : null;
}

/** The selected block's text, a string for each line, or null when no block with width is selected. */
export const blockText = (state) => (blockHasWidth(state) ? blockRows(state, state.field(blockField)) : null);

/** How many columns the selected block is wide. */
export function blockWidth(state) {
  const [l, r] = blockCols(state.field(blockField));
  return r - l;
}

function applyBlock(view, b, userEvent = 'select', scrollIntoView = true) {
  const { doc, tabSize } = view.state;
  // One caret inside a line's text needs no block.
  const plain = b.top === b.bottom && b.anchorCol === b.headCol && b.headCol <= countColumn(doc.line(b.top).text, tabSize);
  view.dispatch({ selection: blockSelection(doc, tabSize, b), effects: setBlock.of(plain ? null : b), scrollIntoView, userEvent });
}

function currentBlock(state) {
  const b = state.field(blockField, false);
  if (b) return { ...b, derived: false };
  const r = state.selection.main;
  const a = state.doc.lineAt(r.anchor), h = state.doc.lineAt(r.head);
  // Start a block from the caret (or the main selection's ends).
  return { top: Math.min(a.number, h.number), bottom: Math.max(a.number, h.number), anchorCol: countColumn(a.text, state.tabSize, r.anchor - a.from), headCol: countColumn(h.text, state.tabSize, r.head - h.from), headLine: h.number, anchorLine: a.number };
}
const anchorLineOf = (b) => b.anchorLine ?? (b.headLine === b.top ? b.bottom : b.top);

/** The block between two corners, each { line, col }. */
const blockBetween = (a, h) => ({ top: Math.min(a.line, h.line), bottom: Math.max(a.line, h.line), anchorCol: a.col, headCol: h.col, anchorLine: a.line, headLine: h.line });

/** Grow/shrink the block by moving its "head" corner. */
function moveBlock(dLine, dCol) {
  return (view) => {
    const st = view.state;
    const b = currentBlock(st);
    const anchorLine = anchorLineOf(b);
    let headLine = (b.headLine ?? b.bottom) + dLine;
    headLine = Math.max(1, Math.min(st.doc.lines, headLine));
    const headCol = Math.max(0, b.headCol + dCol);
    applyBlock(view, blockBetween({ line: anchorLine, col: b.anchorCol }, { line: headLine, col: headCol }));
    return true;
  };
}
const whenBlockMode = (cmd) => (view) => (blockMode ? cmd(view) : false);

export const columnKeys = [
  { key: 'Alt-Shift-ArrowUp', run: moveBlock(-1, 0), preventDefault: true },
  { key: 'Alt-Shift-ArrowDown', run: moveBlock(1, 0), preventDefault: true },
  { key: 'Alt-Shift-ArrowLeft', run: moveBlock(0, -1), preventDefault: true },
  { key: 'Alt-Shift-ArrowRight', run: moveBlock(0, 1), preventDefault: true },
  // In block selection mode, plain Shift+arrows make blocks too (as in Kate).
  { key: 'Shift-ArrowUp', run: whenBlockMode(moveBlock(-1, 0)) },
  { key: 'Shift-ArrowDown', run: whenBlockMode(moveBlock(1, 0)) },
  { key: 'Shift-ArrowLeft', run: whenBlockMode(moveBlock(0, -1)) },
  { key: 'Shift-ArrowRight', run: whenBlockMode(moveBlock(0, 1)) }
];

// ------------------------------------------------------------------ geometry helpers

function lineStartX(view) {
  const c = view.coordsAtPos(view.lineBlockAt(view.viewport.from).from) || view.coordsAtPos(view.state.selection.main.head);
  if (c) return c.left;
  const r = view.contentDOM.getBoundingClientRect();
  return r.left + parseFloat(getComputedStyle(view.contentDOM).paddingLeft || '0');
}
const lineAtY = (view, y) => view.state.doc.lineAt(view.lineBlockAtHeight(y - view.documentTop).from);
const wraps = (view, block) => block.height > view.defaultLineHeight * 1.6;

/** The line and column at a point, past the end of the line too, and with `beyond` below the last line. */
function pointAt(view, e, beyond = false) {
  const st = view.state, tab = st.tabSize, x = e.clientX;
  const line = lineAtY(view, e.clientY), block = view.lineBlockAt(line.from);
  let number = line.number;
  if (beyond && number === st.doc.lines) {
    const below = e.clientY - view.documentTop - block.bottom;
    if (below > 0) number += Math.ceil(below / view.defaultLineHeight);
  }
  // A wrapped line has the columns it would have without wrapping: on its later rows, the pointer
  // is still at the column it's at on the first.
  const byWidth = Math.max(0, Math.round((x - lineStartX(view)) / view.defaultCharacterWidth));
  if (number > line.number || (/^[\t -~\u00a0-\u024f]*$/.test(line.text))) return { line: number, col: byWidth };
  // Characters of other widths: go by the one under the pointer, on the line's first row.
  const y = view.documentTop + block.top + view.defaultLineHeight / 2;
  const pos = Math.max(line.from, Math.min(line.to, view.posAtCoords({ x, y }, false)));
  let col = countColumn(line.text, tab, pos - line.from);
  const end = view.coordsAtPos(pos, -1);
  if (end && (pos === line.to || view.coordsAtPos(pos, 1)?.top > end.top + 2)) col += Math.max(0, Math.round((x - end.right) / view.defaultCharacterWidth));
  return { line: number, col };
}

// ------------------------------------------------------------------ mouse: select and move

/** Follows the mouse until the button is let go, scrolling when it's held at the editor's edge. */
function followMouse(view, onMove, onEnd) {
  let last = null;
  const timer = setInterval(() => {
    if (!last) return;
    const el = view.scrollDOM, r = el.getBoundingClientRect(), before = [el.scrollLeft, el.scrollTop];
    const step = (low, high) => (low > 0 ? -8 - low / 3 : high > 0 ? 8 + high / 3 : 0);
    el.scrollLeft += step(r.left + 4 - last.clientX, last.clientX - r.right + 4);
    el.scrollTop += step(r.top + 4 - last.clientY, last.clientY - r.bottom + 4);
    if (el.scrollLeft !== before[0] || el.scrollTop !== before[1]) onMove(last);
  }, 50);
  const move = (e) => { if (!(e.buttons & 1)) { end(e); return; } last = e; onMove(e); };
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(null); } };
  const end = (e) => {
    clearInterval(timer);
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', end);
    window.removeEventListener('keydown', key, true);
    onEnd(e);
    view.focus();
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', end);
  window.addEventListener('keydown', key, true);
}

function startSelect(view, anchor, e) {
  const to = (ev) => applyBlock(view, blockBetween(anchor, pointAt(view, ev)), 'select.pointer', false);
  view.focus();
  to(e);
  followMouse(view, to, () => {});
}

/** The block being dragged, as it would land: { top, col, rows, width }. */
const setGhost = StateEffect.define();
const ghostField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    return tr.docChanged ? null : value;
  }
});

function startMove(view, b, e) {
  const grab = pointAt(view, e), [l, r] = blockCols(b), doc = view.state.doc;
  const rows = blockRows(view.state, b);
  let target = null;
  view.focus();
  followMouse(view, (ev) => {
    if (!target && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
    const p = pointAt(view, ev, true);
    target = { top: Math.max(1, p.line - (grab.line - b.top)), col: Math.max(0, p.col - (grab.col - l)) };
    view.dispatch({ effects: setGhost.of({ ...target, rows, width: r - l }) });
  }, (ev) => {
    view.dispatch({ effects: setGhost.of(null) });
    if (!ev || view.state.doc !== doc) return; // cancelled, or the note changed underneath
    if (target) dropBlock(view, b, target, ev.ctrlKey);
    else applyBlock(view, blockBetween(grab, grab), 'select.pointer', false); // just a click
  });
}

/** The block that has the pointer inside it and can be dragged, or null. */
function blockUnder(view, e) {
  const b = view.state.field(blockField, false);
  if (!b || isRendered(view) || view.state.readOnly || e.altKey || e.shiftKey) return null;
  const [l, r] = blockCols(b);
  if (l === r) return null;
  const top = view.lineBlockAt(view.state.doc.line(b.top).from).top, bottom = view.lineBlockAt(view.state.doc.line(b.bottom).from).bottom;
  const y = e.clientY - view.documentTop;
  if (y < top || y > bottom) return null;
  const x = (e.clientX - lineStartX(view)) / view.defaultCharacterWidth;
  return x >= l && x <= r ? b : null;
}

const blockMouse = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0) return false;
    // Alt+Shift+click, or Shift+click in block mode: from the caret to the clicked spot.
    if (e.shiftKey && !e.ctrlKey && (e.altKey || (blockMode && !isRendered(view)))) {
      const b = currentBlock(view.state);
      startSelect(view, { line: anchorLineOf(b), col: b.anchorCol }, e);
      return true;
    }
    const b = blockUnder(view, e);
    if (b) { startMove(view, b, e); return true; }
    // With Ctrl (adds to the selection) and in Rendered mode, CodeMirror's own rectangle is used.
    if (isRendered(view) || e.ctrlKey || e.metaKey || !(e.altKey || blockMode)) return false;
    startSelect(view, pointAt(view, e), e);
    return true;
  },
  mousemove(e, view) {
    if (e.buttons) return false;
    const cursor = blockUnder(view, e) ? 'move' : '', style = view.contentDOM.style;
    if (cursor || style.cursor === 'move') style.cursor = cursor;
    return false;
  }
});

// ------------------------------------------------------------------ resizable border

const DIRS = ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'];

class BlockBox {
  constructor(view, left, top, width, height) { this.view = view; this.left = left; this.top = top; this.width = width; this.height = height; }
  eq(o) { return o instanceof BlockBox && o.left === this.left && o.top === this.top && o.width === this.width && o.height === this.height; }
  draw() {
    const d = document.createElement('div');
    d.className = 'cm-blockBox';
    for (const dir of DIRS) {
      const h = document.createElement('div');
      h.className = 'cm-bh cm-bh-' + dir;
      h.addEventListener('mousedown', (e) => startResize(this.view, dir, e));
      d.appendChild(h);
    }
    this.place(d);
    return d;
  }
  // CodeMirror offers any marker's element for reuse, so check it was one of these.
  update(dom, old) { if (!(old instanceof BlockBox)) return false; this.place(dom); return true; }
  place(d) {
    d.style.left = this.left + 'px';
    d.style.top = this.top + 'px';
    d.style.width = Math.max(2, this.width) + 'px';
    d.style.height = this.height + 'px';
  }
}

/** A plain rectangle: the block's fill, or a caret. */
class BlockRect {
  constructor(cls, left, top, height, width) { this.cls = cls; this.left = left; this.top = top; this.height = height; this.width = width; }
  eq(o) { return o instanceof BlockRect && o.cls === this.cls && o.left === this.left && o.top === this.top && o.height === this.height && o.width === this.width; }
  draw() { const d = document.createElement('div'); this.update(d, this); return d; }
  update(d, old) { if (!(old instanceof BlockRect)) return false; d.className = this.cls; Object.assign(d.style, { left: this.left + 'px', top: this.top + 'px', height: this.height + 'px', width: this.width + 'px' }); return true; }
}

/** The dragged block's text, where it would land. */
class BlockGhost {
  constructor(view, ghost, left, top) { this.view = view; this.ghost = ghost; this.left = left; this.top = top; }
  eq(o) { return o instanceof BlockGhost && o.left === this.left && o.top === this.top && o.ghost.rows === this.ghost.rows; }
  draw() {
    const d = document.createElement('div'), font = getComputedStyle(this.view.contentDOM);
    d.className = 'cm-blockGhost';
    d.textContent = this.ghost.rows.join('\n');
    Object.assign(d.style, {
      fontFamily: font.fontFamily, fontSize: font.fontSize, tabSize: this.view.state.tabSize, lineHeight: this.view.defaultLineHeight + 'px',
      width: this.ghost.width * this.view.defaultCharacterWidth + 'px'
    });
    this.update(d, this);
    return d;
  }
  update(d, old) {
    if (!(old instanceof BlockGhost) || old.ghost.rows !== this.ghost.rows) return false;
    d.style.left = this.left + 'px'; d.style.top = this.top + 'px';
    return true;
  }
}

function startResize(view, dir, e) {
  // A right-click on the border is meant for the text under it, whose menu has Paste.
  if (e.button === 2) {
    const box = e.currentTarget.parentElement;
    e.preventDefault();
    box.classList.add('cm-bh-off');
    setTimeout(() => box.classList.remove('cm-bh-off'), 1000);
  }
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const b0 = view.state.field(blockField, false);
  if (!b0) return;
  let { top, bottom } = b0;
  let left = Math.min(b0.anchorCol, b0.headCol), right = Math.max(b0.anchorCol, b0.headCol);
  const move = (ev) => {
    const { line, col } = pointAt(view, ev);
    if (dir.includes('n')) top = line;
    if (dir.includes('s')) bottom = line;
    if (dir.includes('w')) left = col;
    if (dir.includes('e')) right = col;
    const t = Math.min(top, bottom), bt = Math.max(top, bottom);
    const l = Math.min(left, right), r = Math.max(left, right);
    applyBlock(view, { top: t, bottom: bt, anchorCol: l, headCol: r, anchorLine: t, headLine: bt }, 'select.pointer', false);
  };
  followMouse(view, move, () => {});
}

/**
 * Whether the block's fill covers a line. On a wrapped line it covers the first row; when the block's
 * columns go on to the next row, the selected text is drawn instead (selection.js).
 */
export function blockFills(view, number, block) {
  const b = view.state.field(blockField, false);
  if (!b || isRendered(view) || number < b.top || number > b.bottom) return false;
  if (!wraps(view, block)) return true;
  const line = view.state.doc.line(number), r = blockCols(b)[1];
  const end = view.coordsAtPos(line.from + findColumn(line.text, r, view.state.tabSize), -1);
  return !!end && end.top < view.documentTop + block.top + view.defaultLineHeight * 0.9;
}
/** The bottom of a line's first row. */
const rowBottom = (view, block) => (wraps(view, block) ? block.top + view.defaultLineHeight : block.bottom);

const redraw = (u) => u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged || u.transactions.length > 0;

/** Turns columns and heights in the document into places in a layer. */
function places(view) {
  const rect = view.scrollDOM.getBoundingClientRect();
  const x0 = lineStartX(view) - rect.left + view.scrollDOM.scrollLeft * view.scaleX;
  const y0 = view.documentTop - rect.top + view.scrollDOM.scrollTop * view.scaleY;
  return { x: (col) => Math.round(x0 + col * view.defaultCharacterWidth), y: (h) => Math.round(y0 + h) };
}

/** Under the text: the whole block is filled, past the ends of lines too. */
const fillLayer = layer({
  above: false,
  class: 'cm-blockFill',
  update: redraw,
  markers(view) {
    const b = view.state.field(blockField, false);
    if (!b || isRendered(view)) return [];
    const [l, r] = blockCols(b);
    if (l === r) return [];
    const at = places(view), doc = view.state.doc, runs = [];
    const first = Math.max(b.top, doc.lineAt(view.viewport.from).number), last = Math.min(b.bottom, doc.lineAt(view.viewport.to).number);
    for (let n = first; n <= last; n++) {
      const from = doc.line(n).from, block = view.lineBlockAt(from);
      if (block.from !== from || !blockFills(view, n, block)) continue;
      const run = runs.at(-1);
      const bottom = rowBottom(view, block);
      if (run && Math.abs(run.bottom - block.top) < 1) run.bottom = bottom;
      else runs.push({ top: block.top, bottom });
    }
    return runs.map((q) => new BlockRect('cm-selectionBackground', at.x(l), at.y(q.top), at.y(q.bottom) - at.y(q.top), at.x(r) - at.x(l)));
  }
});

const blockLayer = layer({
  above: true,
  class: 'cm-blockLayer',
  update: redraw,
  markers(view) {
    const b = view.state.field(blockField, false);
    if (!b || isRendered(view)) return [];
    const doc = view.state.doc, at = places(view), out = [];
    const spot = (n) => view.lineBlockAt(doc.line(n).from);
    const [l, r] = blockCols(b);
    const top = at.y(spot(b.top).top), height = at.y(spot(b.bottom).bottom) - top;
    // A lone caret past the end of its line has no border.
    if (l !== r || b.top !== b.bottom) out.push(new BlockBox(view, at.x(l), top, at.x(r) - at.x(l), height));
    if (overwrite && r > l) out.push(new BlockRect('cm-blockCaret', at.x(blockCur(b)), top, height, Math.max(2, Math.round(view.defaultCharacterWidth))));
    else if (l === r) out.push(new BlockRect('cm-blockBar', at.x(l), top, height, 2));
    else { const h = spot(b.headLine ?? b.bottom); out.push(new BlockRect('cm-blockBar', at.x(b.headCol), at.y(h.top), at.y(rowBottom(view, h)) - at.y(h.top), 2)); }
    const ghost = view.state.field(ghostField, false);
    if (ghost) {
      const over = ghost.top - doc.lines;
      out.push(new BlockGhost(view, ghost, at.x(ghost.col), at.y(over > 0 ? spot(doc.lines).bottom + (over - 1) * view.defaultLineHeight : spot(ghost.top).top)));
    }
    return out;
  }
});

const blockTheme = EditorView.baseTheme({
  '.cm-blockLayer': { pointerEvents: 'none', zIndex: '3' },
  '.cm-blockCaret': { position: 'absolute', background: 'var(--ac)', opacity: '0.45', pointerEvents: 'none' },
  // The editor's own carets can't stand past the end of a line, so a block draws its own.
  '&.cm-blockOn:not(.cm-rendered) .cm-cursor, &.cm-blockOvr .cm-cursor': { display: 'none !important' },
  '.cm-blockBar': { position: 'absolute', background: 'var(--ac)', pointerEvents: 'none', animation: 'cm-blockBlink 1.2s steps(1) infinite' },
  '&:not(.cm-focused) .cm-blockBar': { display: 'none' },
  '@keyframes cm-blockBlink': { '50%': { opacity: '0' } },
  '.cm-blockGhost': { position: 'absolute', whiteSpace: 'pre', color: 'var(--tx)', background: 'var(--bg)', outline: '1px solid var(--ac)', opacity: '0.85', pointerEvents: 'none' },
  '.cm-blockFill .cm-selectionBackground': { position: 'absolute' },
  '.cm-bh-off .cm-bh': { pointerEvents: 'none' },
  '.cm-blockBox': { position: 'absolute', border: '1px dashed var(--ac)', boxSizing: 'border-box', borderRadius: '2px' },
  '.cm-bh': { position: 'absolute', pointerEvents: 'auto' },
  '.cm-bh-n, .cm-bh-s': { left: '6px', right: '6px', height: '8px', cursor: 'ns-resize' },
  '.cm-bh-n': { top: '-5px' }, '.cm-bh-s': { bottom: '-5px' },
  '.cm-bh-e, .cm-bh-w': { top: '6px', bottom: '6px', width: '8px', cursor: 'ew-resize' },
  '.cm-bh-e': { right: '-5px' }, '.cm-bh-w': { left: '-5px' },
  '.cm-bh-nw, .cm-bh-ne, .cm-bh-sw, .cm-bh-se': { width: '9px', height: '9px', background: 'var(--ac)', borderRadius: '2px' },
  '.cm-bh-nw': { top: '-5px', left: '-5px', cursor: 'nwse-resize' }, '.cm-bh-se': { bottom: '-5px', right: '-5px', cursor: 'nwse-resize' },
  '.cm-bh-ne': { top: '-5px', right: '-5px', cursor: 'nesw-resize' }, '.cm-bh-sw': { bottom: '-5px', left: '-5px', cursor: 'nesw-resize' }
});

// ------------------------------------------------------------------ typing into a block

/**
 * Puts text on every line of the block, at its left column. Lines shorter than that column
 * are padded with spaces first, so the text lines up (Kate does this).
 * A block with width is replaced; in overwrite mode a zero-width block overwrites.
 */
function typeIntoBlock(view, b, text, userEvent) {
  const { doc, tabSize: tab } = view.state;
  const [l, r] = blockCols(b), width = countColumn(text, tab);
  const changes = [];
  for (let n = b.top; n <= b.bottom; n++) {
    const line = doc.line(n), c = cells(line.text, l, overwrite && r === l ? l + width : r, tab);
    changes.push({ from: line.from + c.from, to: line.from + c.to, insert: ' '.repeat(c.pad) + text });
  }
  finishBlock(view, ChangeSet.of(changes, doc.length), { ...b, anchorCol: l + width, headCol: l + width }, userEvent);
  return true;
}

/** Makes a change that leaves the block `nb` selected (null when it's just a caret in the text). */
function finishBlock(view, changes, nb, userEvent) {
  const doc = changes.apply(view.state.doc), tab = view.state.tabSize;
  const plain = nb.top === nb.bottom && nb.anchorCol === nb.headCol && nb.headCol <= countColumn(doc.line(nb.top).text, tab);
  view.dispatch({ changes, selection: blockSelection(doc, tab, nb), effects: setBlock.of(plain ? null : { ...nb, derived: false }), userEvent, scrollIntoView: true });
}

// ------------------------------------------------------------------ copy, paste, move, delete

/** The block's text, a string for each line, all as wide as the block. */
function blockRows(state, b) {
  const tab = state.tabSize, [l, r] = blockCols(b), rows = [];
  for (let n = b.top; n <= b.bottom; n++) {
    const text = state.doc.line(n).text, c = cells(text, l, r, tab);
    const has = countColumn(text, tab, c.to) - countColumn(text, tab, c.from);
    rows.push(text.slice(c.from, c.to) + ' '.repeat(Math.max(0, r - l - has)));
  }
  return rows;
}

/** Changes that empty the block, either closing the gap or filling it with spaces. */
function clearBlock(doc, tab, b, fill) {
  const [l, r] = blockCols(b), changes = [];
  for (let n = b.top; n <= b.bottom; n++) {
    const line = doc.line(n), c = cells(line.text, l, r, tab);
    if (c.from === c.to) continue;
    const width = countColumn(line.text, tab, c.to) - countColumn(line.text, tab, c.from);
    changes.push({ from: line.from + c.from, to: line.from + c.to, insert: fill ? ' '.repeat(width) : '' });
  }
  return ChangeSet.of(changes, doc.length);
}

/**
 * Changes that put rows in the text from line `top` down, at column `col`. What's there moves right,
 * unless `over`: then it's replaced. Lines are padded, and added at the end of the note, as needed.
 */
function placeRows(doc, tab, top, col, rows, width, over) {
  const changes = [];
  let extra = '';
  for (let n = doc.lines + 1; n < top; n++) extra += '\n';
  rows.forEach((row, i) => {
    if (top + i > doc.lines) { extra += '\n' + ' '.repeat(col) + row; return; }
    const line = doc.line(top + i), c = cells(line.text, col, over ? col + width : col, tab);
    // Text after a short row stays lined up with the other lines.
    const pad = c.to < line.length ? Math.max(0, width - countColumn(row, tab)) : 0;
    changes.push({ from: line.from + c.from, to: line.from + c.to, insert: ' '.repeat(c.pad) + row + ' '.repeat(pad) });
  });
  if (extra) changes.push({ from: doc.length, insert: extra });
  return ChangeSet.of(changes, doc.length);
}

/** Moves (or copies) the block. Dropped on blank space it takes that space; on text, the text makes room. */
function dropBlock(view, b, { top, col }, copy) {
  const { doc, tabSize: tab } = view.state, [l, r] = blockCols(b), width = r - l;
  if (!copy && top === b.top && col === l) return;
  const rows = blockRows(view.state, b);
  const hole = copy ? ChangeSet.empty(doc.length) : clearBlock(doc, tab, b, true);
  const mid = hole.apply(doc);
  const blank = rows.every((_, i) => {
    if (top + i > mid.lines) return true;
    const text = mid.line(top + i).text, c = cells(text, col, col + width, tab);
    return /^ *$/.test(text.slice(c.from, c.to));
  });
  const changes = hole.compose(placeRows(mid, tab, top, col, rows, width, blank || overwrite));
  finishBlock(view, changes, blockBetween({ line: top, col }, { line: top + rows.length - 1, col: col + width }), copy ? 'input.drop' : 'move.drop');
}

// The last block copied: the clipboard only holds its text, so this is how a paste knows it was one.
let copied = null;

/** The text to copy for a block with width, or null when the editor's own copy will do. */
export function copyBlock(view) {
  const b = view.state.field(blockField, false);
  if (!b || b.derived || b.anchorCol === b.headCol) return null;
  copied = blockRows(view.state, b).join('\n');
  return copied;
}

/** Takes the block's text out and closes the gap. */
export function deleteBlock(view, userEvent = 'delete.cut') {
  const b = view.state.field(blockField, false);
  if (!b || view.state.readOnly) return;
  const [l] = blockCols(b);
  finishBlock(view, clearBlock(view.state.doc, view.state.tabSize, b, false), { ...b, anchorCol: l, headCol: l }, userEvent);
}

/**
 * Pastes into a block, or as a block when that's what was copied (in block mode, always). One line
 * of text goes on every line of the block. False when it should be pasted the ordinary way.
 */
export function pasteBlock(view, text) {
  const st = view.state, { doc, tabSize: tab } = st, b = st.field(blockField, false);
  text = text.replace(/\r\n?/g, '\n');
  if (!text || st.readOnly) return false;
  const rows = text.replace(/\n$/, '').split('\n');
  if (rows.length === 1) return b ? typeIntoBlock(view, b, rows[0], 'input.paste') : false;
  const asBlock = blockMode || text === copied;
  if (!(b ? asBlock || rows.length === b.bottom - b.top + 1 : asBlock && st.selection.ranges.length === 1)) return false;
  const width = Math.max(...rows.map((r) => countColumn(r, tab)));
  let top, col, hole, over = false;
  if (b) {
    const [l, r] = blockCols(b);
    [top, col, over] = [b.top, l, overwrite && l === r];
    hole = clearBlock(doc, tab, b, false);
  } else {
    const { from, to } = st.selection.main, line = doc.lineAt(from);
    [top, col, over] = [line.number, countColumn(line.text, tab, from - line.from), overwrite && from === to];
    hole = ChangeSet.of(from < to ? [{ from, to }] : [], doc.length);
  }
  const changes = hole.compose(placeRows(hole.apply(doc), tab, top, col, rows, width, over));
  const last = { line: top + rows.length - 1, col: col + width };
  // In a block, the carets stay on every pasted line; otherwise there's one, at the end.
  finishBlock(view, changes, blockBetween(b || blockMode ? { line: top, col: last.col } : last, last), 'input.paste');
  return true;
}

/** Backspace and Delete: the block's text, or a character beside a block with no width. */
function deleteInBlock(dir) {
  return (view) => {
    const st = view.state, b = st.field(blockField, false);
    if (!b || st.readOnly) return false;
    if (b.anchorCol !== b.headCol) { deleteBlock(view, 'delete.selection'); return true; }
    const changes = [], col = b.headCol;
    let left = dir < 0 ? Math.max(0, col - 1) : col;
    for (let n = b.top; n <= b.bottom; n++) {
      const line = st.doc.line(n), c = cells(line.text, col, col, st.tabSize);
      if (c.pad) continue;
      const to = findClusterBreak(line.text, c.from, dir > 0);
      if (to === c.from) continue;
      if (dir < 0) left = Math.min(left, countColumn(line.text, st.tabSize, to));
      changes.push({ from: line.from + Math.min(c.from, to), to: line.from + Math.max(c.from, to) });
    }
    finishBlock(view, ChangeSet.of(changes, st.doc.length), { ...b, anchorCol: left, headCol: left }, dir < 0 ? 'delete.backward' : 'delete.forward');
    return true;
  };
}

/** Arrow keys for a lone caret past the end of its line. */
function moveCaret(dLine, dCol) {
  return (view) => {
    const b = view.state.field(blockField, false);
    if (!b || b.top !== b.bottom || b.anchorCol !== b.headCol || isRendered(view)) return false;
    const p = { line: Math.max(1, Math.min(view.state.doc.lines, b.top + dLine)), col: Math.max(0, b.headCol + dCol) };
    applyBlock(view, blockBetween(p, p));
    return true;
  };
}

/** Escape, for a block with none of the note's text in it (the editor sees nothing to deselect). */
function leaveBlock(view) {
  const sel = view.state.selection;
  if (!view.state.field(blockField, false) || !sel.ranges.every((r) => r.empty)) return false;
  view.dispatch({ selection: { anchor: sel.main.head }, effects: setBlock.of(null) });
  return true;
}

/** Overwrite for ordinary carets: typed characters replace the ones after the caret. */
function overwriteInput(view, text) {
  const st = view.state;
  if (!st.selection.ranges.every((r) => r.empty)) return false;
  view.dispatch(st.changeByRange((r) => {
    const line = st.doc.lineAt(r.head);
    const to = Math.min(r.head + text.length, line.to);
    return { changes: { from: r.head, to, insert: text }, range: EditorSelection.cursor(r.head + text.length) };
  }), { userEvent: 'input.type', scrollIntoView: true });
  return true;
}

/** Whether a block with width is selected, even if it's all past the ends of lines. */
export const blockHasWidth = (state) => { const b = state.field(blockField, false); return !!b && !b.derived && b.anchorCol !== b.headCol; };
function clipBlock(e, view, cut) {
  if (!e.clipboardData) return false;
  const text = copyBlock(view);
  if (text === null) return false;
  e.preventDefault();
  e.clipboardData.setData('text/plain', text.replace(/\n/g, view.state.lineBreak));
  if (cut) deleteBlock(view);
  return true;
}

const blockInput = Prec.high([
  EditorView.inputHandler.of((view, from, to, text) => {
    if (view.composing || view.state.readOnly || text.includes('\n')) return false;
    const b = view.state.field(blockField, false);
    if (b && overwrite && b.anchorCol !== b.headCol) return overwriteInBlock(view, b, text);
    if (b) return typeIntoBlock(view, b, text, 'input.type');
    if (overwrite) return overwriteInput(view, text);
    return false;
  }),
  EditorView.domEventHandlers({
    paste(e, view) {
      if (!pasteBlock(view, e.clipboardData?.getData('text/plain') || '')) return false;
      e.preventDefault();
      return true;
    },
    copy: (e, view) => clipBlock(e, view, false),
    cut: (e, view) => clipBlock(e, view, true),
    // Past the ends of lines the page itself has nothing selected: this keeps Copy and Cut available.
    beforecopy: (e, view) => blockHasWidth(view.state),
    beforecut: (e, view) => blockHasWidth(view.state)
  })
]);

// ------------------------------------------------------------------ overwrite inside a block
//
// With overwrite on and a block that has width, the block works like a fixed field:
// a caret starts at its left edge, typing overwrites the characters inside it on every
// line, and input stops at the right edge. Left/Right move the caret inside the block and
// Backspace deletes back to the left edge.

const ovrBlock = (state) => {
  const b = state.field(blockField, false);
  return overwrite && b && b.anchorCol !== b.headCol ? b : null;
};
const blockCur = (b) => Math.max(blockCols(b)[0], Math.min(blockCols(b)[1], b.cur ?? blockCols(b)[0]));

function overwriteInBlock(view, b, text) {
  const { doc, tabSize: tab } = view.state;
  const [, r] = blockCols(b);
  const cur = blockCur(b);
  const t = text.slice(0, Math.max(0, r - cur));
  if (!t) return true; // at the right edge: input stops
  const changes = [];
  for (let n = b.top; n <= b.bottom; n++) {
    const line = doc.line(n), c = cells(line.text, cur, cur + t.length, tab);
    changes.push({ from: line.from + c.from, to: line.from + c.to, insert: ' '.repeat(c.pad) + t });
  }
  finishBlock(view, ChangeSet.of(changes, doc.length), { ...b, cur: cur + t.length }, 'input.type');
  return true;
}

function blockBackspace(view) {
  const b = ovrBlock(view.state);
  if (!b) return false;
  const [l] = blockCols(b);
  const cur = blockCur(b);
  if (cur <= l) return true;
  const { doc, tabSize: tab } = view.state;
  const changes = clearBlock(doc, tab, { ...b, anchorCol: cur - 1, headCol: cur }, false);
  finishBlock(view, changes, { ...b, cur: cur - 1 }, 'delete.backward');
  return true;
}

function blockCaretMove(d) {
  return (view) => {
    const b = ovrBlock(view.state);
    if (!b) return false;
    const [l, r] = blockCols(b);
    const cur = Math.max(l, Math.min(r, blockCur(b) + d));
    view.dispatch({ effects: setBlock.of({ ...b, cur }) });
    return true;
  };
}

const toggleOverwrite = () => { setOverwrite(!overwrite); return true; };
export const overwriteKeys = [
  { key: 'Insert', run: toggleOverwrite, preventDefault: true },
  { key: 'ArrowLeft', run: blockCaretMove(-1) },
  { key: 'ArrowRight', run: blockCaretMove(1) },
  { key: 'Home', run: blockCaretMove(-1e6) },
  { key: 'End', run: blockCaretMove(1e6) },
  { key: 'Backspace', run: blockBackspace },
  { key: 'Backspace', run: deleteInBlock(-1) },
  { key: 'Delete', run: deleteInBlock(1) },
  { key: 'ArrowLeft', run: moveCaret(0, -1) },
  { key: 'ArrowRight', run: moveCaret(0, 1) },
  { key: 'ArrowUp', run: moveCaret(-1, 0) },
  { key: 'ArrowDown', run: moveCaret(1, 0) },
  { key: 'Escape', run: leaveBlock }
];

/** A block draws its own caret, so the normal ones are hidden. */
const caretClass = EditorView.editorAttributes.of((view) => {
  if (!view.state.field(blockField, false)) return null;
  return { class: ovrBlock(view.state) ? 'cm-blockOn cm-blockOvr' : 'cm-blockOn' };
});

/** Everything block selection needs, for every editor. */
export const blockSelectionSupport = [blockField, ghostField, fillLayer, blockLayer, blockTheme, blockMouse, blockInput, caretClass];

// ------------------------------------------------------------------ Column Editor

function formatNumber(n, base, width, pad) {
  let s = Math.abs(n).toString(base).toUpperCase();
  if (pad === 'zeros') s = s.padStart(width - (n < 0 ? 1 : 0), '0');
  s = (n < 0 ? '-' : '') + s;
  if (pad === 'spaces') s = s.padStart(width, ' ');
  return s;
}

/**
 * Inserts text, or a number sequence, at each caret of a column selection. With a
 * single caret it goes down from the caret's line to the end of the document at that
 * column, like Notepad++ (short lines are padded with spaces).
 */
export function columnInsert(view, opts) {
  const st = view.state;
  let targets; // [{ line, col }]
  const b = st.field(blockField, false);
  if (st.selection.ranges.length > 1) {
    const col = b ? Math.min(b.anchorCol, b.headCol) : null;
    targets = st.selection.ranges.map((r) => {
      const from = Math.min(r.from, r.to);
      const line = st.doc.lineAt(from);
      return { line: line.number, col: col ?? countColumn(line.text, st.tabSize, from - line.from) };
    }).sort((a, c) => a.line - c.line);
  } else {
    const head = st.selection.main.from;
    const first = st.doc.lineAt(head);
    const col = b ? Math.min(b.anchorCol, b.headCol) : countColumn(first.text, st.tabSize, head - first.from);
    targets = [];
    for (let n = first.number; n <= st.doc.lines; n++) targets.push({ line: n, col });
  }
  const texts = [];
  if (opts.kind === 'number') {
    const base = { dec: 10, hex: 16, oct: 8, bin: 2 }[opts.format] || 10;
    const repeat = Math.max(1, opts.repeat | 0);
    const nums = targets.map((_, i) => opts.initial + Math.floor(i / repeat) * opts.increment);
    const width = Math.max(...nums.map((n) => Math.abs(n).toString(base).length + (n < 0 ? 1 : 0)));
    for (const n of nums) texts.push(formatNumber(n, base, width, opts.pad));
  } else {
    for (let i = 0; i < targets.length; i++) texts.push(opts.text);
  }
  const changes = [];
  const ranges = [];
  let shift = 0;
  targets.forEach((t, i) => {
    const line = st.doc.line(t.line);
    const c = cells(line.text, t.col, t.col, st.tabSize), at = line.from + c.from;
    const insert = ' '.repeat(c.pad) + texts[i];
    changes.push({ from: at, insert });
    shift += insert.length;
    ranges.push(at + shift);
  });
  // Carets end up just after each inserted piece, ready for more column typing.
  const sel = EditorSelection.create(ranges.map((p) => EditorSelection.cursor(p)), 0);
  view.dispatch({ changes, selection: sel, userEvent: 'input', scrollIntoView: true });
  view.focus();
}

/** The dialog. `modal` is a small helper from prefs.js. */
export function openColumnEditor(view, modal) {
  const multi = view.state.selection.ranges.length > 1;
  const m = modal(`
    <h2>Column Editor</h2>
    <p class="hint">${multi ? `Inserts at each of the ${view.state.selection.ranges.length} carets in your column selection.`
      : 'No column selection, so this inserts at the caret’s column on every line from here to the end of the file.'}</p>
    <label class="chk"><input type="radio" name="ce-kind" value="text" checked> Text to insert</label>
    <label class="fld"><input id="ce-text" spellcheck="false"></label>
    <label class="chk"><input type="radio" name="ce-kind" value="number"> Number to insert</label>
    <div class="ce-grid">
      <label class="fld"><span>Initial number</span><input id="ce-init" type="number" value="1"></label>
      <label class="fld"><span>Increase by</span><input id="ce-inc" type="number" value="1"></label>
      <label class="fld"><span>Repeat</span><input id="ce-rep" type="number" min="1" value="1"></label>
      <label class="fld"><span>Leading</span><select id="ce-pad"><option value="none">None</option><option value="zeros">Zeros</option><option value="spaces">Spaces</option></select></label>
      <label class="fld"><span>Format</span><select id="ce-fmt"><option value="dec">Decimal</option><option value="hex">Hex</option><option value="oct">Octal</option><option value="bin">Binary</option></select></label>
    </div>
    <div class="modal-actions"><button class="bt" id="ce-cancel">Cancel</button><button class="bt primary" id="ce-ok">Insert</button></div>`);
  const q = (s) => m.el.querySelector(s);
  const setKind = (k) => { m.el.querySelector(`input[name=ce-kind][value=${k}]`).checked = true; };
  q('#ce-text').addEventListener('focus', () => setKind('text'));
  m.el.querySelectorAll('.ce-grid input, .ce-grid select').forEach((e) => e.addEventListener('focus', () => setKind('number')));
  q('#ce-cancel').onclick = m.close;
  const ok = () => {
    const kind = m.el.querySelector('input[name=ce-kind]:checked').value;
    const opts = kind === 'text' ? { kind, text: q('#ce-text').value } : {
      kind, initial: Number(q('#ce-init').value) || 0, increment: Number(q('#ce-inc').value) || 0,
      repeat: Number(q('#ce-rep').value) || 1, pad: q('#ce-pad').value, format: q('#ce-fmt').value
    };
    if (kind === 'text' && !opts.text) return;
    m.close();
    columnInsert(view, opts);
  };
  q('#ce-ok').onclick = ok;
  m.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName !== 'SELECT') { e.preventDefault(); ok(); } });
  setTimeout(() => q('#ce-text').focus(), 0);
}
