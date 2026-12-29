// Filter lines (Search › Multi Filter…): rules that keep or remove lines, and how the editor shows the
// result: the other lines faded, or hidden. Hiding never changes the text. The window with the rules is
// searchwindow.js.
//
// A rule is { kind: 'keep' | 'remove' | '' (not chosen: it does nothing), find, caseSensitive, wholeWord, regexp, extended }.
import { Annotation, EditorState, Prec, RangeSet, RangeValue, StateEffect, StateField } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, showPanel } from '@codemirror/view';
import { unfoldAll } from '@codemirror/language';
import { searchText } from './search.js';
import { allowEdit } from './editor.js';
import { isHiding, showLines } from './hidelines.js';

const WORD = '[\\p{L}\\p{N}_]';

/** A rule as { re } to try on a line, { problem } when it can't be used, or {} when nothing is typed. */
export function compileRule(rule) {
  if (!rule.find) return {};
  const { find, problem } = searchText({ find: rule.find, extended: rule.extended && !rule.regexp, regexp: rule.regexp });
  if (problem) return { problem };
  if (!rule.regexp && find.includes('\n')) return { problem: 'Filters look at one line at a time, so \\n finds nothing here' };
  let source = rule.regexp ? find : find.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  if (rule.wholeWord) source = `(?<!${WORD})(?:${source})(?!${WORD})`;
  try { return { re: new RegExp(source, rule.caseSensitive ? 'u' : 'iu') }; }
  catch (e) { return { problem: 'This regular expression doesn’t work: ' + e.message.split(': ').pop() }; }
}

/**
 * Rules made ready: { live, stays(line), marks, compiled }. A line stays when it has any (or with `all`, every
 * one) of the keep rules, or there are none, and none of the remove rules.
 */
function prepare(rules, all) {
  const compiled = rules.map(compileRule);
  const use = (kind) => compiled.filter((c, i) => c.re && rules[i].kind === kind).map((c) => c.re);
  const keep = use('keep'), remove = use('remove');
  const stays = (text) => (!keep.length || (all ? keep.every((re) => re.test(text)) : keep.some((re) => re.test(text)))) && !remove.some((re) => re.test(text));
  return { compiled, stays, live: keep.length + remove.length > 0, marks: keep.map((re) => new RegExp(re.source, re.flags + 'g')) };
}

/**
 * Tries the rules on every line: { live, problems, counts (lines with each rule), kept, total, runs }, `runs`
 * being the lines that go, as [{ from, to }]. The empty line after the last line break isn't counted.
 */
export function evaluate(doc, rules, all, shown = []) {
  const { compiled, stays, live } = prepare(rules, all), counts = rules.map(() => 0), runs = [];
  const total = doc.lines > 1 && doc.line(doc.lines).length === 0 ? doc.lines - 1 : doc.lines;
  let kept = 0, pos = 0, n = 0, last = null;
  for (const it = doc.iterLines(); n < total && !it.next().done; n++) {
    const text = it.value, end = pos + text.length;
    compiled.forEach((c, i) => { if (c.re?.test(text)) counts[i]++; });
    if (stays(text)) { kept++; last = null; }
    else if (shown.some((p) => p >= pos && p <= end)) last = null;
    else if (last) last.to = end;
    else runs.push(last = { from: pos, to: end });
    pos = end + 1;
  }
  return { live, problems: compiled.map((c) => c.problem || ''), counts, kept, total, runs: live ? runs : [] };
}

/** The lines that stay, as the text of a new file. */
export function keptText(doc, rules, all) {
  const { stays } = prepare(rules, all), out = [];
  for (const it = doc.iterLines(); !it.next().done;) out.push(it.value);
  const end = out.length > 1 && out.at(-1) === '' ? out.splice(-1) : [];
  const kept = out.filter(stays);
  return [...kept, ...(kept.length ? end : [])].join('\n');
}

const setFilter = StateEffect.define();
const filterEdit = Annotation.define();

