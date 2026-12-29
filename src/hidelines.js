// Hides the lines that are only a comment, and empty lines, so a config file shows just its settings
// (View › Hide Comments and Empty Lines). Only the view changes: the text keeps every line.
//
// Which lines are hidden is worked out when it's turned on. After that they only move along with the text, so a
// line you add, even a comment, doesn't vanish while you type it. Typing, pasting and deleting leave hidden lines
// alone, also when the selection runs across them. Anything else that changes one (Undo, Sort Lines, Replace All,
// the file changing on disk), or that takes the caret to one (a search hit, Go to Line), shows it again.
import { EditorSelection, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, showPanel } from '@codemirror/view';
import { ensureSyntaxTree, language } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';

// ---------------------------------------------------------------- which lines

// Strings too: an empty line inside one is part of it.
const kinds = tagHighlighter([{ tag: tags.comment, class: 'comment' }, { tag: [tags.string, tags.content], class: 'text' }]);

/** Comments in files ForgePad has no language for, which are mostly settings: .conf, .env, hosts. */
function plainComment(name) {
  if (/\.(bat|cmd)$/i.test(name)) return /^\s*(@?rem(\s|$)|::)/i;
  if (/(^|[._])g?vimrc$|\.vim$/i.test(name)) return /^\s*"/;
  return /^\s*(#|;|\/\/)/;
}

/**
 * The runs of lines to hide: [{ from, to }], from the start of a line to the end of one. null when the file is too
 * big to read through in `time` ms. The last line always shows, so there's a place for the caret after every run.
 */
export function linesToHide(state, name = '', time = 3000) {
  const { doc } = state, spans = [];
  let plain = null;
  if (state.facet(language)) {
    const tree = ensureSyntaxTree(state, doc.length, time);
    if (!tree) return null;
    highlightTree(tree, kinds, (from, to, cls) => {
      const comment = /comment/.test(cls), last = spans.at(-1);
      if (last && last.to === from && last.comment === comment) last.to = to; else spans.push({ from, to, comment });
    });
  } else plain = plainComment(name);

  const runs = [];
  let i = 0, pos = 0, n = 0;
  for (const text of doc.iterLines()) {
    const from = pos, to = pos + text.length;
    pos = to + 1;
    if (++n === doc.lines) break;
    const start = from + text.length - text.trimStart().length, end = from + text.trimEnd().length;
    while (i < spans.length && spans[i].to < from) i++;
    let hide;
    if (n === 1 && text.startsWith('#!')) hide = false; // says what runs the script
    else if (start >= end) hide = !(spans[i] && !spans[i].comment && spans[i].from < from && spans[i].to > to);
    else if (plain) hide = plain.test(text);
    else {
      let p = start; // how far comments cover the line, with spaces between them
      for (let k = i; k < spans.length && spans[k].from < end; k++) {
        if (spans[k].to <= p) continue;
        if (!spans[k].comment || (spans[k].from > p && /\S/.test(text.slice(p - from, spans[k].from - from)))) break;
        p = spans[k].to;
      }
      hide = p >= end;
    }
    if (!hide) continue;
    const last = runs.at(-1);
    if (last && last.to + 1 === from) last.to = to; else runs.push({ from, to });
  }
  return runs;
}

// ---------------------------------------------------------------- the hidden lines

class Nothing extends WidgetType {
  eq() { return true; }
  toDOM() { const el = document.createElement('div'); el.className = 'cm-hiddenLines'; return el; }
  get estimatedHeight() { return 0; }
}
const hidden = Decoration.replace({ widget: new Nothing(), block: true });
const NONE = { set: Decoration.none, lines: 0 };

function valueOf(doc, runs) {
  if (!runs.length) return NONE;
  const lines = runs.reduce((n, r) => n + doc.lineAt(r.to).number - doc.lineAt(r.from).number + 1, 0);
  return { set: Decoration.set(runs.map((r) => hidden.range(r.from, r.to))), lines };
}
/** The runs that touch from..to, or have it inside. */
function runsIn(value, from, to) {
  const out = [];
  if (value.set.size) value.set.between(from, to, (a, b) => { out.push({ from: a, to: b }); });
  return out;
}
/** The nearest place after a hidden line (or before it: -1 if there's none), or `pos` itself when that shows. Two runs can
 *  touch, once the lines between them were deleted. */
function past(value, pos, back = false) {
  for (let r; (r = runsIn(value, pos, pos)[0]);) {
    if (back && !r.from) return -1;
    pos = back ? r.from - 1 : r.to + 1;
  }
  return pos;
}

const setHidden = StateEffect.define();
/** Moving the caret or selecting, by key or mouse: stays out of hidden lines instead of showing them. */
const byHand = (tr) => tr.isUserEvent('select') && !tr.isUserEvent('select.search');

const field = StateField.define({
  create: () => NONE,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setHidden)) return valueOf(tr.newDoc, e.value);
    if (!value.set.size) return value;
    if (tr.docChanged) {
      let near = false;
      tr.changes.iterChangedRanges((from, to) => { near ||= runsIn(value, from, to).length > 0; });
      if (!near) value = { set: value.set.map(tr.changes), lines: value.lines };
      else {
        const doc = tr.newDoc, kept = [];
        for (const r of runsIn(value, 0, tr.startState.doc.length)) {
          let changed = false;
          tr.changes.iterChangedRanges((from, to) => { changed ||= from < r.to && to > r.from; });
          const from = tr.changes.mapPos(r.from, 1), to = tr.changes.mapPos(r.to, -1);
          if (!changed && from <= to && to < doc.length && doc.lineAt(from).from === from && doc.lineAt(to).to === to) kept.push({ from, to });
        }
        value = valueOf(doc, kept);
      }
    }
    if (tr.selection && !byHand(tr)) {
      const { from, to, head } = tr.newSelection.main;
      const show = runsIn(value, 0, tr.newDoc.length).filter((r) => (head >= r.from && head <= r.to) || (from >= r.from && to <= r.to));
      if (show.length) value = valueOf(tr.newDoc, runsIn(value, 0, tr.newDoc.length).filter((r) => !show.some((s) => s.from === r.from)));
    }
    return value;
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.set),
    showPanel.from(f, (v) => (v.set.size ? bar : null))
  ]
});

