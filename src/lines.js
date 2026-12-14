// Line tools (Edit › Line operations). Each works on the selected lines, or on
// the whole document when nothing is selected.
import { EditorSelection } from '@codemirror/state';

function targetLines(state) {
  const sel = state.selection.main;
  if (sel.empty && state.selection.ranges.length === 1) return { from: 0, to: state.doc.length, whole: true };
  const ends = state.selection.ranges.flatMap((r) => [r.from, r.to]);
  const from = state.doc.lineAt(Math.min(...ends)).from;
  const toPos = Math.max(...ends);
  const last = state.doc.lineAt(toPos);
  // A selection ending at the start of a line doesn't include that line.
  const to = toPos === last.from && toPos > from ? state.doc.lineAt(toPos - 1).to : last.to;
  return { from, to, whole: false };
}

function onLines(fn) {
  return (view) => {
    const st = view.state;
    const { from, to, whole } = targetLines(st);
    const lines = st.sliceDoc(from, to).split('\n');
    const out = fn(lines).join('\n');
    if (out === st.sliceDoc(from, to)) return true;
    view.dispatch({
      changes: { from, to, insert: out },
      selection: whole ? EditorSelection.cursor(Math.min(st.selection.main.head, from + out.length)) : EditorSelection.range(from, from + out.length),
      userEvent: 'input'
    });
    view.focus();
    return true;
  };
}

function onSelection(fn) {
  return (view) => {
    const st = view.state;
    if (st.selection.ranges.every((r) => r.empty)) {
      // No selection: apply to the word under the caret.
      view.dispatch(st.changeByRange((r) => {
        const w = st.wordAt(r.head);
        if (!w) return { range: r };
        const text = fn(st.sliceDoc(w.from, w.to));
        return { changes: { from: w.from, to: w.to, insert: text }, range: EditorSelection.cursor(r.head) };
      }));
    } else {
      view.dispatch(st.changeByRange((r) => {
        const text = fn(st.sliceDoc(r.from, r.to));
        return { changes: { from: r.from, to: r.to, insert: text }, range: EditorSelection.range(r.from, r.from + text.length) };
      }));
    }
    view.focus();
    return true;
  };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const collatorCase = new Intl.Collator(undefined, { numeric: true, sensitivity: 'case' });
const keepLastEmpty = (fn) => (lines) => {
  // Don't move a trailing empty line (the file's final newline) to the top.
  const trail = lines.length > 1 && lines[lines.length - 1] === '' ? [''] : [];
  return [...fn(trail.length ? lines.slice(0, -1) : lines), ...trail];
};
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s\-_/(["'])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
const sentenceCase = (s) => s.toLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (m, a, b) => a + b.toUpperCase());

export const lineTools = {
  sortAsc: onLines(keepLastEmpty((l) => [...l].sort(collatorCase.compare))),
  sortDesc: onLines(keepLastEmpty((l) => [...l].sort(collatorCase.compare).reverse())),
  sortAscNoCase: onLines(keepLastEmpty((l) => [...l].sort(collator.compare))),
  sortByLength: onLines(keepLastEmpty((l) => [...l].sort((a, b) => a.length - b.length))),
  reverse: onLines(keepLastEmpty((l) => [...l].reverse())),
  removeDuplicates: onLines((l) => { const seen = new Set(); return l.filter((x) => (seen.has(x) ? false : (seen.add(x), true))); }),
  removeConsecutiveDuplicates: onLines((l) => l.filter((x, i) => i === 0 || x !== l[i - 1])),
  removeEmpty: onLines((l) => l.filter((x, i) => x.trim() !== '' || i === l.length - 1 && x === '')),
  trimTrailing: onLines((l) => l.map((x) => x.replace(/[ \t]+$/, ''))),
  trimLeading: onLines((l) => l.map((x) => x.replace(/^[ \t]+/, ''))),
  trimBoth: onLines((l) => l.map((x) => x.trim())),
  join: onLines((l) => [l.map((x, i) => (i ? x.trim() : x.replace(/\s+$/, ''))).filter((x) => x !== '').join(' ')]),
  tabsToSpaces: onLines((l) => l.map((x) => x.replace(/\t/g, '    '))),
  spacesToTabs: onLines((l) => l.map((x) => x.replace(/^( {4})+/, (m) => '\t'.repeat(m.length / 4)))),
  upper: onSelection((s) => s.toUpperCase()),
  lower: onSelection((s) => s.toLowerCase()),
  title: onSelection(titleCase),
  sentence: onSelection(sentenceCase),
  invert: onSelection((s) => [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(''))
};

/** Menu entries: [label, toolName, shortcut]. */
export const lineMenu = [
  ['Sort lines A to Z', 'sortAsc'], ['Sort lines Z to A', 'sortDesc'], ['Sort lines, ignoring case', 'sortAscNoCase'], ['Sort lines by length', 'sortByLength'],
  ['Reverse line order', 'reverse'], '-',
  ['Remove duplicate lines', 'removeDuplicates'], ['Remove consecutive duplicate lines', 'removeConsecutiveDuplicates'], ['Remove empty lines', 'removeEmpty'], '-',
  ['Trim trailing spaces', 'trimTrailing'], ['Trim leading spaces', 'trimLeading'], ['Trim leading and trailing spaces', 'trimBoth'],
  ['Tabs to spaces', 'tabsToSpaces'], ['Leading spaces to tabs', 'spacesToTabs'], '-',
  ['Join lines', 'join', 'Ctrl+J'], ['Duplicate line', 'duplicate', 'Ctrl+D'], ['Delete line', 'deleteLine', 'Ctrl+Shift+K'],
  ['Move line up', 'moveUp', 'Alt+Up'], ['Move line down', 'moveDown', 'Alt+Down']
];
export const caseMenu = [
  ['UPPERCASE', 'upper', 'Ctrl+Shift+U'], ['lowercase', 'lower', 'Ctrl+U'], ['Title Case', 'title'], ['Sentence case', 'sentence'], ['iNVERT cASE', 'invert']
];
