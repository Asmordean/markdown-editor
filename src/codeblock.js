// Rendered mode: a header on code blocks (language picker, Copy) and live previews of
// math and Mermaid while their source is being edited.
import { EditorView, WidgetType, showTooltip } from '@codemirror/view';
import { StateField } from '@codemirror/state';
import { syntaxTree, LanguageDescription } from '@codemirror/language';
import { languages as extraLanguages } from '@codemirror/language-data';
import { mathHtml, loadKatex, mermaidSvg, INLINE_MATH } from './mathdiag.js';

const FENCE = /^((?:[ \t]*>)*\s*)(`{3,}|~{3,})([ \t]*)([^\s`]*)/;

/** The "> " marks before a line of a quote. Only for lines known to be in one: code can start with > too. */
export const quoteMarks = (text) => /^(?: {0,3}> ?)*/.exec(text)[0].length;
export const inQuote = (node) => { for (let n = node.parent; n; n = n.parent) if (n.name === 'Blockquote') return true; return false; };

/** The word a fence line names its language with ('' for none), lower-cased unless `lower` is false. */
export const fenceInfo = (text, lower = true) => { const w = FENCE.exec(text)?.[4] || ''; return lower ? w.toLowerCase() : w; };

/** The word to write in a fence for a language: short and plain, such as `python`, `cpp`, `js`. */
function fenceWord(d) {
  const plain = /^[a-z0-9_-]+$/; // `cpp` and `csharp`, not `c++` and `c#`
  const name = d.name.toLowerCase();
  if (plain.test(name)) return name;
  return d.alias.find((a) => plain.test(a)) || d.extensions.find((e) => plain.test(e)) || name.replace(/[^a-z0-9_-]/g, '');
}

let choices = null;
/** Everything the picker offers: no language, Mermaid, Math, then the highlighted languages. */
function allChoices() {
  choices ??= [
    { label: 'Plain text', word: '', keys: ['plain', 'text', 'none'] },
    { label: 'Mermaid diagram', word: 'mermaid', keys: ['mermaid', 'diagram', 'chart'] },
    { label: 'Math (TeX)', word: 'math', keys: ['math', 'tex', 'latex', 'katex'] },
    ...extraLanguages.map((d) => ({ label: d.name, word: fenceWord(d), keys: [d.name.toLowerCase(), ...d.alias, ...d.extensions.map((e) => e.toLowerCase())] }))
      .sort((a, b) => a.label.localeCompare(b.label))
  ];
  return choices;
}

/** The language's name, for the header's tooltip. */
function languageName(word) {
  const w = word.toLowerCase();
  const own = allChoices().find((c) => c.word && (c.word === w || c.keys.includes(w)));
  return own?.label || LanguageDescription.matchLanguageName(extraLanguages, w, true)?.name || '';
}

/** Choices that match what was typed: a match at the start of a name or alias first. */
export function matchChoices(query) {
  const q = query.trim().toLowerCase();
  if (!q) return allChoices();
  const starts = [], within = [];
  for (const c of allChoices()) {
    if (c.label.toLowerCase().startsWith(q) || c.keys.some((k) => k.startsWith(q))) starts.push(c);
    else if (c.label.toLowerCase().includes(q) || c.keys.some((k) => k.includes(q))) within.push(c);
  }
  return [...starts, ...within];
}

/** The fenced block around `pos`: its opening and closing lines, and whether it has a closing fence. */
function blockAt(state, pos) {
  // A header covers the fence's indent too, and in a list the block starts after that indent.
  const ln = state.doc.lineAt(pos);
  pos = Math.max(pos, ln.from + /^(?:[ \t]*>)*[ \t]*/.exec(ln.text)[0].length);
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (n.name !== 'FencedCode') continue;
    const first = state.doc.lineAt(n.from), last = state.doc.lineAt(n.to);
    const open = FENCE.exec(first.text);
    const closed = last.number > first.number && open && new RegExp('^(?:[ \\t]*>)*\\s*' + open[2][0] + '{' + open[2].length + ',}\\s*$').test(last.text);
    const quoted = inQuote(n);
    return { first, last, closed, quoted, indent: open ? open[1].length - (quoted ? quoteMarks(first.text) : 0) : 0 };
  }
  return null;
}

