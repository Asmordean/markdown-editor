// Side-by-side comparison: the original text in an editor of its own to the left of the tab's, with changes
// beside each other. The tab's editor keeps @codemirror/merge's unified view, which knows the changes and how
// to undo them; its blocks of removed lines are hidden (styles.css), and `original` shows them instead.
import { EditorView, ViewPlugin, Decoration, WidgetType, GutterMarker, gutter, keymap, lineNumbers, drawSelection, showPanel } from '@codemirror/view';
import { Compartment, EditorState, Prec, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { language, syntaxHighlighting } from '@codemirror/language';
import { defaultKeymap } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { getChunks, getOriginalDoc, rejectChunk } from '@codemirror/merge';
import { chrome, highlight } from './editor.js';
import { searching } from './search.js';

const chunksOf = (state) => getChunks(state)?.chunks || [];

// ---------------------------------------------------------------- space where the other side has more lines

class Spacer extends WidgetType {
  constructor(height) { super(); this.height = height; }
  eq(o) { return this.height === o.height; }
  toDOM() { const el = document.createElement('div'); el.className = 'cm-sideSpacer'; el.style.height = this.height + 'px'; return el; }
  updateDOM(el) { el.style.height = this.height + 'px'; return true; }
  get estimatedHeight() { return this.height; }
}
const setSpacers = StateEffect.define({ map: (v, m) => v.map(m) });
const spacers = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setSpacers)) return e.value;
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f)
});
const onlySpacers = (u) => u.transactions.some((tr) => tr.effects.some((e) => e.is(setSpacers)));

function sameSpacers(a, b) {
  if (a.size !== b.size) return false;
  for (const x = a.iter(), y = b.iter(); x.value; x.next(), y.next()) {
    if (x.from !== y.from || Math.abs(x.value.spec.widget.height - y.value.spec.widget.height) > 1) return false;
  }
  return true;
}

/**
 * Lines the two editors up: after every change, the shorter side gets a spacer. From updateSpacers in
 * @codemirror/merge (MIT, copyright Marijn Haverbeke and others), which doesn't export it.
 */
function alignLines(a, b, chunks) {
  const build = [new RangeSetBuilder(), new RangeSetBuilder()], views = [a, b];
  const old = views.map((v) => v.state.field(spacers).iter()), off = [0, 0];
  const add = (i, pos, height, side = -1) => build[i].add(pos, pos, Decoration.widget({ widget: new Spacer(height), block: true, side }));
  const passOld = (i, before) => { while (old[i].value && old[i].from < before) { off[i] -= old[i].value.spec.widget.height; old[i].next(); } };
  let posA = 0, posB = 0;
  for (let n = 0; ; n++) {
    const c = chunks[n], endA = c ? c.fromA : a.state.doc.length, endB = c ? c.fromB : b.state.doc.length;
    if (posA < endA) { // unchanged text starts here on both sides
      const diff = a.lineBlockAt(posA).top + off[0] - b.lineBlockAt(posB).top - off[1];
      if (diff < -0.01) { off[0] -= diff; add(0, posA, -diff); } else if (diff > 0.01) { off[1] += diff; add(1, posB, diff); }
    }
    // Heights off screen are guesses. Within a long unchanged part, line up again at the top of the screen.
    const { from: seenA } = a.viewport, { from: seenB } = b.viewport;
    if (endA > posA + 1000 && posA < seenA && endA > seenA && posB < seenB && endB > seenB) {
      const skip = Math.max(seenA - posA, seenB - posB);
      posA += skip; posB += skip; n--;
    } else if (!c) break;
    else { posA = c.toA; posB = c.toB; }
    passOld(0, posA); passOld(1, posB);
  }
  passOld(0, Infinity); passOld(1, Infinity);
  const height = (v) => v.contentHeight - v.documentPadding.bottom; // alignNow() sets that
  const diff = height(a) + off[0] - height(b) - off[1];
  if (diff < -0.01) add(0, a.state.doc.length, -diff, 1); else if (diff > 0.01) add(1, b.state.doc.length, diff, 1);
  views.forEach((v, i) => {
    const deco = build[i].finish();
    if (!sameSpacers(deco, v.state.field(spacers))) v.dispatch({ effects: setSpacers.of(deco) });
  });
}

// ---------------------------------------------------------------- the original's removed lines

const setChunks = StateEffect.define();
const chunkField = StateField.define({
  create: () => [],
  update(value, tr) { for (const e of tr.effects) if (e.is(setChunks)) return e.value; return value; }
});

