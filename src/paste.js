// Pasting web pages, Word and Google Docs text, and spreadsheet cells as Markdown.
// htmlToMarkdown() turns the clipboard's HTML into Markdown: headings, emphasis, links, lists,
// quotes, code and tables. It returns null when the plain text is the better paste: text from a
// code editor or a terminal, or anything that comes out as nothing but plain paragraphs.

const BLOCK = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'CENTER', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE',
  'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE', 'UL', 'HTML']);
const BLOCK_SELECTOR = [...BLOCK].filter((t) => t !== 'HTML' && t !== 'BODY').join(',');
const SKIP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'HEAD', 'META', 'LINK', 'TITLE', 'XML', 'svg', 'SVG', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'IFRAME', 'OBJECT', 'CANVAS', 'VIDEO', 'AUDIO']);

const style = (el, prop) => (el.style && el.style.getPropertyValue(prop)) || '';
const isBlock = (n) => n.nodeType === 1 && (BLOCK.has(n.nodeName) || /^(block|flex|grid|list-item|table)$/.test(style(n, 'display')));

// ---------------------------------------------------------------- escaping

/** Text that should read as itself in Markdown. */
function escape(s) {
  const space = (c) => c !== undefined && /\s/.test(c), word = (c) => c !== undefined && /\w/.test(c);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i], before = s[i - 1], after = s[i + 1];
    if (c === '\\' || c === '`') out += '\\' + c;
    // * and _ only where they could start or end emphasis: not with a space on both sides ("a * b"),
    // and an underscore not inside a word (snake_case). The edge of the text counts as "could".
    else if (c === '*') out += space(before) && space(after) ? c : '\\' + c;
    else if (c === '_') out += (space(before) && space(after)) || (word(before) && word(after)) ? c : '\\' + c;
    else out += c;
  }
  // Brackets only where they could make a link: [a](b), [a][b], [a]: b. A plain [1] stays.
  // A < that starts a tag is kept as text: print and export allow HTML, where <tab> would vanish.
  return out.replace(/\[(?=[^\]]*\]\s*[(\[:])|\](?=\s*[(\[:])/g, '\\$&').replace(/~~/g, '\\~\\~')
    // ==highlight==, ~one tilde~, H~2~O and x^2^, where the symbols would count (see extended.js).
    .replace(/(?<=[\w)\]])([~^])(?=(?![/[])((?!\1)\S)+\1(?!\1))/g, '\\$1')
    .replace(/(?<![\w=\\])==(?=[^\s=](?:.*?[^\s=])?==(?![\w=]))/g, '\\==').replace(/(?<![\w~\\])~(?=[^\s~/](?:.*?[^\s~\\])?~(?![\w~/]))/g, '\\~').replace(/<(?=[A-Za-z/!?])/g, '\\<');
}
/** A paragraph's line that would start a heading, list or quote is escaped. */
const escapeLineStart = (line) => line.replace(/^(\s*)(#{1,6}(?=\s|$)|>|[-+*](?=\s)|(\d+)([.)])(?=\s))/, (m, sp, all, num, dot) => (num ? sp + num + '\\' + dot : sp + '\\' + all));

/** Wraps `s` in `mark`, keeping the spaces at either end outside it ("** a **" isn't bold). */
function wrap(mark, s, close = mark) {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  return m[2] ? m[1] + mark + m[2] + close + m[3] : s;
}

/** Inline code with enough backticks for what's inside. */
function code(s) {
  s = s.replace(/\s+/g, ' ');
  if (!s.trim()) return s;
  const run = Math.max(0, ...(s.match(/`+/g) || []).map((r) => r.length));
  const tick = '`'.repeat(run + 1), pad = /^`|`$/.test(s) ? ' ' : '';
  return tick + pad + s + pad + tick;
}

// Only full addresses: a pasted page's own links ("/wiki/Markdown", "page.html") would point at files on this computer.
const usableUrl = (u) => /^(https?:|mailto:|tel:)/i.test(u || '');
const isPartial = (u) => !!u && !/^\s*[a-z][\w+.-]*:/i.test(u);
/** A page's partial link made full with the page's own address, when that's known. */
function fullUrl(u, base) {
  if (!base || !isPartial(u)) return u || '';
  try { return new URL(u, base).href; } catch { return u; }
}
/**
 * True when the clipboard's HTML has links or pictures whose addresses need the page's to be of use.
 * A link with no address counts: WebKitGTK takes partial ones out.
 */
export function hasPartialLinks(html) {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  return [...body.querySelectorAll('a, img')].some((e) => { const u = e.getAttribute(e.nodeName === 'A' ? 'href' : 'src'); return u === null || isPartial(u); });
}

// ---------------------------------------------------------------- inline

/** Markdown for an element's inline content. `ctx.rich` is set when any formatting comes out. */
function inline(node, ctx, inCode = false) {
  let out = '';
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { out += inCode ? n.data : escape(n.data.replace(/[\s\u00a0]+/g, (w) => (w.includes('\n') || w.length > 1 ? ' ' : w.replace('\u00a0', ' ')))); continue; }
    if (n.nodeType !== 1 || SKIP.has(n.nodeName)) continue;
    const tag = n.nodeName;
    if (tag === 'BR') { out += '\\\n'; continue; }
    if (tag === 'IMG') {
      const src = fullUrl(n.getAttribute('src'), ctx.base);
      if (/^https?:/i.test(src)) { ctx.rich = true; out += `![${escape(n.getAttribute('alt') || '')}](${src.replace(/[()\s]/g, encodeURIComponent)})`; }
      continue;
    }
    if (inCode) { out += inline(n, ctx, true); continue; }
    if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP' || tag === 'TT') { const c = code(n.textContent); if (c.trim()) ctx.rich = true; out += c; continue; }
    if (tag === 'A') {
      const href = fullUrl(n.getAttribute('href'), ctx.base), text = inline(n, ctx);
      if (!text.trim()) continue;
      if (!usableUrl(href)) { out += text; continue; }
      ctx.rich = true;
      out += wrap('[', text, `](${href.replace(/[()\s]/g, encodeURIComponent)})`);
      continue;
    }
    let s = inline(n, ctx);
    const weight = style(n, 'font-weight'), fontStyle = style(n, 'font-style'), deco = style(n, 'text-decoration') + ' ' + style(n, 'text-decoration-line');
    const bold = ((tag === 'B' || tag === 'STRONG') && !/^(normal|[1-5]00)$/.test(weight)) || /^(bold|bolder|[6-9]00)$/.test(weight);
    const italic = ((tag === 'I' || tag === 'EM' || tag === 'CITE') && fontStyle !== 'normal') || fontStyle === 'italic';
    const strike = tag === 'S' || tag === 'DEL' || tag === 'STRIKE' || /line-through/.test(deco);
    if (/monospace|consolas|courier/i.test(style(n, 'font-family')) && !s.includes('\n')) { const c = code(n.textContent); if (c.trim()) { ctx.rich = true; out += c; } continue; }
    const script = tag === 'SUB' || style(n, 'vertical-align') === 'sub' ? '~' : tag === 'SUP' || style(n, 'vertical-align') === 'super' ? '^' : '';
    // Only a plain word or number: a footnote's link isn't one.
    if (script && /^[\p{L}\p{N}+\-−.,=()]+$/u.test(s) && (script === '^' ? /\S$/ : /[\w)]$/).test(out)) { ctx.rich = true; out += script + s + script; continue; }
    if (strike && s.trim()) { ctx.rich = true; s = wrap('~~', s); }
    if (italic && s.trim()) { ctx.rich = true; s = wrap('*', s); }
    if (bold && s.trim()) { ctx.rich = true; s = wrap('**', s); }
    out += s;
  }
  // Bold next to bold is one bold ("**a****b**" → "**ab**").
  return out.replace(/(\S)\*\*\*\*(?=\S)/g, '$1').replace(/(\S)~~~~(?=\S)/g, '$1');
}

/** Tidies one paragraph's Markdown: no stray spaces, no break at the end, no line read as a heading or list. */
function paragraph(md, lineStarts = true) {
  const t = md.replace(/[ \t]+/g, ' ').replace(/ ?\\\n ?/g, '\\\n').replace(/^(\\\n|\s)+|(\\\n|\s)+$/g, '');
  return lineStarts ? t.split('\n').map(escapeLineStart).join('\n') : t;
}

// ---------------------------------------------------------------- blocks

/** Markdown blocks for an element's children, in order. */
function blocks(node, ctx) {
  const out = [];
  let run = document.createElement('span');
  const flush = () => { const p = paragraph(inline(run, ctx)); if (p) out.push(p); run = document.createElement('span'); };
  for (const n of [...node.childNodes]) {
    if (n.nodeType === 1 && SKIP.has(n.nodeName)) continue;
    if (n.nodeType === 1 && (isBlock(n) || n.nodeName === 'TABLE')) { flush(); out.push(...block(n, ctx)); }
    // An inline element around blocks (Google Docs' <b> around everything, a sheet's own tag): only a wrapper.
    else if (n.nodeType === 1 && n.querySelector(BLOCK_SELECTOR)) { flush(); out.push(...blocks(n, ctx)); }
    else run.appendChild(n.cloneNode(true));
  }
  flush();
  return out;
}

/** Markdown blocks for one block element. */
function block(el, ctx) {
  const tag = el.nodeName;
  const h = /^H([1-6])$/.exec(tag);
  if (h) {
    const t = paragraph(inline(el, ctx), false).replace(/\\\n/g, ' '); // "## 1. Install" is a heading, not a list
    if (!t) return [];
    ctx.rich = true;
    return ['#'.repeat(+h[1]) + ' ' + t];
  }
  if (tag === 'UL' || tag === 'OL') return [list(el, ctx)].filter(Boolean);
  if (tag === 'PRE') {
    const c = el.querySelector('code');
    const lang = /(?:^|\s)(?:language|lang)-([\w+#-]+)/.exec((c?.className || '') + ' ' + el.className)?.[1] || '';
    const text = preText(el).replace(/\n+$/, '');
    if (!text.trim()) return [];
    ctx.rich = true;
    const fence = '`'.repeat(Math.max(3, ...(text.match(/^`{3,}/gm) || []).map((r) => r.length + 1)));
    return [fence + lang + '\n' + text + '\n' + fence];
  }
  if (tag === 'BLOCKQUOTE') {
    const inner = blocks(el, ctx);
    if (!inner.length) return [];
    ctx.rich = true;
    return [inner.join('\n\n').split('\n').map((l) => (l ? '> ' + l : '>')).join('\n')];
  }
  if (tag === 'HR') { ctx.rich = true; return ['---']; }
  if (tag === 'TABLE') return table(el, ctx);
  if (tag === 'DT') return [paragraph(wrap('**', inline(el, ctx)))].filter(Boolean);
  return blocks(el, ctx);
}

/** The text of a <pre>, with <br> as line breaks and block children on their own lines. */
function preText(el) {
  let s = '';
  const walk = (n) => {
    for (const c of n.childNodes) {
      if (c.nodeType === 3) s += c.data.replace(/\u00a0/g, ' ');
      else if (c.nodeName === 'BR') s += '\n';
      else if (c.nodeType === 1) { const b = isBlock(c) && s && !s.endsWith('\n'); if (b) s += '\n'; walk(c); }
    }
  };
  walk(el);
  return s.replace(/\r\n?/g, '\n');
}

/** A list, its sub-lists indented under their items. */
function list(el, ctx) {
  const ordered = el.nodeName === 'OL';
  let n = ordered ? parseInt(el.getAttribute('start') || '1', 10) || 1 : 0;
  const items = [];
  for (const li of el.children) {
    if (li.nodeName === 'UL' || li.nodeName === 'OL') { // a sub-list straight inside a list (invalid, but common)
      const sub = list(li, ctx);
      if (sub && items.length) items[items.length - 1] += '\n' + sub.split('\n').map((l) => (l ? '   ' + l : l)).join('\n');
      else if (sub) items.push(sub);
      continue;
    }
    if (li.nodeName !== 'LI') continue;
    const marker = ordered ? `${n++}. ` : '- ';
    const pad = ' '.repeat(marker.length);
    // Paragraphs and sub-lists inside an item stay together: a tight list.
    const parts = blocks(li, ctx);
    const loose = parts.filter((p) => !/^(\s*([-*+]|\d+[.)]) )/.test(p)).length > 1;
    let task = '';
    const box = li.querySelector(':scope > input[type=checkbox], :scope > p > input[type=checkbox]');
    if (box) task = box.checked || box.hasAttribute('checked') ? '[x] ' : '[ ] ';
    const body = (parts.length ? parts : ['']).join(loose ? '\n\n' : '\n');
    items.push(marker + task + body.split('\n').map((l, i) => (i && l ? pad + l : l)).join('\n'));
  }
  if (!items.length) return '';
  ctx.rich = true;
  return items.join('\n');
}

/** A table: the first row is the header; cells keep their inline formatting, line breaks become <br>. */
function table(el, ctx) {
  const rows = [...el.rows].filter((r) => r.closest('table') === el);
  // A table with a table inside is page layout, not data.
  if (!rows.length || el.querySelector('table')) return blocks(el.tBodies[0] || el, ctx);
  const grid = rows.map((r) => {
    const cells = [];
    for (const c of r.cells) {
      const parts = blocks(c, ctx).map((p) => p.replace(/\\\n/g, '<br>').replace(/\n/g, ' '));
      cells.push(parts.join('<br>').replace(/\|/g, '\\|').trim());
      for (let k = 1; k < (c.colSpan || 1); k++) cells.push('');
    }
    return cells;
  });
  const width = Math.max(...grid.map((r) => r.length));
  // A single cell is just its text.
  if (grid.length === 1 && width === 1) return grid[0][0] ? [grid[0][0]] : [];
  // Rows that are empty all the way across are left out (spreadsheets copy them).
  const kept = grid.filter((r, i) => i === 0 || r.some((c) => c));
  for (const r of kept) while (r.length < width) r.push('');
  ctx.rich = true;
  const line = (r) => '| ' + r.map((c) => c || ' ').join(' | ') + ' |';
  return [[line(kept[0]), '|' + ' --- |'.repeat(width), ...kept.slice(1).map(line)].join('\n')];
}

// ---------------------------------------------------------------- clean-up of Word and Google Docs HTML

/** Word writes lists as paragraphs with an mso-list style and a typed marker: they become real lists. */
function wordLists(root) {
  const isItem = (p) => p?.nodeType === 1 && /mso-list:\s*l\d+\s+level\d+/i.test(p.getAttribute('style') || '');
  for (const p of [...root.querySelectorAll('p')]) {
    if (!p.isConnected || !isItem(p) || isItem(prevElement(p))) continue;
    // A run of list paragraphs, nested by their level.
    const run = [];
    for (let q = p; isItem(q); q = nextElement(q)) run.push(q);
    const top = document.createElement('div');
    const stack = [];
    for (const q of run) {
      const level = +/level(\d+)/i.exec(q.getAttribute('style'))[1];
      const ignore = q.querySelector('[style*="mso-list:Ignore"], [style*="mso-list: Ignore"]');
      const marker = (ignore?.textContent || '').replace(/\u00a0/g, ' ').trim();
      ignore?.remove();
      const ordered = /^(\d+|[a-z]|[ivxlc]+)[.)]$/i.test(marker);
      while (stack.length > level) stack.pop();
      while (stack.length < level) {
        const l = document.createElement(ordered ? 'ol' : 'ul');
        const parentLi = stack.length ? stack[stack.length - 1].lastElementChild : null;
        if (stack.length && !parentLi) stack[stack.length - 1].appendChild(document.createElement('li'));
        (stack.length ? stack[stack.length - 1].lastElementChild : top).appendChild(l);
        if (ordered && /^\d+/.test(marker)) l.setAttribute('start', parseInt(marker, 10));
        stack.push(l);
      }
      const li = document.createElement('li');
      li.append(...q.childNodes);
      stack[stack.length - 1].appendChild(li);
    }
    run[0].replaceWith(...top.childNodes);
    for (const q of run.slice(1)) q.remove();
  }
}
const prevElement = (n) => { let p = n.previousSibling; while (p && p.nodeType === 3 && !p.data.trim()) p = p.previousSibling; return p; };
const nextElement = (n) => { let p = n.nextSibling; while (p && p.nodeType === 3 && !p.data.trim()) p = p.nextSibling; return p; };

function clean(root) {
  // Comments (Word's conditional ones too) and Office's own tags such as <o:p>.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.remove();
  for (const el of [...root.querySelectorAll('*')]) if (el.nodeName.includes(':')) el.replaceWith(...el.childNodes);
  wordLists(root);
}

// ---------------------------------------------------------------- the whole paste

/** True for HTML a code editor or terminal puts on the clipboard: colours on preformatted text. */
function looksLikeCode(body) {
  if (body.querySelector('p, h1, h2, h3, h4, h5, h6, li, table, blockquote, a[href]')) return false;
  const pre = [...body.querySelectorAll('*')].some((e) => /pre/.test(style(e, 'white-space')) || /monospace|consolas|courier|cascadia|menlo/i.test(style(e, 'font-family')));
  return pre || !!body.querySelector('pre');
}

/**
 * Markdown for the clipboard's HTML, or null when the plain text is the better paste. `base` is the
 * address of the page it was copied from, if known.
 */
export function htmlToMarkdown(html, base = null) {
  if (!html || !/<[a-z]/i.test(html)) return null;
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  if (!body || looksLikeCode(body)) return null;
  clean(body);
  const ctx = { rich: false, base };
  const md = blocks(body, ctx).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  return ctx.rich && md ? md : null;
}

/** True when pasted Markdown needs lines of its own: more than one block, or a heading, list, table… */
export const isBlockMarkdown = (md) => md.includes('\n') || /^(#{1,6} |> ?|[-*+] |\d+[.)] |\||```|~~~|---$)/.test(md);

/** True when the paste at `pos` goes into code, where Markdown means nothing. */
export function inCodeAt(tree, pos) {
  for (let n = tree.resolveInner(pos, -1); n; n = n.parent) if (/^(FencedCode|CodeBlock|InlineCode|CodeText|HTMLBlock|Comment)$/.test(n.name)) return true;
  return false;
}