/** The code inside the fenced block at `pos`, without the fences or the fence's own indent. */
export function blockCode(state, pos) {
  const b = blockAt(state, pos);
  if (!b) return null;
  const lines = [];
  for (let l = b.first.number + 1; l <= (b.closed ? b.last.number - 1 : b.last.number); l++) lines.push(state.doc.line(l).text);
  const cut = new RegExp('^ {0,' + b.indent + '}');
  return lines.map((t) => (b.quoted ? t.slice(quoteMarks(t)) : t).replace(cut, '')).join('\n');
}

/** Writes `word` as the language of the fenced block at `pos`. */
export function setLanguage(view, pos, word) {
  const b = blockAt(view.state, pos);
  const m = b && FENCE.exec(b.first.text);
  if (!m) return false;
  const from = b.first.from + m[1].length + m[2].length + m[3].length;
  view.dispatch({ changes: { from, to: from + m[4].length, insert: word }, userEvent: 'input.language' });
  return true;
}

// ---------------------------------------------------------------- language picker

let picker = null;
function closePicker(focus = true) {
  if (!picker) return;
  const { el, view } = picker;
  picker = null;
  el.remove();
  if (focus) view.focus();
}

/** Opens the language list under `anchor` for the block at `pos`. */
export function openPicker(view, anchor, pos) {
  closePicker(false);
  const el = document.createElement('div');
  el.className = 'cm-lp-langpick';
  const input = document.createElement('input');
  input.placeholder = 'Language…';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Code block language');
  const list = document.createElement('div');
  list.className = 'list';
  list.setAttribute('role', 'listbox');
  el.append(input, list);
  let shown = [], at = 0;
  const pick = (c) => { closePicker(); setLanguage(view, pos, c.word); };
  const draw = () => {
    shown = input.value.trim() ? matchChoices(input.value).slice(0, 60) : allChoices();
    if (input.value.trim() && !shown.length) shown = [{ label: `Use “${input.value.trim()}”`, word: input.value.trim().split(/\s/)[0] }];
    at = Math.min(at, Math.max(0, shown.length - 1));
    list.replaceChildren(...shown.map((c, i) => {
      const o = document.createElement('div');
      o.className = 'opt' + (i === at ? ' on' : '');
      o.setAttribute('role', 'option');
      o.textContent = c.label;
      if (c.word && c.word !== c.label.toLowerCase()) { const w = document.createElement('span'); w.className = 'word'; w.textContent = c.word; o.append(w); }
      o.addEventListener('mousedown', (e) => { e.preventDefault(); pick(c); });
      return o;
    }));
    list.children[at]?.scrollIntoView({ block: 'nearest' });
  };
  input.addEventListener('input', () => { at = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at = (at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (shown[at]) pick(shown[at]); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closePicker(); }
    e.stopPropagation();
  });
  input.addEventListener('blur', () => setTimeout(() => { if (picker?.el === el) closePicker(false); }, 0));
  view.dom.appendChild(el);
  const r = anchor.getBoundingClientRect();
  el.style.left = Math.max(4, Math.min(r.left, innerWidth - el.offsetWidth - 4)) + 'px';
  el.style.top = (r.bottom + el.offsetHeight + 4 < innerHeight ? r.bottom + 2 : Math.max(4, r.top - el.offsetHeight - 2)) + 'px';
  picker = { el, view };
  // Start on the current language.
  const now = fenceInfo(view.state.doc.lineAt(pos).text);
  const i = allChoices().findIndex((c) => c.word === now || (now && c.keys.includes(now)));
  at = Math.max(0, i);
  draw();
  input.focus();
}

// ---------------------------------------------------------------- header widget

