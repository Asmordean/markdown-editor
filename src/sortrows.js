// What Tools › Sort works on: the rows of a Markdown table or CSV, and putting them in another order. They
// change places as they are, so quotes, separators and lined-up columns stay as they were typed. The window is
// sortwindow.js; JSON is json.js.
import { columnAt, tableText } from './csv.js';
import { byName } from './json.js';
import { caretCell, tableAt } from './table.js';

const NUMBER = /^([-+−]?)\s*[$€£¥]?\s*([-−]?)(\d[\d.,\s']*|[.,]\d+)\s*[%$€£¥]?$/;

/** Cells as numbers ($1,200.50, 85%, 1.200,5): null for empty ones, NaN for other text. */
function numbers(cells) {
  const found = cells.map((s) => NUMBER.exec(s.trim()));
  const all = found.filter(Boolean).map((m) => m[3].trim());
  // A comma is a decimal sign when some number has it where one between thousands can't be.
  const comma = all.some((n) => /,\d+$/.test(n) && !/^\d{1,3}(,\d{3})+$/.test(n) && !/[.]\d*,.*[.]|,.*,/.test(n));
  const read = (n) => Number(comma ? n.replace(/[.\s']/g, '').replace(',', '.') : n.replace(/[,\s']/g, ''));
  return found.map((m, i) => (m ? (m[1] === '-' || m[1] === '−' || m[2] ? -1 : 1) * read(m[3]) : cells[i].trim() ? NaN : null));
}

/** Are these the cells of a column of numbers? One other text, or a date, makes it a column of text. */
export function areNumbers(cells) {
  const all = numbers(cells);
  return all.some((n) => n !== null) && !all.some(Number.isNaN);
}

/**
 * The order for rows: their indexes. `levels`: { cells, on: 'value' | 'text' | 'number' | 'length', descending },
 * where a later one decides between rows that are the same in those before it. Empty cells go last either way, and
 * so does what isn't a number when sorting on those.
 */
export function orderOf(count, levels) {
  const keys = levels.map(({ cells, on }) => {
    if (on === 'length') return cells.map((s) => (s ? [...s].length : null));
    if (on === 'number' || (on === 'value' && areNumbers(cells))) return numbers(cells);
    return cells.map((s) => s.trim() || null);
  });
  const rank = (k) => (k === null ? 2 : Number.isNaN(k) ? 1 : 0);
  return Array.from({ length: count }, (_, i) => i).sort((a, b) => {
    for (let l = 0; l < keys.length; l++) {
      const x = keys[l][a], y = keys[l][b], last = rank(x) - rank(y);
      if (last) return last;
      if (rank(x)) continue;
      const d = typeof x === 'number' ? x - y : byName.compare(x, y);
      if (d) return levels[l].descending ? -d : d;
    }
    return 0;
  });
}

/** The edit that puts the pieces of text at `places` in another order, or null. The caret goes along with its row. */
export function reorder(state, places, order) {
  const { doc } = state, from = places[0].from, to = places.at(-1).to, { head } = state.selection.main;
  const text = doc.sliceString(from, to);
  let insert = '', caret = head;
  order.forEach((k, i) => {
    const p = places[k];
    if (head >= p.from && head <= p.to) caret = from + insert.length + head - p.from;
    insert += text.slice(p.from - from, p.to - from) + text.slice(places[i].to - from, (places[i + 1]?.from ?? to) - from);
  });
  return insert === text ? null : { changes: { from, to, insert }, selection: { anchor: caret }, scrollIntoView: true, userEvent: 'input.sort' };
}

/**
 * The rows of the table at `pos`, as people read them: { rows, places, col (the caret's), header: true }, or null
 * outside a table. For sorting, so without the marks around words.
 */
export function rowsOfTable(state, pos = state.selection.main.head) {
  const t = tableAt(state.doc, state.doc.lineAt(pos).number);
  if (!t) return null;
  const line = (i) => { const l = state.doc.line(t.from + i + (i ? 1 : 0)); return { from: l.from, to: l.to }; };
  const read = (s) => tableText(s).replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`~]|\b_|_\b/g, '');
  const { head } = state.selection.main, inside = head >= line(0).from && head <= state.doc.line(t.to).to;
  return { rows: t.rows.map((r) => r.map(read)), places: t.rows.map((_, i) => line(i)), col: inside ? caretCell(state, t).col : 0, header: true };
}

/** The same for rows of CSV, read from text that begins at `start`. */
export const rowsOfCsv = (state, rows, start) => ({
  rows, places: rows.map((r) => ({ from: start + r.from, to: start + r.to })), col: columnAt(rows, state.selection.main.head - start), header: false
});