// An empty widget, for its height: the minimap leaves such lines out.
class Nothing extends WidgetType {
  eq() { return true; }
  get estimatedHeight() { return 0; }
  toDOM() { return document.createElement('div'); }
}
const hiddenLines = Decoration.replace({ block: true, widget: new Nothing() });
// The carets skip hidden lines together with the line breaks around them. What's typed beside them isn't part of that.
const jump = new (class extends RangeValue {})();
jump.startSide = 1;
jump.endSide = -1;

const runSets = (runs, length) => ({
  hidden: RangeSet.of(runs.map((r) => hiddenLines.range(r.from, r.to))),
  jumps: RangeSet.of(runs.map((r) => jump.range(Math.max(0, r.from - 1), Math.min(length, r.to + 1))))
});

/** Calls back with every hidden stretch that touches from–to. */
function touching(state, from, to, f) {
  const v = state.field(filterField, false);
  if (v?.hide) v.hidden.between(from, to, (a, b) => f(a, b));
}
/** Whether any of from–to is in a hidden line. */
export function isHidden(state, from, to = from) {
  let hit = false;
  touching(state, from, to, () => { hit = true; return false; });
  return hit;
}

function find(doc, v, shown) {
  if (!v.hide) return v; // faded lines are looked at as they come on screen
  const r = evaluate(doc, v.rules, v.all, shown);
  // With no line left there would be nowhere for the caret.
  return { ...v, kept: r.kept, total: r.total, ...runSets(r.kept ? r.runs : [], doc.length) };
}

const filterField = StateField.define({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setFilter)) v = e.value && find(tr.newDoc, e.value, e.value.shown);
    if (!v?.hide) return v;
    if (tr.docChanged && !tr.effects.some((e) => e.is(setFilter))) {
      // Undo or a file that changed on disk can change hidden lines too: look at them all again.
      let hit = false;
      tr.changes.iterChangedRanges((from, to) => v.hidden.between(from, to, () => { hit = true; return false; }));
      v = hit ? find(tr.newDoc, v, [tr.newSelection.main.head]) : { ...v, hidden: v.hidden.map(tr.changes), jumps: v.jumps.map(tr.changes) };
    }
    // Something went to a hidden place (Go to Line, the outline, a search in files): show it.
    const { from, to } = tr.newSelection.main;
    let reveal = null;
    if (tr.selection || tr.docChanged) v.hidden.between(from, to, (a, b) => { if (a <= from && b >= to) reveal = [a, b]; });
    if (reveal) {
      const [a, b] = reveal, keep = (x, y) => y < a || x > b;
      v = { ...v, hidden: v.hidden.update({ filter: keep }), jumps: v.jumps.update({ filter: (x, y) => !(x <= a && y >= b) }) };
    }
    return v;
  },
  provide: (f) => [
    EditorView.decorations.compute([f], (s) => s.field(f)?.hidden || Decoration.none),
    EditorView.atomicRanges.of((view) => view.state.field(f)?.jumps || RangeSet.empty),
    showPanel.compute([f], (s) => (s.field(f)?.hide ? filterBar : null))
  ]
});

/** Whether a change leaves the hidden lines as they are: whole lines beside them can go, or be added. */
function leavesHidden(state, from, to, insert) {
  const doc = state.doc;
  let fine = true;
  touching(state, from, to, (a, b) => {
    const text = insert.length ? insert.toString() : '';
    if (to === a && doc.lineAt(from).from === from && (!text || text.endsWith('\n'))) return;
    if (from === b && doc.lineAt(to).to === to && (!text || text.startsWith('\n'))) return;
    fine = false;
    return false;
  });
  return fine;
}

let hooks = { blocked() {}, edit() {}, shown() {} };
export const initFilter = (deps) => { hooks = deps; };