/** Drawn in place of an opening fence: the language (click to change) and Copy. */
export class CodeHeader extends WidgetType {
  constructor(word) { super(); this.word = word; }
  eq(o) { return o.word === this.word; }
  toDOM(view) {
    const el = document.createElement('span');
    el.className = 'cm-lp-codehead';
    const lang = document.createElement('button');
    lang.className = 'lang';
    // The word as written in the note (`bash`, not Shell); the full name is in the tooltip.
    lang.textContent = this.word || 'plain text';
    const full = this.word && languageName(this.word);
    lang.title = (full && full.toLowerCase() !== this.word.toLowerCase() ? full + ': ' : '') + 'click to change the language';
    const copy = document.createElement('button');
    copy.className = 'copy';
    copy.textContent = 'Copy';
    copy.title = 'Copy the code';
    for (const b of [lang, copy]) {
      b.type = 'button';
      b.tabIndex = -1;
      b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    }
    lang.addEventListener('click', () => openPicker(view, lang, view.posAtDOM(el)));
    copy.addEventListener('click', async () => {
      const code = blockCode(view.state, view.posAtDOM(el));
      if (code == null) return;
      try { await navigator.clipboard.writeText(code); copy.textContent = 'Copied'; }
      catch { copy.textContent = 'Couldn’t copy'; }
      clearTimeout(copy._t);
      copy._t = setTimeout(() => { copy.textContent = 'Copy'; }, 1500);
    });
    el.append(lang, copy);
    return el;
  }
  ignoreEvent(e) { return e.type !== 'mousedown' || !!e.target.closest?.('button'); }
}

// ---------------------------------------------------------------- live preview

/** Drawn under math or a Mermaid diagram while its source is edited; redrawn as it changes. */
export class LivePreview extends WidgetType {
  constructor(kind, src, theme) { super(); this.kind = kind; this.src = src; this.theme = theme; }
  eq(o) { return o.kind === this.kind && o.src === this.src && o.theme === this.theme; }
  toDOM(view) {
    const el = document.createElement('div');
    el.className = 'cm-lp-live';
    el.dataset.kind = this.kind;
    const cap = document.createElement('div');
    cap.className = 'cap';
    cap.textContent = 'Preview';
    const body = document.createElement('div');
    body.className = 'body';
    const err = document.createElement('div');
    err.className = 'err';
    el.append(cap, body, err);
    el.addEventListener('mousedown', (e) => e.preventDefault()); // the caret stays in the source
    this.fill(el, view);
    return el;
  }
  updateDOM(dom, view) {
    if (dom.dataset.kind !== this.kind) return false;
    this.fill(dom, view);
    return true;
  }
  fill(el, view) {
    const body = el.querySelector('.body'), err = el.querySelector('.err');
    const t = (el._t = (el._t || 0) + 1);
    const done = () => view.requestMeasure();
    if (this.kind === 'math') {
      const show = () => {
        if (el._t !== t) return;
        if (!this.src.trim()) { body.innerHTML = ''; err.textContent = 'Type a formula above.'; return done(); }
        body.innerHTML = mathHtml(this.src, true);
        err.textContent = '';
        done();
      };
      if (mathHtml('', true) != null) show(); else loadKatex().then(show);
      return;
    }
    // Mermaid is slower: wait for a pause in typing, and keep the last good drawing meanwhile.
    clearTimeout(el._wait);
    const src = this.src;
    el._wait = setTimeout(() => {
      if (!src.trim()) { body.innerHTML = ''; err.textContent = 'Type a diagram above.'; return done(); }
      mermaidSvg(src).then((svg) => {
        if (el._t !== t) return;
        body.innerHTML = svg;
        err.textContent = '';
        done();
      }).catch((e) => {
        if (el._t !== t) return;
        err.textContent = '⚠ ' + String(e?.message || e).split('\n').filter(Boolean).slice(0, 4).join('\n');
        done();
      });
    }, el._drawn ? 300 : 0);
    el._drawn = true;
  }
  ignoreEvent() { return true; }
}

// ---------------------------------------------------------------- inline math

/** The inline $…$ the caret is inside (not on a `$`), or null. */
export function inlineMathAt(state) {
  const sel = state.selection.main;
  if (!sel.empty) return null;
  const ln = state.doc.lineAt(sel.head);
  if (ln.text.indexOf('$') < 0) return null;
  for (const m of ln.text.matchAll(INLINE_MATH)) {
    const a = ln.from + m.index, b = a + m[0].length;
    if (sel.head <= a || sel.head >= b) continue;
    for (let n = syntaxTree(state).resolveInner(a + 1, 1); n; n = n.parent) if (/^(FencedCode|CodeBlock|InlineCode|CodeText)/.test(n.name)) return null;
    return { from: a, to: b, tex: m[1] };
  }
  return null;
}

