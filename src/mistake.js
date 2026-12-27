// The mistake that kept a file from being beautified: an orange line under it, and what's wrong beside it
// while the caret or the pointer is there. It goes away when its line is edited.
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, hoverTooltip, showTooltip } from '@codemirror/view';

const setMistake = StateEffect.define();
const mark = Decoration.mark({ class: 'cm-mistake' });

const bubble = ({ from, to, message }) => ({
  pos: from, end: to, above: true,
  create: () => ({ dom: Object.assign(document.createElement('div'), { className: 'cm-mistake-tip', textContent: message }) })
});
const caretIn = (state, m) => state.selection.main.empty && state.selection.main.head >= m.from && state.selection.main.head <= m.to;

const field = StateField.define({
  create: () => null,
  update(m, tr) {
    for (const e of tr.effects) if (e.is(setMistake)) return e.value;
    if (!m || !tr.docChanged) return m;
    const line = tr.startState.doc.lineAt(m.from);
    if (tr.changes.touchesRange(line.from, line.to)) return null;
    return { ...m, from: tr.changes.mapPos(m.from, 1), to: tr.changes.mapPos(m.to, -1) };
  },
  provide: (f) => [
    EditorView.decorations.from(f, (m) => (m && m.to > m.from ? Decoration.set(mark.range(m.from, m.to)) : Decoration.none)),
    showTooltip.compute([f, 'selection'], (state) => { const m = state.field(f); return m && caretIn(state, m) ? bubble(m) : null; })
  ]
});

const hover = hoverTooltip((view, pos) => {
  const m = view.state.field(field);
  return m && pos >= m.from && pos <= m.to && !caretIn(view.state, m) ? bubble(m) : null;
});

export const mistakes = [field, hover];

/** What to underline for a mistake at `pos`: the word or character there, or the last one before it when nothing follows. */
function placeOf(doc, pos) {
  let line = doc.lineAt(pos);
  if (!line.text.slice(pos - line.from).trim()) {
    while (!line.text.slice(0, pos - line.from).trim() && line.number > 1) { line = doc.line(line.number - 1); pos = line.to; }
    const end = line.from + line.text.slice(0, pos - line.from).trimEnd().length;
    return { from: Math.max(line.from, end - 1), to: end };
  }
  const rest = line.text.slice(pos - line.from), blank = rest.length - rest.trimStart().length;
  const [text] = /^(?:[#@$]?[\p{L}\p{N}_]+|[^]{1,2}?(?![\uDC00-\uDFFF]))/u.exec(rest.slice(blank));
  return { from: pos + blank, to: pos + blank + text.length };
}

/** Marks a mistake and puts the caret at it. `line` and `column` count from 1. */
export function showMistake(view, { line, column, message }) {
  const { doc } = view.state, at = doc.line(Math.max(1, Math.min(line, doc.lines)));
  const place = placeOf(doc, Math.max(at.from, Math.min(at.from + column - 1, at.to)));
  view.dispatch({ selection: { anchor: place.from }, effects: [setMistake.of({ ...place, message }), EditorView.scrollIntoView(place.from, { y: 'center' })] });
  view.focus();
}
export const clearMistake = () => setMistake.of(null);
