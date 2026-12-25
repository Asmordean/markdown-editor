// Colour codes such as #1b6ac9: in Source mode, a small square of the colour beside the line's number.
// A click on it shows the colour larger with its code, like a paint shop's card, and sliders to change it.
import { isolateHistory } from '@codemirror/commands';
import { Annotation } from '@codemirror/state';
import { gutter, GutterMarker, ViewPlugin } from '@codemirror/view';
import { language, syntaxTree } from '@codemirror/language';

const CODE = /(?<![\w&#/])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi;
const WORDS = /^#(facade|decade|deface|efface|accede|beaded)$/i;

/** The colour codes in a line, as { code, from }. "#123" may be an issue and "#add" a tag, so short codes count only where a colour would be. */
function codesIn(state, ln) {
  if (ln.length > 5000 || !ln.text.includes('#')) return [];
  const name = state.facet(language)?.name, prose = !name || name === 'markdown', out = [];
  for (const m of ln.text.matchAll(CODE)) {
    const code = m[0], before = ln.text.slice(0, m.index);
    const value = /["'`]$|:\s*$/.test(before); // "#abc", color: #abc
    if (code.length < 6 && !value && (prose || /^#\d+$/.test(code)) && !(prose && inCode(state, ln.from + m.index) && /[a-f]/i.test(code))) continue;
    if (prose && !value && WORDS.test(code)) continue;
    out.push({ code, from: ln.from + m.index });
  }
  return out;
}
function inCode(state, pos) {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) if (/^(InlineCode|FencedCode|CodeBlock)$/.test(n.name)) return true;
  return false;
}

// ---- the card a click on a square opens
let card = null; // { el, view, codes: [{ code, from }] }
const ours = Annotation.define();

/** [red, green, blue] of a code. */
const rgbOf = (code) => { const h = code.slice(1), n = h.length < 6 ? 1 : 2; return [0, 1, 2].map((i) => parseInt(h.slice(i * n, i * n + n).repeat(3 - n), 16)); };
/** The code with another colour: its capitals and its transparency stay, and #abc stays short while it can. */
function withRgb(code, rgb) {
  const h = code.slice(1), short = h.length < 6, alpha = short ? h.slice(3).repeat(2) : h.slice(6);
  let out = rgb.map((v) => v.toString(16).padStart(2, '0')).join('') + alpha;
  if (short && /^(?:(.)\1)+$/.test(out)) out = out.replace(/(.)\1/g, '$1');
  return '#' + (/[A-F]/.test(h) ? out.toUpperCase() : out.toLowerCase());
}

function hide() {
  if (!card) return;
  const { el, view } = card, focused = el.contains(document.activeElement);
  card = null;
  el.remove();
  document.removeEventListener('mousedown', outside, true);
  document.removeEventListener('scroll', outside, true);
  window.removeEventListener('blur', hide);
  if (focused) view.focus();
}
const outside = (e) => { if (card && !card.el.contains(e.target)) hide(); };

function show(view, square, codes) {
  const el = Object.assign(document.createElement('div'), { className: 'colour-cards' });
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Colour');
  card = { el, view, codes };
  for (const it of codes) el.append(oneCard(view, it));
  document.body.append(el);
  const r = square.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(r.right + 8, innerWidth - el.offsetWidth - 8)) + 'px';
  // Below the line, or above it where there's no room, so the code stays in view.
  const below = r.bottom + 8, fits = below + el.offsetHeight + 8 <= innerHeight;
  el.style.top = Math.max(8, fits ? below : r.top - el.offsetHeight - 8) + 'px';
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); } });
  document.addEventListener('mousedown', outside, true);
  document.addEventListener('scroll', outside, true);
  window.addEventListener('blur', hide);
  el.querySelector('input:not(:disabled)')?.focus();
}

function oneCard(view, it) {
  const el = Object.assign(document.createElement('div'), { className: 'colour-card' });
  el.innerHTML = '<div><div class="colour-swatch"></div><span class="colour-code"></span></div><div class="colour-sliders">'
    + ['Red', 'Green', 'Blue'].map((n) => `<label><span>${n[0]}</span><input type="range" min="0" max="255" aria-label="${n}"><output></output></label>`).join('') + '</div>';
  const inputs = [...el.querySelectorAll('input')];
  const draw = (code, rgb) => {
    el.querySelector('.colour-swatch').style.backgroundColor = code;
    el.querySelector('.colour-code').textContent = code;
    inputs.forEach((inp, i) => {
      const end = (v) => `rgb(${rgb.map((c, j) => (j === i ? v : c)).join(',')})`;
      inp.value = rgb[i];
      inp.style.setProperty('--track', `linear-gradient(90deg, ${end(0)}, ${end(255)})`);
      inp.nextElementSibling.textContent = rgb[i];
    });
  };
  const now = () => inputs.map((x) => +x.value);
  draw(it.code, rgbOf(it.code));
  for (const inp of inputs) {
    inp.disabled = view.state.readOnly;
    inp.addEventListener('input', () => { const rgb = now(); draw(withRgb(it.code, rgb), rgb); });
    // The file changes when the slider is let go, so one drag is one step for undo.
    inp.addEventListener('change', () => write(view, it, withRgb(it.code, now())));
  }
  return el;
}

function write(view, it, code) {
  if (code === it.code) return;
  if (view.state.sliceDoc(it.from, it.from + it.code.length) !== it.code) { hide(); return; }
  const longer = code.length - it.code.length;
  view.dispatch({ changes: { from: it.from, to: it.from + it.code.length, insert: code }, userEvent: 'input.colour', annotations: [ours.of(true), isolateHistory.of('full')] });
  for (const other of card?.codes ?? []) if (other.from > it.from) other.from += longer;
  it.code = code;
}

// Other changes to the text, or another file in the pane, close the card.
const closer = ViewPlugin.fromClass(class {
  constructor(view) { this.view = view; }
  update(u) { if (card?.view === u.view && u.docChanged && !u.transactions.some((t) => t.annotation(ours))) hide(); }
  destroy() { if (card?.view === this.view) hide(); }
});

class Square extends GutterMarker {
  constructor(codes) { super(); this.codes = codes; }
  eq(other) { return other.codes.join() === this.codes.join(); }
  toDOM() {
    const el = Object.assign(document.createElement('span'), { className: 'colour-square' }), n = this.codes.length;
    // Several colours on one line share the square.
    el.style.background = n === 1 ? this.codes[0] : `linear-gradient(90deg, ${this.codes.map((c, i) => `${c} ${100 * i / n}% ${100 * (i + 1) / n}%`).join(', ')})`;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', this.codes.join(', '));
    return el;
  }
}

const squares = gutter({
  class: 'cm-colours',
  lineMarker(view, line) {
    const codes = codesIn(view.state, view.state.doc.lineAt(line.from));
    return codes.length ? new Square([...new Set(codes.map((c) => c.code))]) : null;
  },
  lineMarkerChange: (u) => u.docChanged || syntaxTree(u.state) !== syntaxTree(u.startState),
  domEventHandlers: {
    mousedown: (view, line, e) => !!e.target.closest('.colour-square'), // the caret stays where it is
    click(view, line, e) {
      const square = e.target.closest('.colour-square');
      if (!square) return false;
      show(view, square, codesIn(view.state, view.state.doc.lineAt(line.from)));
      return true;
    }
  }
});
export const colourCodes = [squares, closer];