const inlinePreview = StateField.define({
  create: (state) => inlineMathAt(state),
  update: (v, tr) => (tr.docChanged || tr.selection ? inlineMathAt(tr.state) : v),
  provide: (f) => showTooltip.from(f, (m) => m && {
    pos: m.from,
    above: true,
    create(view) {
      const dom = document.createElement('div');
      dom.className = 'cm-lp-inlinelive';
      const fill = (tex) => {
        const h = mathHtml(tex, false);
        if (h != null) dom.innerHTML = h;
        else { dom.textContent = tex; loadKatex().then(() => fill(dom._tex)); }
      };
      dom._tex = m.tex;
      fill(m.tex);
      return {
        dom,
        update(u) {
          const now = u.state.field(inlinePreview);
          if (now && now.tex !== dom._tex) { dom._tex = now.tex; fill(now.tex); }
        }
      };
    }
  })
});

const theme = EditorView.theme({
  '.cm-lp-codehead': { display: 'inline-flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', fontFamily: 'var(--ui)', fontSize: '.82em', verticalAlign: 'top' },
  '.cm-lp-codehead button': { font: 'inherit', color: 'var(--mu)', background: 'none', border: '1px solid transparent', borderRadius: '4px', padding: '0 6px', cursor: 'pointer', lineHeight: '1.6' },
  '.cm-lp-codehead button:hover': { color: 'var(--tx)', background: 'var(--sel)' },
  // Looks like the app's other menus (.popup in styles.css).
  '.cm-lp-langpick': { position: 'fixed', zIndex: '70', width: '240px', background: 'var(--pn)', border: '1px solid var(--bd)', borderRadius: '8px', boxShadow: '0 12px 32px rgba(0,0,0,.35)', fontFamily: 'var(--ui)', fontSize: '13px', padding: '6px' },
  '.cm-lp-langpick input': { width: '100%', boxSizing: 'border-box', font: 'inherit', color: 'var(--tx)', background: 'var(--ch)', border: '1px solid var(--bd)', borderRadius: '4px', padding: '4px 6px', outline: 'none' },
  '.cm-lp-langpick .list': { maxHeight: '260px', overflowY: 'auto', marginTop: '4px' },
  '.cm-lp-langpick .opt': { display: 'flex', justifyContent: 'space-between', gap: '8px', padding: '4px 8px', borderRadius: '5px', cursor: 'pointer', color: 'var(--tx)' },
  '.cm-lp-langpick .opt.on, .cm-lp-langpick .opt:hover': { background: 'var(--sel)' },
  '.cm-lp-langpick .word': { color: 'var(--mu)', fontFamily: 'var(--mono)', fontSize: '.9em' },
  '.cm-lp-live': { border: '1px dashed var(--bd)', borderRadius: '6px', margin: '4px 0 8px', padding: '4px 10px 8px', cursor: 'default' },
  '.cm-lp-live .cap': { fontFamily: 'var(--ui)', fontSize: '.72em', color: 'var(--mu)', textTransform: 'uppercase', letterSpacing: '.05em' },
  '.cm-lp-live .body': { textAlign: 'center', overflowX: 'auto' },
  '.cm-lp-live[data-kind=mermaid] .body svg': { width: '100% !important', height: 'auto !important', margin: '0 auto', display: 'block' },
  '.cm-lp-live .err': { fontFamily: 'var(--mono)', fontSize: '.8em', color: 'var(--mu)', whiteSpace: 'pre-wrap' },
  '.cm-lp-live .err:empty': { display: 'none' },
  '.cm-lp-inlinelive': { padding: '4px 8px', background: 'var(--pn)', border: '1px solid var(--bd)', borderRadius: '6px', boxShadow: '0 1px 4px rgba(0,0,0,.3)' }
});

/** The extensions this module adds to Rendered mode (the widgets are placed by livepreview.js). */
export const codeBlocks = () => [inlinePreview, theme];
