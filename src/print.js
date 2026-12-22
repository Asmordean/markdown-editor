// Print, PDF and HTML export. Everything goes through one light "paper" stylesheet
// so a printed page, a PDF and an exported HTML file look the same.
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import DOMPurify from 'dompurify';
import { ALERT_COLOURS, extendedMarkdown } from './extended.js';
import { plainNumbers } from './footnotes.js';
import { baseName, dirName, isFileUrl, isTauri, join, jpegBase64, pictureUrl, printPdf, printWindow, resolvePath, writeBase64 } from './platform.js';
import { findPicture, waitReason } from './livepreview.js';
import { headingText, slug } from './links.js';
import { mathPlugin, finishHtml } from './mathdiag.js';
import { withoutProperties } from './frontmatter.js';

const md = new MarkdownIt({ html: true, linkify: true, typographer: true });
md.use(mathPlugin).use(footnote).use(plainNumbers).use(extendedMarkdown);
// [[Wiki links]] print as their text.
md.core.ruler.after('inline', 'wikitext', (state) => {
  for (const tok of state.tokens) {
    if (tok.type !== 'inline') continue;
    for (const c of tok.children || []) if (c.type === 'text') c.content = c.content.replace(/\[\[([^[\]\n|]+?)(?:\|([^[\]\n]+?))?\]\]/g, (m, a, b) => (b || a).trim());
  }
});

// Turn "- [ ]" / "- [x]" into checkboxes.
md.core.ruler.after('inline', 'tasks', (state) => {
  for (const tok of state.tokens) {
    if (tok.type !== 'inline' || !tok.children?.length) continue;
    const first = tok.children[0];
    if (first.type === 'text' && /^\[[ xX]\]\s/.test(first.content)) {
      const checked = first.content[1] !== ' ';
      first.content = first.content.slice(4);
      const box = new state.Token('html_inline', '', 0);
      box.content = `<input type="checkbox" disabled${checked ? ' checked' : ''}> `;
      tok.children.unshift(box);
    }
  }
});

// A column's alignment as an attribute: styles are taken out of the page (see clean).
for (const cell of ['th_open', 'td_open']) md.renderer.rules[cell] = (tokens, i) => {
  const align = /text-align:(\w+)/.exec(tokens[i].attrGet('style') || '')?.[1];
  return `<${tokens[i].tag}${align ? ` align="${align}"` : ''}>`;
};

/** The language over a code block, as Rendered mode shows it. */
export const codeLabel = (info) => (info || '').trim().split(/\s/)[0].toLowerCase() || 'plain text';
const fence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, i, ...rest) => fence(tokens, i, ...rest)
  .replace(/^<pre>/, () => `<pre><span class="code-lang">${md.utils.escapeHtml(codeLabel(tokens[i].info))}</span>`);

// Give headings the same ids as links in the app use, so the HTML export has working anchors.
md.core.ruler.push('anchors', (state) => {
  const seen = new Map();
  state.tokens.forEach((tok, i) => {
    if (tok.type !== 'heading_open') return;
    const text = state.tokens[i + 1]?.content || '';
    const id = slug(headingText(text)) || 'section', n = seen.get(id) || 0;
    seen.set(id, n + 1);
    tok.attrSet('id', n ? id + '-' + n : id);
  });
});