// Hidden lines can't be changed by accident: Backspace beside them, a selection across them, sorting all lines.
// The whole step is dropped, so that the caret stays where it was too.
const guard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.startState.field(filterField, false)?.hide || tr.annotation(allowEdit) || tr.annotation(filterEdit)) return tr;
  let fine = true;
  tr.changes.iterChanges((from, to, _a, _b, insert) => { fine &&= leavesHidden(tr.startState, from, to, insert); });
  if (!fine) setTimeout(hooks.blocked, 0);
  return fine ? tr : [];
});

// Ctrl+Home and Ctrl+End go to the first and last line that shows, not into the hidden ones.
const ends = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent('select') || !tr.startState.field(filterField, false)?.hide) return tr;
  const { anchor, head, empty } = tr.newSelection.main, length = tr.startState.doc.length;
  if ((head !== 0 && head !== length) || tr.newSelection.ranges.length > 1) return tr;
  let to = head;
  touching(tr.startState, head, head, (a, b) => { to = head === 0 ? Math.min(length, b + 1) : Math.max(0, a - 1); });
  return to === head ? tr : [tr, { selection: { anchor: empty ? to : anchor, head: to }, sequential: true }];
});

/** The text from–to without the hidden lines, for copying. */
export function visibleText(state, from, to) {
  let out = '', pos = from;
  touching(state, from, to, (a, b) => { if (a > pos) out += state.sliceDoc(pos, a); pos = Math.max(pos, Math.min(to, b + 1)); });
  return out + state.sliceDoc(pos, to);
}
const copied = EditorView.clipboardOutputFilter.of((text, state) => {
  const parts = state.selection.ranges.filter((r) => !r.empty);
  return parts.some((r) => isHidden(state, r.from, r.to)) ? parts.map((r) => visibleText(state, r.from, r.to)).join(state.lineBreak) : text;
});

/** The bar over the text while lines are hidden, also when the window with the rules is closed. */
function filterBar(view) {
  const dom = document.createElement('div'), msg = document.createElement('span');
  dom.className = 'fl-bar';
  msg.setAttribute('role', 'status');
  const button = (label, run) => {
    const b = Object.assign(document.createElement('button'), { className: 'bt sm', type: 'button', textContent: label });
    b.onclick = run;
    return b;
  };
  dom.append(msg, button('Edit filter', () => hooks.edit(view)), button('Show all', () => { clearFilter(view); hooks.shown(view); view.focus(); }));
  const draw = (state) => {
    const { kept, total } = state.field(filterField);
    msg.textContent = kept ? `Showing ${kept} of ${total} lines. The others are hidden, not deleted.` : 'No line matches the filter, so all of them are shown.';
  };
  draw(view.state);
  return { dom, top: true, update(u) { if (u.state.field(filterField)?.hide && u.state.field(filterField) !== u.startState.field(filterField)) draw(u.state); } };
}

// While hidden lines stay hidden, edited ones are looked at again a moment after the typing.
const recheck = ViewPlugin.fromClass(class {
  update(u) {
    if (!u.docChanged || !u.state.field(filterField)?.hide) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const v = u.view.state.field(filterField, false);
      // The line with the caret stays, whatever is in it now.
      if (v?.hide) u.view.dispatch({ effects: setFilter.of({ rules: v.rules, all: v.all, hide: true, shown: u.view.state.selection.ranges.map((r) => r.head) }) });
    }, 500);
  }
  destroy() { clearTimeout(this.timer); }
});

const out = Decoration.line({ class: 'cm-filter-out' }), gap = Decoration.line({ class: 'cm-filter-gap' }), match = Decoration.mark({ class: 'cm-filter-match' });
const LONG = 10000; // a longer line isn't searched for what to highlight

