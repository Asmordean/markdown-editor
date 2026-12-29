// Markdown table editor: Tab / Shift+Tab move between cells and tidy the table
// (columns lined up), Enter in the last cell adds a row, and Format › Table has
// commands to insert a table and add or remove rows and columns.
import { EditorSelection } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';

const isMd = (state) => syntaxTree(state).type.name === 'Document';

const isRow = (text) => /^\s*\|/.test(text) || /\S\s*\|\s*\S/.test(text) && /\|/.test(text);
const isSep = (text) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(text);

/** Splits a row into cells (a backslash-escaped \| stays in its cell). */
function cells(text) {
  let t = text.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const out = [];
  let cur = '';
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\' && t[i + 1] === '|') { cur += '\\|'; i++; continue; }
    if (t[i] === '|') { out.push(cur.trim()); cur = ''; continue; }
    cur += t[i];
  }
  out.push(cur.trim());
  return out;
}

/** The table around line `n`: { from, to (line numbers), rows: [[cell]], aligns, sepLine } or null. */
export function tableAt(doc, n) {
  if (!isRow(doc.line(n).text)) return null;
  let a = n, b = n;
  while (a > 1 && isRow(doc.line(a - 1).text)) a--;
  while (b < doc.lines && isRow(doc.line(b + 1).text)) b++;
  if (b - a < 1 || !isSep(doc.line(a + 1).text)) return null;
  const rows = [];
  for (let i = a; i <= b; i++) if (i !== a + 1) rows.push(cells(doc.line(i).text));
  const aligns = cells(doc.line(a + 1).text).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'c' : c.endsWith(':') ? 'r' : c.startsWith(':') ? 'l' : ''));
  return { from: a, to: b, rows, aligns };
}

const width = (s) => [...s].length;

/** Lining up the columns may add this many spaces; a bigger table (from a CSV file) isn't lined up. */
const MAX_PADDING = 2e6;

/** Text of a tidy table. */
function format(t) {
  const cols = t.rows.reduce((n, r) => Math.max(n, r.length), t.aligns.length);
  for (const r of t.rows) while (r.length < cols) r.push('');
  while (t.aligns.length < cols) t.aligns.push('');
  let padding = 0;
  let w = Array.from({ length: cols }, (_, c) => {
    let most = 3, sum = 0;
    for (const r of t.rows) { const n = width(r[c]); most = Math.max(most, n); sum += n; }
    padding += most * t.rows.length - sum;
    return most;
  });
  if (padding > MAX_PADDING) w = w.map(() => 3);
  const pad = (s, c) => {
    const n = Math.max(0, w[c] - width(s));
    if (t.aligns[c] === 'r') return ' '.repeat(n) + s;
    if (t.aligns[c] === 'c') return ' '.repeat(n >> 1) + s + ' '.repeat(n - (n >> 1));
    return s + ' '.repeat(n);
  };
  const line = (r) => '| ' + r.map(pad).join(' | ') + ' |';
  const sep = '| ' + w.map((n, c) => {
    const a = t.aligns[c];
    return a === 'c' ? ':' + '-'.repeat(n - 2) + ':' : a === 'r' ? '-'.repeat(n - 1) + ':' : a === 'l' ? ':' + '-'.repeat(n - 1) : '-'.repeat(n);
  }).join(' | ') + ' |';
  return [line(t.rows[0]), sep, ...t.rows.slice(1).map(line)].join('\n');
}

export { format as formatTable };

/** Which row (index in t.rows) and column the caret is in. */
export function caretCell(state, t) {
  const pos = state.selection.main.head;
  const ln = state.doc.lineAt(pos);
  let row = ln.number - t.from;
  if (ln.number > t.from + 1) row--;
  else if (ln.number === t.from + 1) row = 0;
  const before = ln.text.slice(0, pos - ln.from).replace(/\\\|/g, '  ');
  const col = Math.max(0, (before.match(/\|/g) || []).length - (/^\s*\|/.test(ln.text) ? 1 : 0));
  return { row, col: Math.min(col, Math.max(0, t.rows[0].length - 1)) };
}

/** Replaces the table with its tidy form and puts the caret in cell (row, col). */
function rewrite(view, t, row, col) {
  const doc = view.state.doc;
  const from = doc.line(t.from).from, to = doc.line(t.to).to;
  const text = format(t);
  const lines = text.split('\n');
  const lineIdx = row === 0 ? 0 : row + 1;
  let off = 0;
  for (let i = 0; i < lineIdx; i++) off += lines[i].length + 1;
  const L = lines[lineIdx];
  // Start of cell `col` (after "| "): find the col-th unescaped bar.
  let bars = 0, i = 0;
  for (; i < L.length; i++) if (L[i] === '|' && L[i - 1] !== '\\') { if (bars === col) break; bars++; }
  const cellStart = Math.min(L.length, i + 2);
  const cellText = t.rows[row][col] || '';
  const lead = cellText ? L.slice(cellStart).length - L.slice(cellStart).trimStart().length : 0;
  const anchor = from + off + cellStart + lead;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: EditorSelection.range(anchor, anchor + cellText.length),
    scrollIntoView: true,
    userEvent: 'input.table'
  });
}

