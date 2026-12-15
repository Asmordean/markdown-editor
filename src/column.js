// Block (column) selection, Kate-style, plus Notepad++-style column tools.
//
//  - Block selection mode (Ctrl+Shift+B, like Kate): plain drag and Shift+arrows
//    make rectangular selections. Outside the mode, Alt+drag / Alt+Shift+arrows do.
//  - Alt+Shift+click: block from the caret to the clicked point.
//  - A dashed border is drawn around a block; drag any edge or corner to resize it.
//  - Typing, Backspace, Delete and paste apply on every line of the block.
//  - Column Editor (Alt+C): insert text or a number sequence down a column.
import { EditorSelection, StateField, StateEffect, Prec } from '@codemirror/state';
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

/** A block: lines top..bottom (1-based), columns left..right (may pass line ends). */
const setBlock = StateEffect.define();

function blockSelection(state, b) {
  const ranges = [];
  for (let n = b.top; n <= b.bottom; n++) {
    const line = state.doc.line(n);
    const a = line.from + Math.min(b.anchorCol, line.length);
    const h = line.from + Math.min(b.headCol, line.length);
    ranges.push(EditorSelection.range(a, h));
  }
  const mainLine = b.headLine ?? b.bottom;
  return EditorSelection.create(ranges, Math.max(0, Math.min(ranges.length - 1, mainLine - b.top)));
}

const sameRanges = (a, b) => a.ranges.length === b.ranges.length && a.ranges.every((r, i) => r.anchor === b.ranges[i].anchor && r.head === b.ranges[i].head);

/** Works out the block from a multi-line rectangular selection, or null. */
function deriveBlock(state) {
  const rs = [...state.selection.ranges].sort((x, y) => x.from - y.from);
  if (rs.length < 2) return null;
  const doc = state.doc;
  const first = doc.lineAt(rs[0].from).number;
  let anchorCol = 0, headCol = 0;
  for (let i = 0; i < rs.length; i++) {
    const line = doc.lineAt(rs[i].from);
    if (line.number !== first + i || rs[i].to > line.to) return null;
    anchorCol = Math.max(anchorCol, rs[i].anchor - line.from);
    headCol = Math.max(headCol, rs[i].head - line.from);
  }
  const b = { top: first, bottom: first + rs.length - 1, anchorCol, headCol };
  b.headLine = doc.lineAt(state.selection.main.head).number;
  return sameRanges(blockSelection(state, b), EditorSelection.create(rs)) ? b : null;
}

export const blockField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setBlock)) return e.value;
    if (tr.selection || tr.docChanged) return deriveBlock(tr.state);
    return value;
  }
});

function applyBlock(view, b, userEvent = 'select') {
  const sel = blockSelection(view.state, b);
  view.dispatch({ selection: sel, effects: setBlock.of(b), scrollIntoView: true, userEvent });
}

function currentBlock(state) {
  const b = state.field(blockField, false);
  if (b) return { ...b };
  const r = state.selection.main;
  const a = state.doc.lineAt(r.anchor), h = state.doc.lineAt(r.head);
  // Start a block from the caret (or the main selection's ends).
  return { top: Math.min(a.number, h.number), bottom: Math.max(a.number, h.number), anchorCol: r.anchor - a.from, headCol: r.head - h.from, headLine: h.number, anchorLine: a.number };
}

