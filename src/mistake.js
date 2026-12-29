// Mistakes in a file: an orange line under each, and what's wrong beside it while the caret or the pointer
// is there, with a button if there's a way to put it right. They come from Beautify, which stops at one,
// and from the YAML check, which finds them while you type. One goes away when its line is edited.
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, hoverTooltip, showTooltip } from '@codemirror/view';

const setList = StateEffect.define();
const mark = Decoration.mark({ class: 'cm-mistake' });
const NONE = { list: [], typing: false };

function bubble({ from, to, message, fixes }) {
  const create = (view) => {
    const dom = Object.assign(document.createElement('div'), { className: 'cm-mistake-tip', textContent: message });
    if (fixes?.length && !view.state.readOnly) {
      const row = dom.appendChild(Object.assign(document.createElement('div'), { className: 'cm-mistake-fixes' }));
      for (const { label, changes } of fixes) {
        const b = row.appendChild(Object.assign(document.createElement('button'), { className: 'cm-button', type: 'button', textContent: label }));
        b.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays in the text
        b.addEventListener('click', () => { view.dispatch({ changes, userEvent: 'input.fix' }); view.focus(); });
      }
    }
    return { dom };
  };
  return { pos: from, end: to, above: true, create };
}
const caretIn = (state, m) => state.selection.main.empty && state.selection.main.head >= m.from && state.selection.main.head <= m.to;

const field = StateField.define({
  create: () => NONE,
  update(value, tr) {
    let { list, typing } = value;
    // Not while the line is being typed: only when the caret goes there.
    if (tr.docChanged) typing = true; else if (tr.selection) typing = false;
    for (const e of tr.effects) if (e.is(setList)) return { list: e.value, typing };
    if (tr.docChanged && list.length) {
      const { doc } = tr.startState;
      list = list.filter((m) => { const line = doc.lineAt(m.from); return !tr.changes.touchesRange(line.from, line.to); })
        .map((m) => ({
          ...m, from: tr.changes.mapPos(m.from, 1), to: tr.changes.mapPos(m.to, -1),
          // A fix may reach into lines that did change; it comes back with the next check.
          fixes: m.fixes?.filter((f) => !tr.changes.touchesRange(f.changes[0].from, f.changes.at(-1).to))
            .map((f) => ({ ...f, changes: f.changes.map((c) => ({ ...c, from: tr.changes.mapPos(c.from, 1), to: tr.changes.mapPos(c.to, 1) })) }))
        }));
    }
    return list === value.list && typing === value.typing ? value : { list, typing };
  },
  provide: (f) => [
    EditorView.decorations.from(f, ({ list }) => Decoration.set(list.filter((m) => m.to > m.from).map((m) => mark.range(m.from, m.to)), true)),
    showTooltip.compute([f, 'selection'], (state) => {
      const { list, typing } = state.field(f), m = !typing && list.find((x) => caretIn(state, x));
      return m ? bubble(m) : null;
    })
  ]
});

const hover = hoverTooltip((view, pos) => {
  const { list, typing } = view.state.field(field), m = list.find((x) => pos >= x.from && pos <= x.to);
  return m && (typing || !caretIn(view.state, m)) ? bubble(m) : null;
});

export const mistakes = [field, hover];
export const mistakesIn = (state) => state.field(field, false)?.list ?? [];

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

const placed = (doc, m) => ({ ...m, ...(m.to > m.from ? null : placeOf(doc, m.from)) });

/** Marks mistakes ({ from, to, message, fixes }); the caret stays where it is. */
export function setMistakes(view, list) {
  if (!list.length && !mistakesIn(view.state).length) return;
  view.dispatch({ effects: setList.of(list.map((m) => placed(view.state.doc, m))) });
}

/** Puts the caret at a marked mistake, so that what's wrong shows. */
export function goToMistake(view, m) {
  view.dispatch({ selection: { anchor: m.from }, effects: EditorView.scrollIntoView(m.from, { y: 'center' }) });
  view.focus();
}

/** Marks a mistake and puts the caret at it. `line` and `column` count from 1. */
export function showMistake(view, { line, column, message }) {
  const { doc } = view.state, at = doc.line(Math.max(1, Math.min(line, doc.lines)));
  const from = Math.max(at.from, Math.min(at.from + column - 1, at.to));
  setMistakes(view, [{ from, to: from, message }]);
  goToMistake(view, mistakesIn(view.state)[0]);
}
export const clearMistake = () => setList.of([]);
