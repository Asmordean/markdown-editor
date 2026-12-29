// Tools › Convert: a Markdown table to CSV, and CSV to a Markdown table. Only what the two
// need differently is changed (quotes, \|, line breaks in a cell), so a table that goes to a
// spreadsheet and back keeps its bold, links and code.
import { ensureSyntaxTree } from '@codemirror/language';
import { formatTable, tableAt } from './table.js';

/**
 * Rows of cells in CSV text (RFC 4180). Empty lines are left out. Throws when a quoted cell isn't closed.
 * Each row also has where it is in the text (from, to) and where its cells end (ends), for sorting.
 */
function parse(text, sep) {
  const rows = [];
  let row = [], ends = [], from = 0, i = 0;
  const end = () => { if (row.length > 1 || row[0].trim()) rows.push(Object.assign(row, { from, to: i, ends })); row = []; ends = []; from = i + 1; };
  for (;;) {
    let cell = '';
    if (text[i] === '"') {
      const open = i++;
      for (;;) {
        const q = text.indexOf('"', i);
        if (q < 0) throw Object.assign(Error('A quoted cell is never closed'), { at: open });
        cell += text.slice(i, q);
        i = q + 1;
        if (text[i] !== '"') break;
        cell += '"';
        i++;
      }
    }
    // The cell, or what follows its closing quote. A quote in the middle (5" pipe) is only a character.
    const start = i;
    while (i < text.length && text[i] !== sep && text[i] !== '\n') i++;
    row.push(cell + text.slice(start, i));
    ends.push(i);
    if (text[i] === sep) { i++; continue; }
    end();
    if (i++ >= text.length) return rows;
  }
}

/**
 * Rows of cells, separated by whichever of tab, semicolon and comma fits: the one that splits the first
 * row and gives the most other rows as many cells. Semicolons come before commas, which are decimal
 * signs in the files that use them (1,5;2,5).
 */
export function readCsv(text) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  let best = null, most = 0, error = null;
  for (const sep of ['\t', ';', ',']) {
    let rows;
    try { rows = parse(text, sep); } catch (e) { error = e; continue; }
    const cols = rows[0]?.length ?? 0;
    const alike = rows.filter((r) => r.length === cols).length;
    if (cols > 1 && alike > most) { best = rows; most = alike; }
  }
  if (best) return best;
  if (error) throw error;
  return parse(text, ',');
}

/** The column that is at `pos` in the text of these rows; the first one when it's in none of them. */
export function columnAt(rows, pos) {
  const row = rows.find((r) => pos >= r.from && pos <= r.to);
  return row ? row.ends.findIndex((e) => pos <= e) : 0;
}

const LOOK = 20000; // characters looked at, so a right-click is never slow

/** Whether text can be taken for CSV without asking: two rows or more, all with as many cells. */
export function looksLikeCsv(text) {
  const cut = text.length > LOOK;
  try {
    const rows = readCsv(cut ? text.slice(0, text.lastIndexOf('\n', LOOK) + 1) : text);
    return rows.length > 1 && rows[0].length > 1 && rows.every((r) => r.length === rows[0].length);
  } catch { return cut; } // cut off inside a quoted cell
}

/** A Markdown table's text for rows of cells; the first row is the header. */
export function rowsToTable(rows) {
  return formatTable({ rows: rows.map((r) => r.map((c) => c.trim().replace(/\|/g, '\\|').replace(/\s*\n\s*/g, '<br>'))), aligns: [] });
}

/** What a table's cell says, without what only tables need. <br> in code is text, not a line break. */
export const tableText = (cell) => cell.replace(/\\\|/g, '|').replace(/(`+)(?!`).*?[^`]\1(?!`)|\s*<br\s*\/?>\s*/gi, (m, tick) => (tick ? m : '\n'));

/** Rows of cells of the Markdown table the caret is in, or null. */
export function tableRows(state) {
  const t = tableAt(state.doc, state.doc.lineAt(state.selection.main.head).number);
  if (!t) return null;
  const cols = t.rows[0].length;
  return t.rows.map((r) => Array.from({ length: Math.max(cols, r.length) }, (_, i) => tableText(r[i] || '')));
}

export const rowsToCsv = (rows) => rows.map((r) => r.map((s) => (/[",;\t\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)).join(',')).join('\n') + '\n';

/** The code block the caret is in, in a Markdown note: its lines and the text in it. */
function codeAround(state) {
  const { head } = state.selection.main;
  let n = ensureSyntaxTree(state, state.doc.lineAt(head).to, 100)?.resolveInner(head, -1);
  while (n && n.name !== 'FencedCode') n = n.parent;
  if (!n) return null;
  const a = state.doc.lineAt(n.from), b = state.doc.lineAt(n.to);
  const closed = b.number > a.number && /^[\s>]*(`{3,}|~{3,})\s*$/.test(b.text), start = Math.min(a.to + 1, state.doc.length);
  return { from: a.from, to: b.to, text: state.sliceDoc(start, Math.max(start, closed ? b.from - 1 : b.to)), start };
}

/**
 * The lines to read as CSV or JSON in a note: those selected, or else the code block the caret is in, or the
 * lines around it up to an empty one. `text`, which begins at `start`, leaves out the fences of a code block: the table replaces them too.
 */
export function csvLines(state) {
  const { doc, selection: { main } } = state;
  const code = main.empty && codeAround(state);
  if (code) return code;
  let a = doc.lineAt(main.from), b = doc.lineAt(main.to);
  if (main.empty) {
    while (a.number > 1 && a.text.trim() && doc.line(a.number - 1).text.trim()) a = doc.line(a.number - 1);
    while (b.number < doc.lines && b.text.trim() && doc.line(b.number + 1).text.trim()) b = doc.line(b.number + 1);
  } else if (main.to === b.from && b.number > a.number) b = doc.line(b.number - 1); // whole lines selected
  const text = doc.sliceString(a.from, b.to);
  const fenced = /^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*)\n\s*\1\s*$/.exec(text);
  return { from: a.from, to: b.to, text: fenced ? fenced[2] : text, start: a.from + (fenced ? text.indexOf('\n') + 1 : 0) };
}

/** The edit that puts a table in place of that text, with the empty lines it needs around it. */
export function putTable(state, { from, to }, table) {
  const { doc } = state, a = doc.lineAt(from), b = doc.lineAt(to);
  const before = doc.sliceString(a.from, from).trim() ? '\n\n' : a.number > 1 && doc.line(a.number - 1).text.trim() ? '\n' : '';
  const after = doc.sliceString(to, b.to).trim() ? '\n\n' : b.number < doc.lines && doc.line(b.number + 1).text.trim() ? '\n' : '';
  return { changes: { from, to, insert: before + table + after }, selection: { anchor: from + before.length + 2 }, scrollIntoView: true, userEvent: 'input.table' };
}