/** Grow/shrink the block by moving its "head" corner. */
function moveBlock(dLine, dCol) {
  return (view) => {
    const st = view.state;
    const b = currentBlock(st);
    const anchorLine = b.anchorLine ?? (b.headLine === b.top ? b.bottom : b.top);
    let headLine = (b.headLine ?? b.bottom) + dLine;
    headLine = Math.max(1, Math.min(st.doc.lines, headLine));
    const headCol = Math.max(0, b.headCol + dCol);
    applyBlock(view, { top: Math.min(anchorLine, headLine), bottom: Math.max(anchorLine, headLine), anchorCol: b.anchorCol, headCol, headLine, anchorLine });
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
const colAtX = (view, x) => Math.max(0, Math.round((x - lineStartX(view)) / view.defaultCharacterWidth));
const lineAtY = (view, y) => view.state.doc.lineAt(view.lineBlockAtHeight(y - view.documentTop).from).number;

/** Alt+Shift+click: block from the caret to the clicked spot (past line ends too). */
export const columnClick = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (!(e.altKey && e.shiftKey) || e.button !== 0) return false;
    const st = view.state;
    const a = st.doc.lineAt(st.selection.main.anchor);
    const headLine = lineAtY(view, e.clientY);
    const b = { anchorLine: a.number, headLine, top: Math.min(a.number, headLine), bottom: Math.max(a.number, headLine), anchorCol: st.selection.main.anchor - a.from, headCol: colAtX(view, e.clientX) };
    applyBlock(view, b, 'select.pointer');
    e.preventDefault();
    return true;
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
  update(dom) { this.place(dom); return true; }
  place(d) {
    d.style.left = this.left + 'px';
    d.style.top = this.top + 'px';
    d.style.width = Math.max(2, this.width) + 'px';
    d.style.height = this.height + 'px';
  }
}

class BlockCaret {
  constructor(left, top, height, width) { this.left = left; this.top = top; this.height = height; this.width = width; }
  eq(o) { return o instanceof BlockCaret && o.left === this.left && o.top === this.top && o.height === this.height; }
  draw() { const d = document.createElement('div'); d.className = 'cm-blockCaret'; this.update(d); return d; }
  update(d) { Object.assign(d.style, { left: this.left + 'px', top: this.top + 'px', height: this.height + 'px', width: this.width + 'px' }); return true; }
}

function startResize(view, dir, e) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const b0 = view.state.field(blockField, false);
  if (!b0) return;
  let { top, bottom } = b0;
  let left = Math.min(b0.anchorCol, b0.headCol), right = Math.max(b0.anchorCol, b0.headCol);
  const move = (ev) => {
    const line = lineAtY(view, ev.clientY), col = colAtX(view, ev.clientX);
    if (dir.includes('n')) top = line;
    if (dir.includes('s')) bottom = line;
    if (dir.includes('w')) left = col;
    if (dir.includes('e')) right = col;
    const t = Math.min(top, bottom), bt = Math.max(top, bottom);
    const l = Math.min(left, right), r = Math.max(left, right);
    applyBlock(view, { top: t, bottom: bt, anchorCol: l, headCol: r, anchorLine: t, headLine: bt }, 'select.pointer');
  };
  const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); view.focus(); };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

const blockLayer = layer({
  above: true,
  class: 'cm-blockLayer',
  update: (u) => u.docChanged || u.selectionSet || u.viewportChanged || u.geometryChanged || u.transactions.some((t) => t.effects.length > 0) || u.transactions.length > 0,
  markers(view) {
    const b = view.state.field(blockField, false);
    if (!b || view.dom.classList.contains('cm-rendered')) return [];
    const doc = view.state.doc;
    const rect = view.scrollDOM.getBoundingClientRect();
    const baseLeft = rect.left - view.scrollDOM.scrollLeft * view.scaleX;
    const baseTop = rect.top - view.scrollDOM.scrollTop * view.scaleY;
    const x0 = lineStartX(view), cw = view.defaultCharacterWidth;
    const l = Math.min(b.anchorCol, b.headCol), r = Math.max(b.anchorCol, b.headCol);
    const topY = view.lineBlockAt(doc.line(b.top).from).top + view.documentTop;
    const botY = view.lineBlockAt(doc.line(b.bottom).from).bottom + view.documentTop;
    const box = new BlockBox(view, Math.round(x0 + l * cw - baseLeft), Math.round(topY - baseTop), Math.round((r - l) * cw), Math.round(botY - topY));
    if (!(overwrite && r > l)) return [box];
    const cur = Math.max(l, Math.min(r, b.cur ?? l));
    return [box, new BlockCaret(Math.round(x0 + cur * cw - baseLeft), Math.round(topY - baseTop), Math.round(botY - topY), Math.max(2, Math.round(cw)))];
  }
});