export const paperCss = `
.paper{color:#1f2328;font-family:Inter,"Segoe UI",system-ui,"Noto Sans",sans-serif;font-size:11pt;line-height:1.6;max-width:7.5in;margin:0 auto}
.paper h1{font-size:22pt;margin:0 0 10pt;padding-bottom:6pt;border-bottom:1px solid #d9dce2}
.paper h2{font-size:16pt;margin:18pt 0 6pt}.paper h3{font-size:13pt;margin:14pt 0 4pt}
.paper h1,.paper h2,.paper h3,.paper h4{page-break-after:avoid;break-after:avoid}
.paper p,.paper li{orphans:3;widows:3}
.paper a{color:#0b62c4}
.paper code{font-family:"JetBrains Mono","Cascadia Code",Consolas,"DejaVu Sans Mono",monospace;font-size:9.5pt;background:#f1f3f5;padding:1px 4px;border-radius:3px}
.paper pre{background:#f6f8fa;border:1px solid #e1e4e8;border-radius:5px;padding:8pt 10pt;white-space:pre-wrap;word-break:break-word;break-inside:avoid}
.paper pre code{background:none;padding:0}
.paper .code-lang{display:block;font-family:Inter,"Segoe UI",system-ui,"Noto Sans",sans-serif;font-size:8pt;line-height:1.2;color:#5b6472;margin-bottom:5pt;user-select:none}
.paper blockquote{margin:10pt 0;padding:2pt 12pt;border-left:3px solid #d0d7de;color:#5b6472}
.paper mark{background:#fff0a6;color:inherit;padding:0 2px;border-radius:2px}
.paper blockquote.alert{color:inherit}.paper .alert-title{font-weight:600;margin:4pt 0 2pt}
${Object.entries(ALERT_COLOURS).map(([k, c]) => `.paper .alert-${k}{border-left-color:${c}}.paper .alert-${k} .alert-title{color:${c}}`).join('')}
.paper table{border-collapse:collapse;margin:8pt 0;break-inside:avoid}
.paper th,.paper td{border:1px solid #d0d7de;padding:4pt 10pt;text-align:left}.paper th{background:#f1f3f5}
.paper [align=center]{text-align:center}.paper [align=right]{text-align:right}
.paper img{max-width:100%}
.paper hr{border:0;border-top:1px solid #d0d7de;margin:14pt 0}
.paper li>input[type=checkbox]{margin:0 6px 0 -20px}.paper li:has(>input[type=checkbox]){list-style:none}
.paper .footnotes-sep{margin-top:20pt}.paper .footnotes{font-size:.88em}.paper .footnote-ref a,.paper .footnote-backref{text-decoration:none}.paper sup{line-height:0}
@media print{.paper .footnote-backref{display:none}}
.paper.code pre{background:none;border:0;padding:0;font-size:9.5pt;line-height:1.45}
.paper .math-block{text-align:center;margin:8pt 0;overflow-x:auto}.paper .mermaid-block{text-align:center;margin:10pt 0;break-inside:avoid}.paper .mermaid-block svg{max-width:100%;height:auto}
`;

// Preferences › Printing: paper size, margins and text size of printed notes and PDFs.
const PAPER = { letter: ['letter', 8.5, 11], legal: ['legal', 8.5, 14], a4: ['A4', 210 / 25.4, 297 / 25.4], a5: ['A5', 148 / 25.4, 210 / 25.4] };
const MARGIN = { narrow: 0.5, normal: 0.75, wide: 1 };
let pageEl;
let pageSize = { width: 8.5, height: 11, margin: 0.75 }; // inches
export function setPrintOptions({ paper = 'letter', margin = 'normal', size = 11 } = {}) {
  if (!pageEl) { pageEl = document.createElement('style'); pageEl.id = 'print-page'; document.head.appendChild(pageEl); }
  const [name, width, height] = PAPER[paper] || PAPER.letter;
  pageSize = { width, height, margin: MARGIN[margin] || MARGIN.normal };
  const pt = Math.min(24, Math.max(6, Number(size) || 11));
  pageEl.textContent = `@page{size:${name};margin:${pageSize.margin}in}`
    + `@media print{.print-root .paper{font-size:${pt}pt}.print-root .paper.code pre{font-size:${(pt * 0.86).toFixed(1)}pt}}`;
}

let styleEl;
function ensureStyle() {
  if (styleEl) return;
  styleEl = document.createElement('style');
  styleEl.textContent = '@media print{' + paperCss + '}';
  document.head.appendChild(styleEl);
}

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

/** HTML from a note without what could run, restyle or load. */
export const clean = (html) => DOMPurify.sanitize(html, {
  FORBID_TAGS: ['style', 'form', 'base', 'iframe', 'frame', 'object', 'embed', 'meta', 'link'],
  FORBID_ATTR: ['style', 'formaction', 'action']
});

// Pictures' addresses are parked here while the page is put together, so none load in the app on their own.
const PARKED = 'data-fp-web-src';

/** A file's address in a page saved in `folder`: relative, or complete when they share no folder. */
function addressFrom(folder, file) {
  const a = resolvePath(file).split('/'), b = resolvePath(folder).split('/');
  let i = 0;
  while (i < b.length && i < a.length - 1 && a[i].toLowerCase() === b[i].toLowerCase()) i++;
  const enc = (parts) => parts.map(encodeURIComponent).join('/');
  if (i === 0 || (i === 1 && !a[0])) return 'file://' + (a[0] ? '/' + a[0] + '/' + enc(a.slice(1)) : enc(a));
  return enc([...Array(b.length - i).fill('..'), ...a.slice(i)]);
}

/**
 * HTML body for a document: rendered Markdown, or the code as preformatted text.
 * `web`: true shows web pictures, false puts their description in their place, 'keep' keeps
 * their addresses in the HTML without loading them here (an exported file).
 * `path`: the note, whose folder its pictures are found from. `out`: the file being exported to,
 * whose pictures' addresses are written to work from there.
 */
