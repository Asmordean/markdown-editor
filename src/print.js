// Print, PDF and HTML export. Everything goes through one light "paper" stylesheet
// so a printed page, a PDF and an exported HTML file look the same.
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import { printWindow } from './platform.js';
import { mathPlugin, finishHtml } from './mathdiag.js';
import { withoutProperties } from './frontmatter.js';

const md = new MarkdownIt({ html: true, linkify: true, typographer: true });
md.use(mathPlugin);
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

// Give headings ids so the HTML export has working anchors.
md.core.ruler.push('anchors', (state) => {
  const seen = {};
  state.tokens.forEach((tok, i) => {
    if (tok.type !== 'heading_open') return;
    const text = state.tokens[i + 1]?.content || '';
    let id = text.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-') || 'section';
    if (seen[id]) id += '-' + seen[id]++; else seen[id] = 1;
    tok.attrSet('id', id);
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
.paper blockquote{margin:10pt 0;padding:2pt 12pt;border-left:3px solid #d0d7de;color:#5b6472}
.paper table{border-collapse:collapse;margin:8pt 0;break-inside:avoid}
.paper th,.paper td{border:1px solid #d0d7de;padding:4pt 10pt;text-align:left}.paper th{background:#f1f3f5}
.paper img{max-width:100%}
.paper hr{border:0;border-top:1px solid #d0d7de;margin:14pt 0}
.paper li>input[type=checkbox]{margin:0 6px 0 -20px}.paper li:has(>input[type=checkbox]){list-style:none}
.paper.code pre{background:none;border:0;padding:0;font-size:9.5pt;line-height:1.45}
.paper .math-block{text-align:center;margin:8pt 0;overflow-x:auto}.paper .mermaid-block{text-align:center;margin:10pt 0;break-inside:avoid}.paper .mermaid-block svg{max-width:100%;height:auto}
`;

// Preferences › Printing: paper size, margins and text size of printed notes and PDFs.
const PAPER = { letter: 'letter', legal: 'legal', a4: 'A4', a5: 'A5' };
const MARGIN = { narrow: '0.5in', normal: '0.75in', wide: '1in' };
let pageEl;
export function setPrintOptions({ paper = 'letter', margin = 'normal', size = 11 } = {}) {
  if (!pageEl) { pageEl = document.createElement('style'); pageEl.id = 'print-page'; document.head.appendChild(pageEl); }
  const pt = Math.min(24, Math.max(6, Number(size) || 11));
  pageEl.textContent = `@page{size:${PAPER[paper] || 'letter'};margin:${MARGIN[margin] || MARGIN.normal}}`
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

const clean = (html) => DOMPurify.sanitize(html, {
  FORBID_TAGS: ['style', 'form', 'base', 'iframe', 'frame', 'object', 'embed', 'meta', 'link'],
  FORBID_ATTR: ['style', 'formaction', 'action']
});

// Web pictures are parked here while the page is put together, so none load in the app on their own.
const PARKED = 'data-fp-web-src';

/**
 * HTML body for a document: rendered Markdown, or the code as preformatted text.
 * `web`: true shows web pictures, false puts their description in their place, 'keep' keeps
 * their addresses in the HTML without loading them here (an exported file).
 */
export async function renderBody(text, lang, { mathml = false, web = true } = {}) {
  // Inline HTML in the note is kept (for <br>, <sub>, <details>...) but cleaned:
  // no scripts, event handlers, styles, forms, frames or <base>.
  if (lang !== 'md') return { html: '<pre><code>' + esc(text) + '</code></pre>', cls: 'paper code' };
  const box = document.createElement('div');
  const inert = new DOMParser().parseFromString(clean(md.render(withoutProperties(text))), 'text/html');
  for (const i of inert.querySelectorAll('img')) {
    const src = i.getAttribute('src') || '';
    if (/^(https?:)?\/\//i.test(src)) { i.setAttribute(PARKED, src); i.removeAttribute('src'); i.removeAttribute('srcset'); }
  }
  box.append(...inert.body.childNodes);
  await finishHtml(box, { light: true });
  // A standalone file has no KaTeX stylesheet: keep the MathML, which browsers draw themselves.
  if (mathml) box.querySelectorAll('.katex-html').forEach((x) => x.remove());
  if (web === false) for (const i of box.querySelectorAll(`img[${PARKED}]`)) {
    i.replaceWith(Object.assign(document.createElement('span'), { textContent: `[image: ${i.alt || i.getAttribute(PARKED)}]` }));
  }
  // Back to src in the text only: set on the element, the picture would load here.
  return { html: box.innerHTML.replaceAll(` ${PARKED}=`, ' src='), cls: 'paper' };
}

/** The tokens of a Markdown note, for the Word export. */
export const markdownTokens = (text) => md.parse(withoutProperties(text), {});

export async function printDocument(text, lang, title, { web = true } = {}) {
  ensureStyle();
  const root = document.getElementById('print-root');
  const { html, cls } = await renderBody(text, lang, { web });
  root.className = 'print-root';
  root.innerHTML = `<article class="${cls}">${html}</article>`;
  const oldTitle = document.title;
  document.title = title; // used as the default PDF file name by most print dialogs
  try {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await printWindow();
  } finally {
    // WebView2 and WebKitGTK return before the dialog finishes on some versions,
    // so clear the print copy a little later rather than immediately.
    setTimeout(() => { root.innerHTML = ''; document.title = oldTitle; }, 1500);
  }
}

export async function standaloneHtml(text, lang, title) {
  const { html, cls } = await renderBody(text, lang, { mathml: true, web: 'keep' });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>body{margin:0;padding:40px 24px;background:#fff}${paperCss}</style>
</head><body><article class="${cls}">
${html}
</article></body></html>
`;
}