/** For the lines on screen: which of them go (faded), what the rules found, and where lines are hidden. */
const looks = ViewPlugin.fromClass(class {
  constructor(view) { this.draw(view); }
  update(u) {
    const v = u.state.field(filterField);
    if (v !== this.v || (v && (u.docChanged || u.viewportChanged))) this.draw(u.view);
  }
  draw({ state, visibleRanges }) {
    const v = this.v = state.field(filterField);
    this.decorations = Decoration.none;
    if (!v) return;
    if (this.rules !== v.rules || this.all !== v.all) { this.rules = v.rules; this.all = v.all; this.ready = prepare(v.rules, v.all); }
    const found = [], { stays, marks } = this.ready;
    let done = -1;
    for (const { from, to } of visibleRanges) {
      for (let pos = from; pos <= to;) {
        const line = state.doc.lineAt(pos);
        pos = line.to + 1;
        if (line.from <= done) continue;
        done = line.from;
        if (v.hide && isHidden(state, line.from, line.to)) continue;
        if (v.hide && line.from && isHidden(state, line.from - 1)) found.push(gap.range(line.from));
        if (!stays(line.text)) { if (!v.hide && (line.number < state.doc.lines || line.length)) found.push(out.range(line.from)); }
        else if (line.length < LONG) for (const re of marks) for (const m of line.text.matchAll(re)) if (m[0]) found.push(match.range(line.from + m.index, line.from + m.index + m[0].length));
      }
    }
    this.decorations = Decoration.set(found, true);
  }
}, { decorations: (p) => p.decorations });

const lookClass = EditorView.editorAttributes.of((view) => {
  const v = view.state.field(filterField, false);
  return v && !v.hide ? { class: 'cm-filtering' } : null;
});

/** Shows the filter in an editor: other lines faded, or with `hide` left out. */
export function applyFilter(view, { rules, all, hide }) {
  const { doc, selection } = view.state, value = { rules: structuredClone(rules), all, hide, shown: [] };
  // One or the other: with comments hidden as well, it wouldn't be clear why a line isn't there.
  const spec = { effects: [setFilter.of(value), ...(isHiding(view.state) ? [showLines()] : [])] };
  if (hide) {
    unfoldAll(view); // a fold could end halfway hidden lines
    const r = evaluate(doc, rules, all), head = selection.main.head, at = r.runs.find((x) => x.from <= head && x.to >= head);
    // The caret goes to the nearest line that's still there.
    if (r.kept) spec.selection = { anchor: !at ? head : at.to < doc.length ? at.to + 1 : at.from - 1 };
  }
  view.dispatch(spec);
}
export function clearFilter(view) { if (view.state.field(filterField, false)) view.dispatch({ effects: setFilter.of(null) }); }
/** The filter an editor shows, { rules, all, hide, kept, total }, or null. */
export const filterOf = (state) => state.field(filterField, false) || null;

/** Deletes the lines that don't stay. Returns how many. */
export function deleteOthers(view, rules, all) {
  const { doc } = view.state, { runs, kept, total } = evaluate(doc, rules, all);
  if (!runs.length || view.state.readOnly) return 0;
  const changes = runs.map(({ from, to }) => (to < doc.length ? { from, to: to + 1 } : { from: Math.max(0, from - 1), to }));
  view.dispatch({ changes, effects: setFilter.of(null), annotations: filterEdit.of(true), userEvent: 'delete.filter', scrollIntoView: true });
  return total - kept;
}

const theme = EditorView.theme({
  '&.cm-filtering .cm-line': { paddingLeft: '20px', position: 'relative' },
  // Not by colour alone: crossed out, with a − before it.
  '.cm-filter-out': { opacity: '.55', textDecoration: 'line-through', textDecorationColor: 'var(--mu)' },
  '.cm-filter-out::before': { content: '"−"', position: 'absolute', left: '6px', display: 'inline-block', textDecoration: 'none' },
  '.cm-filter-gap': { boxShadow: 'inset 0 1px 0 var(--bd)' },
  '.cm-filter-match': { backgroundColor: 'color-mix(in srgb, var(--n) 30%, transparent)', borderRadius: '2px' }
});

/** Editor extension. */
export const lineFilter = [filterField, guard, Prec.high(ends), copied, recheck, looks, lookClass, theme];
