// Tools › Sort for rows: a Markdown table or CSV by the column the caret is in. The rows change places
// as they are, so quotes, separators and lined-up columns stay as they were typed.
import { columnAt, readCsv, tableText } from './csv.js';
import { caretCell, tableAt } from './table.js';

/** How to read a column's cells as numbers ($1,200.50, 85%, 1.200,5), or null when it has other text too. */
function numbers(cells) {
  const found = cells.filter((s) => s.trim()).map((s) => /^([-+−]?)\s*[$€£¥]?\s*([-−]?)(\d[\d.,\s']*|[.,]\d+)\s*[%$€£¥]?$/.exec(s.trim()));
  if (!found.length || found.some((m) => !m)) return null;
  const all = found.map((m) => m[3].trim());
  // A comma is a decimal sign when some number has it where one between thousands can't be.
  const comma = all.some((n) => /,\d+$/.test(n) && !/^\d{1,3}(,\d{3})+$/.test(n) && !/[.]\d*,.*[.]|,.*,/.test(n));
  const read = (n) => Number(comma ? n.replace(/[.\s']/g, '').replace(',', '.') : n.replace(/[,\s']/g, ''));
  const values = found.map((m) => (m[1] === '-' || m[1] === '−' || m[2] ? -1 : 1) * read(m[3]));
  if (values.some(Number.isNaN)) return null; // such as 1.2.3, or a date
  let k = 0;
  return cells.map((s) => (s.trim() ? values[k++] : null));
}

const words = new Intl.Collator(undefined, { numeric: true });

/** The order for rows by these cells: indexes, with empty cells last either way. */
export function orderOf(cells, descending) {
  const way = descending ? -1 : 1, nums = numbers(cells);
  const key = nums ?? cells.map((s) => s.trim() || null);
  return cells.map((_, i) => i).sort((a, b) => {
    if (key[a] === null || key[b] === null) return (key[a] === null) - (key[b] === null);
    return way * (nums ? key[a] - key[b] : words.compare(key[a], key[b]));
  });
}

/** The edit that puts the pieces of text at `places` in another order. The caret goes along with its row. */
function reorder(state, places, order) {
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

/** Sorts the table at the caret: { name of the column, edit (null when in order already) }, or null outside one. */
export function sortTable(state, descending) {
  const t = tableAt(state.doc, state.doc.lineAt(state.selection.main.head).number);
  if (!t) return null;
  const { col } = caretCell(state, t);
  const places = t.rows.slice(1).map((_, i) => { const l = state.doc.line(t.from + 2 + i); return { from: l.from, to: l.to }; });
  // By the words people see, not the marks around them.
  const cells = t.rows.slice(1).map((r) => tableText(r[col] ?? '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`~]|\b_|_\b/g, ''));
  return { name: tableText(t.rows[0][col] ?? ''), edit: places.length ? reorder(state, places, orderOf(cells, descending)) : null };
}

/** The same for CSV: `text`, which begins at `start` in the document. The first row is the header. */
export function sortCsv(state, { text, start }, descending) {
  const rows = readCsv(text), { head } = state.selection.main;
  const col = columnAt(rows, head - start);
  const places = rows.slice(1).map((r) => ({ from: start + r.from, to: start + r.to }));
  return { name: rows[0][col] ?? '', edit: places.length ? reorder(state, places, orderOf(rows.slice(1).map((r) => r[col] ?? ''), descending)) : null };
}