export const isHiding = (state) => !!state.field(field, false)?.set.size;

/** The text from..to without its hidden lines: what copying it gives. */
export function shownText(state, from, to) {
  const value = state.field(field, false) || NONE;
  let out = '', pos = from;
  for (const r of runsIn(value, from, to)) {
    // With the line break after it, or the one before when the selection ends in the run.
    const a = Math.max(from, r.from), b = Math.min(to, r.to + 1);
    out += state.sliceDoc(pos, Math.max(pos, a));
    pos = Math.max(pos, b);
  }
  return out + state.sliceDoc(pos, to);
}

// ---------------------------------------------------------------- the caret and edits

/** The parts of from..to outside hidden lines. What's left never joins a hidden line to another one's text. */
function shownParts(state, from, to, insert) {
  const { doc } = state, out = [];
  const add = (a, b, after, before) => {
    const whole = !(insert && !out.length); // what's typed goes in the first part, which keeps its line
    // Delete Line takes a line with the line break before it. That one stays here, so the one after it goes.
    if (after && !before && whole && a === from && b < doc.length && b === doc.lineAt(b).to) b++;
    if (after) a++; // the line break after a hidden line stays
    if (before && !(whole && a === doc.lineAt(a).from)) b--; // so does the one before, unless a whole line goes
    if (b > a) out.push({ from: a, to: b });
  };
  let pos = from, after = false;
  for (const r of runsIn(state.field(field), from, to)) {
    if (r.from > pos) add(pos, r.from, after, true);
    pos = Math.max(pos, r.to);
    after = true;
  }
  if (to > pos) add(pos, to, after, false);
  return out;
}

