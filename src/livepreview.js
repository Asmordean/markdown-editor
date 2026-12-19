// Typora-style "Rendered" mode: the document stays plain Markdown in CodeMirror,
// but markup is hidden and styled everywhere except the lines you're editing.
// Tables, rules, images and task boxes become widgets until the cursor enters them.
import { StateField, RangeSetBuilder, Facet } from '@codemirror/state';
import { EditorView, Decoration, WidgetType } from '@codemirror/view';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import MarkdownIt from 'markdown-it';
import { convertFileSrc } from '@tauri-apps/api/core';
import { isTauri } from './platform.js';

/** Folder of the current file, used to resolve relative image paths. */
export const docDir = Facet.define({ combine: (v) => v[0] || '' });

const md = new MarkdownIt({ html: false, linkify: true });

function resolveSrc(src, dir) {
  if (/^(https?:|data:)/i.test(src)) return src;
  if (!isTauri || !dir) return src;
  const abs = /^([a-zA-Z]:[\\/]|\/)/.test(src) ? src : dir + '/' + src;
  try { return convertFileSrc(decodeURI(abs)); } catch { return src; }
}

class HtmlBlock extends WidgetType {
  constructor(html, from) { super(); this.html = html; this.from = from; }
  eq(o) { return o.html === this.html; }
  toDOM(view) {
    const d = document.createElement('div');
    d.className = 'cm-lp-block';
    d.innerHTML = this.html;
    d.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    return d;
  }
  ignoreEvent() { return false; }
}

class Rule extends WidgetType {
  eq() { return true; }
  toDOM() { const d = document.createElement('div'); d.className = 'cm-lp-hr'; return d; }
}

class Bullet extends WidgetType {
  constructor(depth) { super(); this.depth = depth; }
  eq(o) { return o.depth === this.depth; }
  toDOM() {
    const s = document.createElement('span');
    s.className = 'cm-lp-bullet';
    s.textContent = ['•', '◦', '▪'][this.depth % 3];
    return s;
  }
}

class Task extends WidgetType {
  constructor(checked, pos) { super(); this.checked = checked; this.pos = pos; }
  eq(o) { return o.checked === this.checked && o.pos === this.pos; }
  toDOM(view) {
    const b = document.createElement('input');
    b.type = 'checkbox';
    b.className = 'cm-lp-task';
    b.checked = this.checked;
    b.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ changes: { from: this.pos + 1, to: this.pos + 2, insert: this.checked ? ' ' : 'x' } });
    });
    return b;
  }
  ignoreEvent() { return false; }
}

class Img extends WidgetType {
  constructor(src, alt) { super(); this.src = src; this.alt = alt; }
  eq(o) { return o.src === this.src && o.alt === this.alt; }
  toDOM() {
    const i = document.createElement('img');
    i.className = 'cm-lp-img';
    i.src = this.src;
    i.alt = this.alt;
    i.onerror = () => { i.replaceWith(Object.assign(document.createElement('span'), { className: 'cm-lp-imgalt', textContent: '[image: ' + (this.alt || this.src) + ']' })); };
    return i;
  }
}

const hide = Decoration.replace({});
const line = (cls) => Decoration.line({ class: cls });
const mark = (cls) => Decoration.mark({ class: cls });
// Markup characters shown on the line being edited (#8): own theme colours.
const syn = Decoration.mark({ class: 'cm-lp-mark' });

