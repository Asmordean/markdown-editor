// Notepad++-style column (block) editing on top of CodeMirror's multiple selections.
//
//  - Alt+drag            block selection (CodeMirror's rectangularSelection)
//  - Alt+Shift+click     block from the caret to the clicked point
//  - Alt+Shift+arrows    grow / shrink the block from the keyboard
//  - typing, Backspace, Delete, paste then apply on every line of the block
//  - Column Editor (Alt+C): insert text or a number sequence down a column
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

// The block we last produced, so repeated Alt+Shift+arrow presses keep growing it.
let block = null; // { aLine, aCol, hLine, hCol, sel }

function startBlock(state) {
  const r = state.selection.main;
  const a = state.doc.lineAt(r.anchor), h = state.doc.lineAt(r.head);
  return { aLine: a.number, aCol: r.anchor - a.from, hLine: h.number, hCol: r.head - h.from };
}

function blockSelection(state, b) {
  const ranges = [];
  const top = Math.min(b.aLine, b.hLine), bottom = Math.max(b.aLine, b.hLine);
  for (let n = top; n <= bottom; n++) {
    const line = state.doc.line(n);
    const a = line.from + Math.min(b.aCol, line.length);
    const h = line.from + Math.min(b.hCol, line.length);
    ranges.push(EditorSelection.range(a, h));
  }
  // Keep the caret line as the main range, as Notepad++ does.
  const main = b.hLine - top;
  return EditorSelection.create(ranges, main);
}

function moveBlock(dLine, dCol) {
  return (view) => {
    const st = view.state;
    let b = block && block.sel && block.sel.eq(st.selection) ? block : startBlock(st);
    b = { ...b };
    b.hLine = Math.max(1, Math.min(st.doc.lines, b.hLine + dLine));
    b.hCol = Math.max(0, b.hCol + dCol);
    const sel = blockSelection(st, b);
    b.sel = sel;
    block = b;
    view.dispatch({ selection: sel, scrollIntoView: true, userEvent: 'select' });
    return true;
  };
}

export const columnKeys = [
  { key: 'Alt-Shift-ArrowUp', run: moveBlock(-1, 0), preventDefault: true },
  { key: 'Alt-Shift-ArrowDown', run: moveBlock(1, 0), preventDefault: true },
  { key: 'Alt-Shift-ArrowLeft', run: moveBlock(0, -1), preventDefault: true },
  { key: 'Alt-Shift-ArrowRight', run: moveBlock(0, 1), preventDefault: true }
];

/** Alt+Shift+click: block from the caret to the clicked spot. */
export const columnClick = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (!(e.altKey && e.shiftKey) || e.button !== 0) return false;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
    if (pos == null) return false;
    const st = view.state;
    const a = st.doc.lineAt(st.selection.main.anchor), h = st.doc.lineAt(pos);
    // Use the visual column under the mouse even past the end of short lines.
    const coords = view.coordsAtPos(h.from);
    const charW = view.defaultCharacterWidth;
    const hCol = coords ? Math.max(0, Math.round((e.clientX - coords.left) / charW)) : pos - h.from;
    const b = { aLine: a.number, aCol: st.selection.main.anchor - a.from, hLine: h.number, hCol };
    b.sel = blockSelection(st, b);
    block = b;
    view.dispatch({ selection: b.sel, userEvent: 'select.pointer' });
    e.preventDefault();
    return true;
  }
});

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
  if (st.selection.ranges.length > 1) {
    targets = st.selection.ranges.map((r) => {
      const from = Math.min(r.from, r.to);
      const line = st.doc.lineAt(from);
      return { line: line.number, col: from - line.from };
    }).sort((a, b) => a.line - b.line);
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