const keepHidden = EditorState.transactionFilter.of((tr) => {
  const state = tr.startState, value = state.field(field, false);
  if (!value?.set.size || tr.effects.some((e) => e.is(setHidden))) return tr;
  if (!tr.docChanged) {
    // The caret goes on to the next line that shows.
    const sel = tr.newSelection;
    if (!tr.selection || !byHand(tr) || sel.ranges.length > 1 || !sel.main.empty) return tr;
    const { head } = sel.main, up = head < state.selection.main.head;
    const before = up ? past(value, head, true) : -1, to = before < 0 ? past(value, head) : before;
    return to === head ? tr : [tr, { selection: EditorSelection.cursor(to), sequential: true }];
  }
  const event = tr.annotation(Transaction.userEvent) || '', changes = [];
  tr.changes.iterChanges((from, to, _a, _b, insert) => changes.push({ from, to, insert }), true);
  const typed = /^(input\.(type|paste|drop|indent|complete)|delete|move\.drop)(\.|$)/.test(event) || (event === 'input' && changes.every((c) => !c.insert.toString().trim()));
  if (!typed || !changes.some((c) => runsIn(value, c.from, c.to).length)) return tr;
  // Several carets, or a block of columns: each changes its own line, also a hidden one, which then shows.
  const { ranges } = state.selection;
  if (ranges.length > 1 && changes.every((c) => state.doc.lineAt(c.from).to >= c.to)) return tr;

  const kept = [], ends = new Map(); // ends: where the caret goes after a change that replaced a selection
  for (const c of changes) {
    const near = runsIn(value, c.from, c.to);
    if (!near.length) { kept.push(c); ends.set(c, c.from); continue; }
    const parts = shownParts(state, c.from, c.to, c.insert.length > 0);
    const at = parts[0]?.from ?? past(value, c.from);
    ends.set(c, at);
    if (c.insert.length && (parts.length || c.to > c.from)) kept.push({ from: at, insert: c.insert });
    kept.push(...parts);
  }
  const set = state.changes(kept);
  // When its whole line went, the caret would be left in the hidden lines that came after it.
  const cursor = (pos) => {
    for (const r of runsIn(value, 0, state.doc.length)) if (pos >= set.mapPos(r.from, 1) && pos <= set.mapPos(r.to, -1)) pos = set.mapPos(r.to, -1) + 1;
    return EditorSelection.cursor(pos);
  };
  const selection = EditorSelection.create(ranges.map((r) => {
    const c = !r.empty && changes.find((x) => x.from <= r.from && x.to >= r.to);
    if (c) return cursor(set.mapPos(ends.get(c), -1) + c.insert.length);
    return r.empty ? cursor(set.mapPos(r.head, 1)) : r.map(set, 1);
  }), state.selection.mainIndex);
  return [{ changes: set, selection, effects: tr.effects, userEvent: event, scrollIntoView: tr.scrollIntoView }];
});

// The caret steps over a run together with the line breaks around it.
const stepOver = EditorView.atomicRanges.of((view) => view.state.field(steps));
const step = Decoration.mark({});
const steps = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    const now = tr.state.field(field).set;
    if (now === tr.startState.field(field, false)?.set) return value;
    if (!now.size) return Decoration.none;
    const out = [];
    now.between(0, tr.newDoc.length, (from, to) => { out.push(step.range(Math.max(0, from - 1), to + 1)); });
    return Decoration.set(out);
  }
});

// ---------------------------------------------------------------- the bar

function bar(view) {
  const dom = document.createElement('div'), text = document.createElement('span'), show = document.createElement('button');
  dom.className = 'cm-hiddenBar';
  show.type = 'button';
  show.className = 'cm-button';
  show.textContent = 'Show all';
  show.title = 'Show the comments and empty lines again';
  show.addEventListener('click', () => { hideLines(view, false); view.focus(); });
  dom.append(text, show);
  const say = (state) => { const n = state.field(field).lines; text.textContent = `${n.toLocaleString('en-CA')} ${n === 1 ? 'line' : 'lines'} hidden (comments and empty lines)`; };
  say(view.state);
  return { dom, top: true, update: (u) => { if (u.startState.field(field, false)?.lines !== u.state.field(field).lines) say(u.state); } };
}

/** Turns it on or off, with the line at the top of the window staying there. Returns 'big' or 'none' when it can't be turned on. */
export function hideLines(view, on, name = '') {
  const { state } = view, runs = on ? linesToHide(state, name) : [];
  if (!runs) return 'big';
  if (on && !runs.length) return 'none';
  const out = (pos) => { const r = runs.find((x) => pos >= x.from && pos <= x.to); return r ? r.to + 1 : pos; };
  const seen = view.scrollDOM.getBoundingClientRect().top - view.documentTop;
  const spec = { effects: [setHidden.of(runs)] };
  if (seen > 0) spec.effects.push(EditorView.scrollIntoView(out(view.lineBlockAtHeight(seen).from), { y: 'start' }));
  const { main } = state.selection;
  if (main.empty && out(main.head) !== main.head) spec.selection = EditorSelection.cursor(out(main.head));
  view.dispatch(spec);
  return '';
}
/** For a tab whose language or text was replaced. */
export const showLines = () => setHidden.of([]);

export const hiddenLines = [
  field, steps, stepOver, keepHidden,
  EditorView.clipboardOutputFilter.of((text, state) => {
    if (!isHiding(state) || state.selection.main.empty) return text;
    return state.selection.ranges.filter((r) => !r.empty).map((r) => shownText(state, r.from, r.to)).join(state.lineBreak);
  }),
  EditorView.theme({
    '.cm-hiddenLines': { height: '0', overflow: 'hidden' },
    '.cm-hiddenBar': { display: 'flex', alignItems: 'center', gap: '10px', padding: '4px 10px', fontSize: '12.5px' },
    '.cm-hiddenBar .cm-button': { fontSize: '12px', padding: '1px 9px' }
  })
];