const removedLine = Decoration.line({ class: 'cm-removedLine' }), removedText = Decoration.mark({ class: 'cm-deletedText' });
function removed(view) {
  const b = new RangeSetBuilder(), { from, to } = view.viewport, { doc } = view.state;
  for (const c of view.state.field(chunkField)) {
    if (c.fromA > to) break;
    if (c.fromA === c.toA || c.toA < from) continue;
    let i = 0;
    for (let pos = c.fromA; pos <= c.endA;) {
      const line = doc.lineAt(pos);
      if (line.from > to) break;
      b.add(line.from, line.from, removedLine);
      for (; i < c.changes.length; i++) {
        const start = Math.max(line.from, c.fromA + c.changes[i].fromA), end = Math.min(line.to, c.fromA + c.changes[i].toA);
        if (start < end) b.add(start, end, removedText);
        if (c.fromA + c.changes[i].toA > line.to) break; // it goes on in the next line
      }
      pos = line.to + 1;
    }
  }
  return b.finish();
}
const removedLines = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = removed(view); }
  update(u) { if (u.docChanged || u.viewportChanged || u.startState.field(chunkField) !== u.state.field(chunkField)) this.decorations = removed(u.view); }
}, { decorations: (p) => p.decorations });

class Sign extends GutterMarker {
  constructor(text) { super(); this.text = text; }
  eq(o) { return o.text === this.text; }
  toDOM() { return document.createTextNode(this.text); }
}
const minus = new Sign('−'), plus = new Sign('+');
/** A − or + beside every changed line, so the sides read without their colours. */
const signs = (marker, has, changed) => Prec.lowest(gutter({
  class: 'cm-diffSign',
  lineMarker: (view, line) => (has(view.state, line.from) ? marker : null),
  lineMarkerChange: (u) => u.docChanged || changed(u),
  initialSpacer: () => marker
}));
/** The change that has the line starting at `pos`, among sorted ones. */
function chunkAt(chunks, pos, from, to) {
  let lo = 0, hi = chunks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, c = chunks[mid];
    if (c[from] > pos) hi = mid - 1; else if (c[to] <= pos) lo = mid + 1; else return c;
  }
  return null;
}

const nameBar = (name) => showPanel.of(() => {
  const dom = document.createElement('div');
  dom.className = 'cm-sideName';
  dom.textContent = dom.title = name;
  return { dom, top: true };
});

// ---------------------------------------------------------------- the two together