function move(view, dir) {
  const state = view.state;
  if (!isMd(state)) return false;
  const t = tableAt(state.doc, state.doc.lineAt(state.selection.main.head).number);
  if (!t) return false;
  let { row, col } = caretCell(state, t);
  const cols = Math.max(...t.rows.map((r) => r.length));
  col += dir;
  if (col >= cols) { col = 0; row++; }
  if (col < 0) { col = cols - 1; row--; }
  if (row < 0) { row = 0; col = 0; }
  if (row >= t.rows.length) t.rows.push(Array(cols).fill(''));
  rewrite(view, t, row, col);
  return true;
}

/** Enter in a table row: a new row below, caret in its first cell. */
function enterRow(view) {
  const state = view.state;
  if (!isMd(state)) return false;
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const ln = state.doc.lineAt(sel.head);
  const t = tableAt(state.doc, ln.number);
  if (!t) return false;
  // Only at the end of a row; elsewhere Enter behaves normally.
  if (state.doc.sliceString(sel.head, ln.to).trim() !== '' && state.doc.sliceString(sel.head, ln.to).trim() !== '|') return false;
  const { row } = caretCell(state, t);
  const cols = Math.max(...t.rows.map((r) => r.length));
  t.rows.splice(row + 1, 0, Array(cols).fill(''));
  rewrite(view, t, row + 1, 0);
  return true;
}

export const tableKeys = [
  { key: 'Tab', run: (v) => move(v, 1) },
  { key: 'Shift-Tab', run: (v) => move(v, -1) },
  { key: 'Enter', run: enterRow }
];

function edit(view, fn) {
  const state = view.state;
  const t = tableAt(state.doc, state.doc.lineAt(state.selection.main.head).number);
  if (!t) return false;
  const at = caretCell(state, t);
  const next = fn(t, at);
  rewrite(view, t, Math.min(next.row, t.rows.length - 1), Math.min(next.col, t.rows[0].length - 1));
  return true;
}

export const tableCommands = {
  insert(view, cols = 3, rows = 2) {
    const doc = view.state.doc;
    let ln = doc.lineAt(view.state.selection.main.head);
    // Inside a table: put the new one after it rather than splitting it.
    const cur = tableAt(doc, ln.number);
    if (cur) ln = doc.line(cur.to);
    const head = Array.from({ length: cols }, (_, i) => 'Column ' + (i + 1));
    const t = { rows: [head, ...Array.from({ length: rows }, () => Array(cols).fill(''))], aligns: [] };
    const text = format(t);
    let at, before;
    if (ln.text.trim()) { at = ln.to; before = '\n\n'; }
    else { at = ln.from; before = ln.number > 1 && doc.line(ln.number - 1).text.trim() ? '\n' : ''; }
    const after = at < doc.length && doc.lineAt(Math.min(doc.length, at + 1)).text.trim() ? '\n\n' : '\n';
    const start = at + before.length + 2;
    view.dispatch({ changes: { from: at, insert: before + text + after }, selection: EditorSelection.range(start, start + head[0].length), scrollIntoView: true });
    return true;
  },
  format: (v) => edit(v, (t, at) => at),
  rowBelow: (v) => edit(v, (t, at) => { t.rows.splice(at.row + 1, 0, Array(t.rows[0].length).fill('')); return { row: at.row + 1, col: at.col }; }),
  rowAbove: (v) => edit(v, (t, at) => { const r = Math.max(1, at.row); t.rows.splice(r, 0, Array(t.rows[0].length).fill('')); return { row: r, col: at.col }; }),
  colRight: (v) => edit(v, (t, at) => { for (const r of t.rows) r.splice(at.col + 1, 0, ''); t.aligns.splice(at.col + 1, 0, ''); return { row: at.row, col: at.col + 1 }; }),
  colLeft: (v) => edit(v, (t, at) => { for (const r of t.rows) r.splice(at.col, 0, ''); t.aligns.splice(at.col, 0, ''); return at; }),
  deleteRow: (v) => edit(v, (t, at) => { if (at.row > 0 && t.rows.length > 2) t.rows.splice(at.row, 1); return { row: Math.max(0, at.row - (at.row >= t.rows.length ? 1 : 0)), col: at.col }; }),
  deleteCol: (v) => edit(v, (t, at) => { if (t.rows[0].length > 1) { for (const r of t.rows) r.splice(at.col, 1); t.aligns.splice(at.col, 1); } return { row: at.row, col: Math.max(0, at.col - 1) }; }),
  align: (v, a) => edit(v, (t, at) => { t.aligns[at.col] = a; return at; })
};

export const inTable = (state) => !!tableAt(state.doc, state.doc.lineAt(state.selection.main.head).number);