function build(state) {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) || syntaxTree(state);
  const doc = state.doc;
  const dir = state.facet(docDir);
  // Lines touched by any selection range show their raw markup.
  const active = new Set();
  for (const r of state.selection.ranges) {
    const a = doc.lineAt(r.from).number, b = doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) active.add(n);
  }
  const isActive = (pos) => active.has(doc.lineAt(pos).number);
  const blockActive = (from, to) => {
    const a = doc.lineAt(from).number, b = doc.lineAt(to).number;
    for (let n = a; n <= b; n++) if (active.has(n)) return true;
    return false;
  };

  const decos = [];
  const add = (from, to, d) => decos.push(d.range(from, to));
  // Link / image punctuation and the URL, while the line is being edited.
  const markup = (n) => {
    for (let c = n.node.firstChild; c; c = c.nextSibling) {
      if (['LinkMark', 'URL', 'LinkTitle', 'LinkLabel'].includes(c.name)) add(c.from, c.to, syn);
    }
  };
  let listDepth = -1;

  tree.iterate({
    enter: (n) => {
      const name = n.name;
      let m;
      if ((m = /^ATXHeading(\d)$/.exec(name)) || (m = /^SetextHeading(\d)$/.exec(name))) {
        add(doc.lineAt(n.from).from, doc.lineAt(n.from).from, line('cm-lp-h' + m[1]));
        return;
      }
      switch (name) {
        case 'HeaderMark': {
          if (isActive(n.from)) { add(n.from, n.to, syn); return; }
          const parent = n.node.parent?.name || '';
          if (parent.startsWith('SetextHeading')) { add(doc.lineAt(n.from).from, doc.lineAt(n.from).from, line('cm-lp-faint')); return; }
          let end = n.to;
          if (doc.sliceString(end, end + 1) === ' ') end++;
          add(n.from, end, hide);
          return;
        }
        case 'EmphasisMark': case 'StrikethroughMark':
          add(n.from, n.to, isActive(n.from) ? syn : hide);
          return;
        case 'CodeMark': {
          const p = n.node.parent?.name;
          if (p === 'InlineCode') add(n.from, n.to, isActive(n.from) ? syn : hide);
          return;
        }
        case 'StrongEmphasis': add(n.from, n.to, mark('cm-lp-strong')); return;
        case 'Emphasis': add(n.from, n.to, mark('cm-lp-em')); return;
        case 'Strikethrough': add(n.from, n.to, mark('cm-lp-strike')); return;
        case 'InlineCode': add(n.from, n.to, mark('cm-lp-code')); return;
        case 'Link': {
          if (isActive(n.from)) { markup(n); return; }
          const marks = [], url = [];
          for (let c = n.node.firstChild; c; c = c.nextSibling) {
            if (c.name === 'LinkMark') marks.push(c);
            else if (c.name === 'URL' || c.name === 'LinkTitle' || c.name === 'LinkLabel') url.push(c);
          }
          if (marks.length >= 2) {
            add(marks[0].from, marks[0].to, hide);
            add(marks[0].to, marks[1].from, mark('cm-lp-link'));
            add(marks[1].from, n.to, hide);
          }
          return false;
        }
        case 'Image': {
          if (isActive(n.from)) { markup(n); return; }
          const text = doc.sliceString(n.from, n.to);
          const im = /^!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?/.exec(text);
          if (im) add(n.from, n.to, Decoration.replace({ widget: new Img(resolveSrc(im[2], dir), im[1]) }));
          return false;
        }
        case 'Blockquote': {
          for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) add(doc.line(l).from, doc.line(l).from, line('cm-lp-quote'));
          return;
        }
        case 'QuoteMark': {
          if (isActive(n.from)) { add(n.from, n.to, syn); return; }
          let end = n.to;
          if (doc.sliceString(end, end + 1) === ' ') end++;
          add(n.from, end, hide);
          return;
        }
        case 'BulletList': case 'OrderedList': listDepth++; return;
        case 'ListMark': {
          if (isActive(n.from)) { add(n.from, n.to, syn); return; }
          if (n.node.parent?.parent?.name === 'BulletList') {
            const task = n.node.nextSibling?.name === 'Task';
            let end = n.to;
            if (doc.sliceString(end, end + 1) === ' ') end++;
            add(n.from, end, task ? hide : Decoration.replace({ widget: new Bullet(Math.max(0, listDepth)) }));
          }
          return;
        }
        case 'TaskMarker': {
          if (isActive(n.from)) { add(n.from, n.to, syn); return; }
          const checked = /x/i.test(doc.sliceString(n.from, n.to));
          add(n.from, n.to, Decoration.replace({ widget: new Task(checked, n.from) }));
          if (checked) {
            const end = doc.lineAt(n.from).to;
            if (n.to + 1 < end) add(n.to + 1, end, mark('cm-lp-done'));
          }
          return;
        }
        case 'HorizontalRule':
          add(n.from, n.to, isActive(n.from) ? syn : Decoration.replace({ widget: new Rule() }));
          return;
        case 'FencedCode': case 'CodeBlock': {
          const a = doc.lineAt(n.from).number, b = doc.lineAt(n.to).number;
          const show = blockActive(n.from, n.to);
          for (let l = a; l <= b; l++) {
            const ln = doc.line(l);
            const fence = name === 'FencedCode' && (l === a || (l === b && /^\s*(```|~~~)/.test(ln.text)));
            let cls = 'cm-lp-pre';
            if (l === a) cls += ' cm-lp-pre-first';
            if (l === b) cls += ' cm-lp-pre-last';
            if (fence && !show) cls += ' cm-lp-fence';
            add(ln.from, ln.from, line(cls));
            if (fence && show && ln.to > ln.from) add(ln.from, ln.to, syn);
          }
          return false;
        }
        case 'Table': {
          if (blockActive(n.from, n.to)) {
            for (let l = doc.lineAt(n.from).number; l <= doc.lineAt(n.to).number; l++) {
              const ln = doc.line(l);
              add(ln.from, ln.from, line('cm-lp-tablesrc'));
              if (/^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(ln.text)) { if (ln.to > ln.from) add(ln.from, ln.to, syn); }
              else for (let i = ln.text.indexOf('|'); i >= 0; i = ln.text.indexOf('|', i + 1)) add(ln.from + i, ln.from + i + 1, syn);
            }
            return false;
          }
          const from = doc.lineAt(n.from).from, to = doc.lineAt(n.to).to;
          const html = md.render(doc.sliceString(from, to));
          add(from, to, Decoration.replace({ widget: new HtmlBlock(html, from), block: true }));
          return false;
        }
      }
    },
    leave: (n) => { if (n.name === 'BulletList' || n.name === 'OrderedList') listDepth--; }
  });

  decos.sort((a, b) => a.from - b.from || a.value.startSide - b.value.startSide);
  const builder = new RangeSetBuilder();
  for (const d of decos) builder.add(d.from, d.to, d.value);
  return builder.finish();
}

const field = StateField.define({
  create: (s) => build(s),
  update(v, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return build(tr.state);
    return v;
  },
  provide: (f) => EditorView.decorations.from(f)
});

const theme = EditorView.theme({
  '&.cm-rendered .cm-scroller': { fontFamily: 'var(--prose)', lineHeight: 'var(--rd-lh, 1.7)' },
  '&.cm-rendered .cm-content': { maxWidth: 'var(--rd-width, 780px)', margin: '0 auto', padding: '40px 40px 30vh', fontSize: 'var(--rd-size, 15.5px)' },
  '&.cm-rendered .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-lp-h1': { fontSize: '2em', fontWeight: '700', lineHeight: '1.3', paddingTop: '.3em', paddingBottom: '.25em', borderBottom: '1px solid var(--bd)', marginBottom: '.2em' },
  '.cm-lp-h2': { fontSize: '1.5em', fontWeight: '700', lineHeight: '1.35', paddingTop: '.6em' },
  '.cm-lp-h3': { fontSize: '1.25em', fontWeight: '700', paddingTop: '.4em' },
  '.cm-lp-h4': { fontSize: '1.1em', fontWeight: '700' },
  '.cm-lp-h5, .cm-lp-h6': { fontWeight: '700', color: 'var(--mu)' },
  '.cm-lp-h1 *, .cm-lp-h2 *, .cm-lp-h3 *, .cm-lp-h4 *': { color: 'var(--tx)' },
  '.cm-lp-strong': { fontWeight: '700' },
  '.cm-lp-em': { fontStyle: 'italic' },
  '.cm-lp-strike': { textDecoration: 'line-through', color: 'var(--mu)' },
  '.cm-lp-code': { fontFamily: 'var(--mono)', fontSize: '.88em', background: 'var(--ch)', borderRadius: '4px', padding: '1px 4px' },
  '.cm-lp-link, .cm-lp-link *': { color: 'var(--ac)', textDecoration: 'underline' },
  '.cm-lp-quote': { borderLeft: '3px solid var(--bd)', paddingLeft: '14px !important', color: 'var(--mu)', background: 'var(--ch)' },
  '.cm-lp-bullet': { color: 'var(--mu)', display: 'inline-block', width: '1.1em' },
  '.cm-lp-task': { margin: '0 .45em 0 0', verticalAlign: 'middle', accentColor: 'var(--ac)' },
  '.cm-lp-done': { textDecoration: 'line-through', color: 'var(--mu)' },
  '.cm-lp-hr': { borderTop: '2px solid var(--bd)', margin: '.8em 0' },
  '.cm-lp-pre': { fontFamily: 'var(--mono)', fontSize: '.88em', background: 'var(--ch)', padding: '0 14px !important' },
  '.cm-lp-pre-first': { borderTopLeftRadius: '6px', borderTopRightRadius: '6px', paddingTop: '4px !important' },
  '.cm-lp-pre-last': { borderBottomLeftRadius: '6px', borderBottomRightRadius: '6px', paddingBottom: '4px !important' },
  '.cm-lp-fence': { color: 'var(--mu)', fontSize: '.75em', opacity: '.6' },
  '.cm-lp-mark, .cm-lp-mark *': { background: 'var(--renderedMdBackground)', color: 'var(--renderedMdForeground) !important', textDecoration: 'none !important' },
  '.cm-lp-mark': { borderRadius: '3px' },
  '.cm-lp-faint': { opacity: '.4', fontSize: '.8em' },
  '.cm-lp-tablesrc': { fontFamily: 'var(--mono)', fontSize: '.9em' },
  '.cm-lp-img': { maxWidth: '100%', borderRadius: '4px', verticalAlign: 'middle' },
  '.cm-lp-imgalt': { color: 'var(--mu)', fontStyle: 'italic' },
  '.cm-lp-block': { cursor: 'text', padding: '4px 0' },
  '.cm-lp-block table': { borderCollapse: 'collapse', fontSize: '.95em' },
  '.cm-lp-block th, .cm-lp-block td': { border: '1px solid var(--bd)', padding: '6px 14px', textAlign: 'left' },
  '.cm-lp-block th': { background: 'var(--ch)' },
  '.cm-lp-block code': { fontFamily: 'var(--mono)', fontSize: '.88em', background: 'var(--ch)', borderRadius: '4px', padding: '1px 4px' }
});

export function livePreview() {
  return [field, theme, EditorView.lineWrapping, EditorView.editorAttributes.of({ class: 'cm-rendered' })];
}