/** The smallest change that makes `a` into `b`. */
function changeBetween(a, b) {
  const x = a.toString(), y = b.toString(), most = Math.min(x.length, y.length);
  let start = 0, end = 0;
  while (start < most && x[start] === y[start]) start++;
  while (end < most - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  return { from: start, to: x.length - end, insert: y.slice(start, y.length - end) };
}

const beside = (leftName) => ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.lang = new Compartment();
    this.wrap = new Compartment();
    this.wrapped = view.state.facet(EditorView.contentAttributes).some((x) => x.class === 'cm-lineWrapping');
    this.host = view.dom.parentNode;
    this.left = new EditorView({
      state: EditorState.create({
        doc: getOriginalDoc(view.state),
        extensions: [
          EditorState.readOnly.of(true), lineNumbers(), drawSelection(), syntaxHighlighting(highlight), searching, chrome, keymap.of([...defaultKeymap, ...searchKeymap]),
          chunkField.init(() => chunksOf(view.state)), removedLines, spacers, nameBar(leftName),
          signs(minus, (s, pos) => chunkAt(s.field(chunkField), pos, 'fromA', 'toA'), (u) => u.startState.field(chunkField) !== u.state.field(chunkField)),
          this.lang.of(langOf(view.state)), this.wrap.of(this.wrapped ? EditorView.lineWrapping : []),
          EditorView.contentAttributes.of({ 'aria-label': leftName }), EditorView.editorAttributes.of({ class: 'cm-original' }),
          EditorView.updateListener.of((u) => { if (u.geometryChanged && !onlySpacers(u)) this.align(); })
        ]
      })
    });
    this.middle = document.createElement('div');
    this.middle.className = 'side-undo';
    this.buttons = this.middle.appendChild(document.createElement('div'));
    this.host.classList.add('side-by-side');
    view.dom.before(this.left.dom, this.middle);
    this.onScroll = (e) => this.follow(e.currentTarget);
    this.scrollers = [this.left.scrollDOM, view.scrollDOM];
    this.set = new Map(); // where a side was put to follow the other: its scroll event isn't the person's
    for (const s of this.scrollers) s.addEventListener('scroll', this.onScroll, { passive: true });
    this.size = new ResizeObserver(() => this.align());
    this.size.observe(this.host);
    this.align();
  }

  update(u) {
    const effects = [], spec = {};
    const was = this.left.state.doc, now = getOriginalDoc(u.state);
    if (!was.eq(now)) spec.changes = changeBetween(was, now);
    if (chunksOf(u.startState) !== chunksOf(u.state)) effects.push(setChunks.of(chunksOf(u.state)));
    if (u.startState.facet(language) !== u.state.facet(language)) effects.push(this.lang.reconfigure(langOf(u.state)));
    if (u.view.lineWrapping !== this.wrapped && !u.docChanged) {
      this.wrapped = u.view.lineWrapping;
      effects.push(this.wrap.reconfigure(this.wrapped ? EditorView.lineWrapping : []));
    }
    if (spec.changes || effects.length) this.left.dispatch({ ...spec, effects });
    if (effects.length || ((u.geometryChanged || u.viewportChanged) && !onlySpacers(u))) this.align();
  }

  align() { this.frame ||= requestAnimationFrame(() => { this.frame = 0; this.alignNow(); }); }

  alignNow() {
    const { left, view } = this;
    // A search bar or a scroll bar on one side leaves it a smaller window on its text, which then scrolls further.
    const more = left.scrollDOM.clientHeight - view.scrollDOM.clientHeight;
    left.dom.style.setProperty('--diff-pad', Math.max(0, more) + 'px');
    view.dom.style.setProperty('--diff-pad', Math.max(0, -more) + 'px');
    alignLines(left, view, chunksOf(view.state));
    this.drawButtons();
    this.follow(view.scrollDOM);
  }

  /** The other side scrolls along. */
  follow(from) {
    const to = this.scrollers.find((s) => s !== from), put = this.set.get(from);
    this.set.delete(from);
    if (put == null || Math.abs(put - from.scrollTop) > 1) {
      if (Math.abs(to.scrollTop - from.scrollTop) > 0.5) { to.scrollTop = from.scrollTop; this.set.set(to, to.scrollTop); }
      if (to.scrollLeft !== from.scrollLeft && !this.wrapped) to.scrollLeft = from.scrollLeft;
    }
    this.buttons.style.transform = `translateY(${-this.view.scrollDOM.scrollTop}px)`;
    if (this.drawnFor !== this.view.viewport.from) this.drawButtons();
  }

  /** An arrow for each change on screen, which puts the original's text back. */
  drawButtons() {
    const { view, left } = this, { from, to } = view.viewport, { state } = view;
    this.drawnFor = from;
    if (state.readOnly) { this.buttons.replaceChildren(); return; }
    const base = view.scrollDOM.offsetTop + view.documentPadding.top, all = [];
    for (const c of chunksOf(state)) {
      if (c.fromB > to) break;
      if (c.toB < from) continue;
      const b = document.createElement('button');
      b.textContent = '→';
      b.title = 'Undo this change: put the text on the left back';
      b.setAttribute('aria-label', b.title);
      const topA = c.fromA <= left.state.doc.length ? left.lineBlockAt(c.fromA).top : Infinity;
      b.style.top = base + Math.min(topA, view.lineBlockAt(Math.min(c.fromB, state.doc.length)).top) + 'px';
      b.onclick = () => { rejectChunk(view, c.fromB); view.focus(); };
      all.push(b);
    }
    this.buttons.replaceChildren(...all);
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.size.disconnect();
    for (const s of this.scrollers) s.removeEventListener('scroll', this.onScroll);
    this.view.dom.style.removeProperty('--diff-pad');
    this.host.classList.remove('side-by-side');
    this.middle.remove();
    this.left.destroy();
  }
});

const langOf = (state) => state.facet(language)?.extension || [];

/** For a tab's editor that has the unified view: shows it side by side, under these names. */
export const sideBySide = (leftName, rightName) => [
  spacers, nameBar(rightName), beside(leftName),
  EditorView.editorAttributes.of({ class: 'cm-sideRight' }),
  signs(plus, (s, pos) => chunkAt(chunksOf(s), pos, 'fromB', 'toB'), (u) => chunksOf(u.startState) !== chunksOf(u.state))
];