const blockTheme = EditorView.baseTheme({
  '.cm-blockLayer': { pointerEvents: 'none', zIndex: '3' },
  '.cm-blockCaret': { position: 'absolute', background: 'var(--ac)', opacity: '0.45', pointerEvents: 'none' },
  '&.cm-blockOvr .cm-cursor': { display: 'none' },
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
 * Puts texts[i] on line top+i of the block, at the block's left column. Lines shorter
 * than that column are padded with spaces first, so the text lines up (Kate does this).
 * A block with width is replaced; in overwrite mode a zero-width block overwrites.
 */
function typeIntoBlock(view, b, texts, userEvent) {
  const st = view.state;
  const l = Math.min(b.anchorCol, b.headCol), r = Math.max(b.anchorCol, b.headCol);
  const changes = [];
  for (let n = b.top, i = 0; n <= b.bottom; n++, i++) {
    const line = st.doc.line(n), text = texts[i] ?? texts[0];
    if (line.length < l) { changes.push({ from: line.to, insert: ' '.repeat(l - line.length) + text }); continue; }
    const from = line.from + l;
    let to = line.from + Math.min(r, line.length);
    if (overwrite && r === l) to = Math.min(from + text.length, line.to);
    changes.push({ from, to, insert: text });
  }
  const cs = st.changes(changes);
  const ranges = [];
  for (let n = b.top, i = 0; n <= b.bottom; n++, i++) {
    const text = texts[i] ?? texts[0];
    ranges.push(EditorSelection.cursor(cs.mapPos(st.doc.line(n).from, -1) + l + text.length));
  }
  const col = l + (texts[0] || '').length;
  const nb = { top: b.top, bottom: b.bottom, anchorCol: col, headCol: col, anchorLine: b.anchorLine, headLine: b.headLine };
  const mainIdx = Math.max(0, Math.min(ranges.length - 1, (b.headLine ?? b.bottom) - b.top));
  view.dispatch({ changes: cs, selection: EditorSelection.create(ranges, mainIdx), effects: setBlock.of(nb), userEvent, scrollIntoView: true });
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

const blockInput = Prec.high([
  EditorView.inputHandler.of((view, from, to, text) => {
    if (view.composing || view.state.readOnly || text.includes('\n')) return false;
    const b = view.state.field(blockField, false);
    if (b && overwrite && b.anchorCol !== b.headCol) return overwriteInBlock(view, b, text);
    if (b) return typeIntoBlock(view, b, [text], 'input.type');
    if (overwrite) return overwriteInput(view, text);
    return false;
  }),
  EditorView.domEventHandlers({
    paste(e, view) {
      const b = view.state.field(blockField, false);
      if (!b || view.state.readOnly) return false;
      const text = (e.clipboardData && e.clipboardData.getData('text/plain') || '').replace(/\r\n?/g, '\n');
      if (!text) return false;
      const lines = text.replace(/\n$/, '').split('\n');
      const height = b.bottom - b.top + 1;
      if (lines.length === 1 || lines.length === height) {
        e.preventDefault();
        return typeIntoBlock(view, b, lines.length === 1 ? [lines[0]] : lines, 'input.paste');
      }
      return false;
    }
  })
]);

// ------------------------------------------------------------------ overwrite inside a block
//
// With overwrite on and a block that has width, the block works like a fixed field:
// a caret starts at its left edge, typing overwrites the characters inside it on every
// line, and input stops at the right edge. Left/Right move the caret inside the block and
// Backspace deletes back to the left edge.

const blockCols = (b) => [Math.min(b.anchorCol, b.headCol), Math.max(b.anchorCol, b.headCol)];
const ovrBlock = (state) => {
  const b = state.field(blockField, false);
  return overwrite && b && b.anchorCol !== b.headCol ? b : null;
};
const blockCur = (b) => Math.max(blockCols(b)[0], Math.min(blockCols(b)[1], b.cur ?? blockCols(b)[0]));

function dispatchBlockEdit(view, b, changes, cur, userEvent) {
  const st = view.state;
  const nb = { ...b, cur };
  const after = st.update({ changes }).state;
  view.dispatch({ changes, selection: blockSelection(after, nb), effects: setBlock.of(nb), userEvent, scrollIntoView: true });
}

function overwriteInBlock(view, b, text) {
  const st = view.state;
  const [, r] = blockCols(b);
  const cur = blockCur(b);
  const t = text.slice(0, Math.max(0, r - cur));
  if (!t) return true; // at the right edge: input stops
  const changes = [];
  for (let n = b.top; n <= b.bottom; n++) {
    const line = st.doc.line(n);
    if (line.length < cur) { changes.push({ from: line.to, insert: ' '.repeat(cur - line.length) + t }); continue; }
    const from = line.from + cur;
    changes.push({ from, to: Math.min(from + t.length, line.to), insert: t });
  }
  dispatchBlockEdit(view, b, changes, cur + t.length, 'input.type');
  return true;
}

function blockBackspace(view) {
  const b = ovrBlock(view.state);
  if (!b) return false;
  const [l] = blockCols(b);
  const cur = blockCur(b);
  if (cur <= l) return true;
  const changes = [];
  for (let n = b.top; n <= b.bottom; n++) {
    const line = view.state.doc.line(n);
    if (line.length >= cur) changes.push({ from: line.from + cur - 1, to: line.from + cur });
  }
  dispatchBlockEdit(view, b, changes, cur - 1, 'delete.backward');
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
  { key: 'Backspace', run: blockBackspace }
];

/** While overwriting inside a block, normal carets are hidden; the block draws its own. */
const ovrClass = EditorView.editorAttributes.of((view) => (ovrBlock(view.state) ? { class: 'cm-blockOvr' } : null));

/** Everything block selection needs, for every editor. */
export const blockSelectionSupport = [blockField, blockLayer, blockTheme, blockInput, ovrClass];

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
      return { line: line.number, col: col ?? from - line.from };
    }).sort((a, c) => a.line - c.line);
  } else {
    const head = st.selection.main.from;
    const first = st.doc.lineAt(head);
    const col = head - first.from;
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
    const padNeeded = Math.max(0, t.col - line.length);
    const at = line.from + Math.min(t.col, line.length);
    const insert = ' '.repeat(padNeeded) + texts[i];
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
