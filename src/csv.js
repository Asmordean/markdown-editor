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

/** Where a Markdown table is that's selected or has the caret in it, or -1. */
export function tablePlace(state) {
  const { doc, selection: { main } } = state;
  if (tableAt(doc, doc.lineAt(main.head).number)) return main.head;
  for (let n = doc.lineAt(main.from).number, last = Math.min(doc.lineAt(main.to).number, n + 5000); n <= last; n++) if (tableAt(doc, n)) return doc.line(n).from;
  return -1;
}

/** That table: { rows (of cells), from, to }, or null. */
export function tableHere(state) {
  const at = tablePlace(state), t = at < 0 ? null : tableAt(state.doc, state.doc.lineAt(at).number);
  if (!t) return null;
  const cols = t.rows[0].length;
  return { from: state.doc.line(t.from).from, to: state.doc.line(t.to).to, rows: t.rows.map((r) => Array.from({ length: Math.max(cols, r.length) }, (_, i) => tableText(r[i] || ''))) };
}

export const rowsToCsv = (rows) => rows.map((r) => r.map((s) => (/[",;\t\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)).join(',')).join('\n') + '\n';

/** The code block at `pos` in a Markdown note: its lines, and the text in it, which begins at `start`. */
function codeAt(state, pos) {
  let n = ensureSyntaxTree(state, state.doc.lineAt(pos).to, 100)?.resolveInner(pos, -1);
  while (n && n.name !== 'FencedCode') n = n.parent;
  if (!n) return null;
  const a = state.doc.lineAt(n.from), b = state.doc.lineAt(n.to);
  const closed = b.number > a.number && /^[\s>]*(`{3,}|~{3,})\s*$/.test(b.text), start = Math.min(a.to + 1, state.doc.length);
  return { from: a.from, to: b.to, text: state.sliceDoc(start, Math.max(start, closed ? b.from - 1 : b.to)), start, code: true };
}

/**
 * The text to work on in a note: { from, to } is what a result takes the place of, and `text`, which begins at
 * `start`, what to read. That's what is selected (whole lines, or `exact`), or else the code block the caret is in,
 * or the lines around it up to an empty one. A code block's fences aren't read, but do get replaced. For a part of a
 * block, the result goes under it.
 */
export function textHere(state, exact = false) {
  const { doc, selection: { main } } = state;
  if (main.empty) {
    const code = codeAt(state, main.head);
    if (code) return code;
    let a = doc.lineAt(main.head), b = a;
    while (a.number > 1 && a.text.trim() && doc.line(a.number - 1).text.trim()) a = doc.line(a.number - 1);
    while (b.number < doc.lines && b.text.trim() && doc.line(b.number + 1).text.trim()) b = doc.line(b.number + 1);
    return { from: a.from, to: b.to, text: doc.sliceString(a.from, b.to), start: a.from };
  }
  // Without the blank space at the ends: people often take a line break along.
  const picked = doc.sliceString(main.from, main.to), blank = picked.length - picked.trimStart().length;
  let from = main.from + blank, to = Math.max(from, main.from + picked.trimEnd().length);
  const code = codeAt(state, Math.min(from + 1, doc.length));
  if (code && to <= code.to) {
    if (from < code.start || to > code.start + code.text.length || picked.trim() === code.text.trim()) return code;
  }
  if (!exact) { from = doc.lineAt(from).from; to = doc.lineAt(to).to; }
  const text = doc.sliceString(from, to);
  return code && to <= code.to ? { from: code.to, to: code.to, text, start: from } : { from, to, text, start: from };
}

/** The edit that puts a table or code block in place of { from, to }, with the empty lines it needs around it. The caret goes `at` characters into it. */
export function putBlock(state, { from, to }, block, at = 2) {
  const { doc } = state, a = doc.lineAt(from), b = doc.lineAt(to);
  const before = doc.sliceString(a.from, from).trim() ? '\n\n' : a.number > 1 && doc.line(a.number - 1).text.trim() ? '\n' : '';
  const after = doc.sliceString(to, b.to).trim() ? '\n\n' : b.number < doc.lines && doc.line(b.number + 1).text.trim() ? '\n' : '';
  return { changes: { from, to, insert: before + block + after }, selection: { anchor: from + before.length + at }, scrollIntoView: true, userEvent: 'input.convert' };
}

/** A code block for text, with fences longer than any in it. */
export function codeBlock(language, text) {
  const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/^\s*(`{3,})/gm)].map((m) => m[1].length + 1)));
  return `${fence}${language}\n${text.replace(/\n$/, '')}\n${fence}`;
}