export async function renderBody(text, lang, { mathml = false, web = true, path = '', out = '' } = {}) {
  // Inline HTML in the note is kept (for <br>, <sub>, <details>...) but cleaned:
  // no scripts, event handlers, styles, forms, frames or <base>.
  if (lang !== 'md') return { html: '<pre><code>' + esc(text) + '</code></pre>', cls: 'paper code' };
  const box = document.createElement('div');
  const jpgNames = new Map(); // JPEG copies of JPEG XL pictures for an HTML export
  const inert = new DOMParser().parseFromString(clean(md.render(withoutProperties(text))), 'text/html');
  for (const i of inert.querySelectorAll('img')) {
    const src = i.getAttribute('src') || '';
    if (/^(https?:)?\/\//i.test(src)) { i.setAttribute(PARKED, src); i.removeAttribute('src'); i.removeAttribute('srcset'); continue; }
    if (!isTauri) continue;
    const dir = path && dirName(path), file = await findPicture(src, dir);
    if (!file) continue;
    i.removeAttribute('src');
    i.removeAttribute('srcset');
    if (out && /\.jxl$/i.test(file)) {
      // Browsers and other programs often can't show JPEG XL: the page gets a JPEG copy,
      // in a folder named after it ("note_files/cat.jpg"), as browsers save pages.
      const folder = out.replace(/\.[^.\\/]+$/, '') + '_files';
      let name = baseName(file).replace(/\.jxl$/i, '.jpg');
      for (let n = 2; jpgNames.has(folder + '/' + name.toLowerCase()) && jpgNames.get(folder + '/' + name.toLowerCase()) !== file; n++) name = baseName(file).replace(/\.jxl$/i, `-${n}.jpg`);
      jpgNames.set(folder + '/' + name.toLowerCase(), file);
      const jpg = join(folder, name);
      try {
        await writeBase64(jpg, await jpegBase64(pictureUrl(file)));
        i.setAttribute(PARKED, addressFrom(dirName(out), jpg));
        continue;
      } catch { /* link the .jxl itself, below */ }
    }
    if (out) {
      let written = src;
      try { written = decodeURI(src); } catch { /* as it is */ }
      // Left as written when that already works from there.
      i.setAttribute(PARKED, resolvePath(dirName(out) + '/' + written) === file ? src : addressFrom(dirName(out), file));
    } else if (waitReason(src, dir, path)) i.replaceWith(inert.createTextNode(`[image: ${i.alt || src}]`));
    else i.setAttribute(PARKED, pictureUrl(file));
  }
  box.append(...inert.body.childNodes);
  await finishHtml(box, { light: true });
  // A standalone file has no KaTeX stylesheet: keep the MathML, which browsers draw themselves.
  if (mathml) box.querySelectorAll('.katex-html').forEach((x) => x.remove());
  if (web === false) for (const i of box.querySelectorAll(`img[${PARKED}]`)) {
    if (!/^(https?:)?\/\//i.test(i.getAttribute(PARKED)) || isFileUrl(i.getAttribute(PARKED))) continue; // a file
    i.replaceWith(Object.assign(document.createElement('span'), { textContent: `[image: ${i.alt || i.getAttribute(PARKED)}]` }));
  }
  // Back to src in the text only: set on the element, the picture would load here.
  return { html: box.innerHTML.replaceAll(` ${PARKED}=`, ' src='), cls: 'paper' };
}

/** The tokens of a Markdown note, for the Word export. */
export const markdownTokens = (text) => md.parse(withoutProperties(text), {});

/** Waits for the page's pictures, but not long: one that never comes mustn't stop the printing. */
const loaded = (root) => Promise.race([
  Promise.all([...root.querySelectorAll('img')].map((i) => i.complete || new Promise((r) => { i.onload = i.onerror = r; }))),
  new Promise((r) => setTimeout(r, 5000))
]);

/** Prints a document, or with `pdf` (a file's path) writes it there as a PDF. */
export async function printDocument(text, lang, title, { web = true, path = '', pdf = '' } = {}) {
  ensureStyle();
  const root = document.getElementById('print-root');
  const { html, cls } = await renderBody(text, lang, { web, path });
  root.className = 'print-root';
  root.innerHTML = `<article class="${cls}">${html}</article>`;
  const oldTitle = document.title;
  document.title = title; // the PDF's title, and its default file name in most print dialogs
  const clear = () => { root.innerHTML = ''; document.title = oldTitle; };
  try {
    await loaded(root);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await (pdf ? printPdf(pdf, pageSize) : printWindow());
  } finally {
    if (pdf) clear();
    // WebView2 and WebKitGTK return before the dialog finishes on some versions,
    // so clear the print copy a little later rather than immediately.
    else setTimeout(clear, 1500);
  }
}

export async function standaloneHtml(text, lang, title, { path = '', out = '' } = {}) {
  const { html, cls } = await renderBody(text, lang, { mathml: true, web: 'keep', path, out });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>body{margin:0;padding:40px 24px;background:#fff}${paperCss}</style>
</head><body><article class="${cls}">
${html}
</article></body></html>
`;
}
