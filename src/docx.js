// File › Export as Word (.docx): the note's Markdown turned into a Word document
// with real headings, lists, tables, links, code and pictures. Mermaid diagrams go
// in as pictures; math goes in as its TeX source (Word has no TeX).
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, ExternalHyperlink, Table, TableRow, TableCell,
  WidthType, BorderStyle, ImageRun, FootnoteReferenceRun, AlignmentType, LevelFormat, ShadingType
} from 'docx';
import * as P from './platform.js';
import { findPicture, waitReason } from './livepreview.js';
import { ALERT_COLOURS } from './extended.js';
import { hrefOf, imgTag, pictureOf, tagOf } from './html.js';
import { clean, codeLabel, markdownTokens } from './print.js';
import { mermaidSvg } from './mathdiag.js';

const MONO = 'Consolas';
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

/**
 * Picture bytes and size for an address in the note at `path`, when the note may show it.
 * It's drawn and read back: the app's content policy doesn't let a page read files itself, and
 * Word doesn't take every format (SVG, WebP).
 */
async function imageData(src, path) {
  try {
    if (/^(https?:)?\/\//i.test(src)) return await webImage(src, path);
    const dir = path && P.dirName(path), file = await findPicture(src, dir), inNote = /^data:/i.test(src);
    if (P.isTauri && !inNote && (!file || waitReason(src, dir, path))) return null;
    // JPEG XL goes in as JPEG: Word can't show it.
    return await drawn(file && P.isTauri ? P.pictureUrl(file) : src, /\.(jpe?g|jxl)$/i.test(file || src));
  } catch { return null; }
}

// Web pictures already asked for in this export, and the sites that didn't answer: a note with many
// pictures from a site that's down shouldn't wait for each of them.
let webDone = new Map(), webDown = new Set();

/** A picture from the web, downloaded by ForgePad, when the note may show those. */
async function webImage(src, path) {
  if (!P.isTauri || waitReason(src, path && P.dirName(path), path)) return null;
  const url = new URL(src, 'https://x/').href, { host } = new URL(url);
  if (!webDone.has(url)) {
    if (webDown.has(host)) return null;
    webDone.set(url, await P.fetchPicture(url).then(
      ({ mime, data }) => drawn(`data:${mime};base64,${data}`, mime === 'image/jpeg'),
      (e) => { if (/error sending request|timed out/i.test(String(e))) webDown.add(host); return null; }
    ).catch(() => null));
  }
  return webDone.get(url);
}

/** The picture at an address the page can read, as JPEG or PNG. */
async function drawn(address, jpg) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = address;
  await img.decode();
  const w = img.naturalWidth || 300, h = img.naturalHeight || 150;
  const shrink = Math.min(1, 2400 / Math.max(w, h)); // sharp enough for a page
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * shrink)); c.height = Math.max(1, Math.round(h * shrink));
  const g = c.getContext('2d');
  if (jpg) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); } // JPEG has no transparency
  g.drawImage(img, 0, 0, c.width, c.height);
  const b64 = c.toDataURL(jpg ? 'image/jpeg' : 'image/png', 0.92).split(',')[1];
  return { data: Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), type: jpg ? 'jpg' : 'png', ...fit(w, h) };
}

/** Scales to at most 6 inches wide (576 px at 96 dpi). */
const fit = (w, h) => (w > 576 ? { width: 576, height: Math.round((h * 576) / w) } : { width: w, height: h });

/** A picture's size with the width or height its <img> tag asks for (percentages are of the page's 6 inches). */
function sized(img, { width = '', height = '' } = {}) {
  const px = (v) => (v.endsWith('%') ? parseFloat(v) * 5.76 : parseFloat(v)) || 0;
  let w = px(width), h = height.endsWith('%') ? 0 : px(height);
  if (!w && !h) return { width: img.width, height: img.height };
  w ||= (h * img.width) / img.height;
  h ||= (w * img.height) / img.width;
  const shrink = Math.min(1, 576 / w);
  return { width: Math.max(1, Math.round(w * shrink)), height: Math.max(1, Math.round(h * shrink)) };
}

/** A picture, or its description when it can't be put in. */
async function pictureRun(p, path) {
  const img = await imageData(p.src, path);
  if (img) return new ImageRun({ data: img.data, type: img.type, transformation: sized(img, p) });
  return new TextRun({ text: '[image: ' + (p.alt || p.src) + ']', italics: true, color: '666666' });
}

// How text inside each HTML tag looks in Word.
const TAG_LOOK = {
  b: { bold: true }, strong: { bold: true }, i: { italics: true }, em: { italics: true }, cite: { italics: true },
  s: { strike: true }, del: { strike: true }, strike: { strike: true }, u: { underline: {} }, ins: { underline: {} },
  sub: { subScript: true }, sup: { superScript: true }, small: { size: 18 },
  mark: { shading: { type: ShadingType.CLEAR, fill: 'FFF0A6', color: 'auto' } },
  kbd: { font: MONO, shading: { type: ShadingType.CLEAR, fill: 'F1F3F5', color: 'auto' } },
  code: { font: MONO, shading: { type: ShadingType.CLEAR, fill: 'F1F3F5', color: 'auto' } }
};
const ALIGN = { center: AlignmentType.CENTER, right: AlignmentType.RIGHT, left: AlignmentType.LEFT, justify: AlignmentType.JUSTIFIED };
const isLink = (url) => /^(https?:|mailto:)/i.test(url || '');

/** A Mermaid diagram as a PNG (drawn at 2x for sharpness). */
async function diagramPng(code) {
  const svg = await mermaidSvg(code, true);
  const box = document.createElement('div');
  box.innerHTML = svg;
  const el = box.querySelector('svg');
  const vb = el.viewBox?.baseVal;
  const w = Math.round(vb?.width || 600), h = Math.round(vb?.height || 400);
  el.setAttribute('width', w); el.setAttribute('height', h);
  el.style.maxWidth = '';
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(el));
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const c = document.createElement('canvas');
  c.width = w * 2; c.height = h * 2;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  const b64 = c.toDataURL('image/png').split(',')[1];
  return { data: Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), type: 'png', ...fit(w, h) };
}

/** Runs for an inline token's children. */
async function inlineRuns(children, path, base = {}) {
  const out = [];
  const st = { bold: false, italics: false, strike: false, link: null };
  const tags = []; // HTML tags open around the text
  let linkRuns = null;
  const push = (r) => (linkRuns ? linkRuns.push(r) : out.push(r));
  const style = (extra = {}) => ({ ...base, bold: st.bold || base.bold, italics: st.italics || base.italics, strike: st.strike || base.strike, ...Object.assign({}, ...tags.map((n) => TAG_LOOK[n])), ...extra });
  const endLink = () => {
    if (!linkRuns) return;
    if (isLink(st.link)) out.push(new ExternalHyperlink({ link: st.link, children: linkRuns }));
    else out.push(...linkRuns);
    linkRuns = null; st.link = null;
  };
  for (const t of children || []) {
    switch (t.type) {
      case 'text': {
        // [[Wiki links]] become their shown text.
        const text = t.content.replace(/\[\[([^[\]\n|]+?)(?:\|([^[\]\n]+?))?\]\]/g, (m, a, b) => (b || a).trim());
        push(new TextRun({ text, ...style(), ...(linkRuns ? { style: 'Hyperlink' } : {}) }));
        break;
      }
      case 'strong_open': st.bold = true; break;
      case 'strong_close': st.bold = false; break;
      case 'em_open': st.italics = true; break;
      case 'em_close': st.italics = false; break;
      case 's_open': st.strike = true; break;
      case 's_close': st.strike = false; break;
      case 'mark_open': case 'sub_open': case 'sup_open': tags.push(t.tag); break;
      case 'mark_close': case 'sub_close': case 'sup_close': tags.splice(tags.lastIndexOf(t.tag), 1); break;
      case 'code_inline': push(new TextRun({ text: t.content, font: MONO, ...style(), shading: { type: ShadingType.CLEAR, fill: 'F1F3F5', color: 'auto' } })); break;
      case 'math_inline': push(new TextRun({ text: t.content, font: 'Cambria Math', ...style({ italics: true }) })); break;
      case 'softbreak': push(new TextRun({ text: ' ', ...style() })); break;
      case 'hardbreak': push(new TextRun({ break: 1 })); break;
      case 'link_open': st.link = t.attrGet('href'); linkRuns = []; break;
      case 'link_close':
        endLink();
        break;
      // Word numbers them itself, and takes one mark per footnote: another use of it is just the number.
      case 'footnote_ref':
        if (t.meta.subId > 0) push(new TextRun({ text: String(t.meta.id + 1), ...style(), superScript: true }));
        else push(new FootnoteReferenceRun(t.meta.id + 1));
        break;
      case 'image': {
        push(await pictureRun({ src: t.attrGet('src') || '', alt: t.content }, path));
        break;
      }
      case 'html_inline': {
        if (/^<input[^>]*checkbox/i.test(t.content)) push(new TextRun({ text: /checked/i.test(t.content) ? '☑ ' : '☐ ', ...style() }));
        else {
          const tag = tagOf(t.content), pic = imgTag(t.content);
          if (pic) push(await pictureRun(pic, path));
          else if (tag?.name === 'br') push(new TextRun({ break: 1 }));
          else if (tag?.name === 'a') { endLink(); if (!tag.close) { st.link = hrefOf(t.content); linkRuns = []; } }
          else if (tag && TAG_LOOK[tag.name]) {
            if (!tag.close) tags.push(tag.name);
            else if (tags.includes(tag.name)) tags.splice(tags.lastIndexOf(tag.name), 1);
          }
        }
        break;
      }
      default: if (t.content) push(new TextRun({ text: t.content, ...style() }));
    }
  }
  endLink(); // an <a> that was never closed
  return out;
}

const BLOCK = /^(div|p|center|figure|figcaption|h[1-6]|ul|ol|li|dl|dt|dd|table|blockquote|pre|details|summary|section|article|header|footer|main|aside|nav|address|hr)$/;

/**
 * Paragraphs and tables for a block of HTML in the note. `aligns` are the alignments of the <div>s
 * open around it.
 */
async function htmlBlocks(html, path, starts, aligns, quote = 0) {
  const body = new DOMParser().parseFromString(clean(html), 'text/html').body;
  const out = [];
  let runs = [], link = null;
  const push = (r) => (link || runs).push(r);
  const walk = async (el, look, para) => {
    const flush = () => {
      if (runs.length) out.push(new Paragraph({ spacing: { after: 160 }, ...para, children: runs }));
      runs = [];
      // A list item's number or bullet is for its first paragraph.
      if (para.numbering || para.bullet) para = { ...para, numbering: undefined, bullet: undefined, indent: { left: 720 * para.depth } };
    };
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        if (look.pre) n.data.replace(/^\n|\n$/g, '').split('\n').forEach((text, k) => push(new TextRun({ text, ...look, ...(k ? { break: 1 } : {}) })));
        else {
          const text = n.data.replace(/\s+/g, ' ');
          if (text !== ' ' || runs.length || link?.length) push(new TextRun({ text, ...look }));
        }
        continue;
      }
      if (n.nodeType !== 1) continue;
      const name = n.localName;
      if (name === 'br') { push(new TextRun({ break: 1 })); continue; }
      if (name === 'img') { if (n.getAttribute('src')) push(await pictureRun(pictureOf(n), path)); continue; }
      if (name === 'input') { if (n.type === 'checkbox') push(new TextRun({ text: n.hasAttribute('checked') ? '☑ ' : '☐ ', ...look })); continue; }
      if (name === 'a' && isLink(n.getAttribute('href')) && !link && !n.querySelector('p,div,table,ul,ol,h1,h2,h3,h4,h5,h6')) {
        link = [];
        await walk(n, { ...look, style: 'Hyperlink' }, para);
        const children = link;
        link = null;
        runs.push(new ExternalHyperlink({ link: n.getAttribute('href'), children }));
        continue;
      }
      if (!BLOCK.test(name)) { await walk(n, { ...look, ...TAG_LOOK[name] }, para); continue; }
      flush();
      const align = ALIGN[name === 'center' ? 'center' : n.getAttribute('align')?.toLowerCase()];
      const inner = { ...para, ...(align ? { alignment: align } : {}) };
      let innerLook = look;
      if (/^h[1-6]$/.test(name)) inner.heading = HEADINGS[name[1] - 1];
      else if (name === 'summary' || name === 'dt') innerLook = { ...look, bold: true };
      else if (name === 'pre') { innerLook = { ...look, font: MONO, size: 19, pre: true }; inner.shading = { type: ShadingType.CLEAR, fill: 'F6F8FA', color: 'auto' }; }
      else if (name === 'blockquote' || name === 'dd') inner.indent = { left: (para.indent?.left || 0) + 400 };
      else if (name === 'ul' || name === 'ol') {
        inner.depth = (para.depth || 0) + 1;
        inner.list = name === 'ol' ? { reference: 'num' + (starts.push(parseInt(n.getAttribute('start'), 10) || 1) - 1) } : null;
      } else if (name === 'li') {
        const level = Math.min((para.depth || 1) - 1, 8);
        inner.depth = level + 1;
        inner.spacing = { after: 60 };
        delete inner.indent;
        if (para.list) inner.numbering = { ...para.list, level }; else inner.bullet = { level };
      } else if (name === 'hr') {
        out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D0D7DE', space: 1 } }, spacing: { after: 200 } }));
        continue;
      } else if (name === 'table') {
        const rows = [];
        for (const r of n.rows) {
          const cells = [];
          for (const c of r.cells) {
            const at = ALIGN[(c.getAttribute('align') || r.getAttribute('align') || '').toLowerCase()], head = c.localName === 'th', from = out.length;
            await walk(c, head ? { ...look, bold: true } : look, { alignment: at, spacing: { after: 0 } });
            if (runs.length) out.push(new Paragraph({ children: runs, alignment: at }));
            runs = [];
            const inside = out.splice(from);
            cells.push(tableCell(inside.length && inside.at(-1) instanceof Paragraph ? inside : [...inside, new Paragraph('')], head, { columnSpan: c.colSpan, rowSpan: c.rowSpan }));
          }
          if (cells.length) rows.push(new TableRow({ children: cells }));
        }
        if (rows.length) out.push(new Table({ rows, alignment: align || para.alignment, width: { size: 100, type: WidthType.PERCENTAGE } }), new Paragraph({ children: [] }));
        continue;
      }
      await walk(n, innerLook, inner);
      if (runs.length) out.push(new Paragraph({ spacing: { after: 160 }, ...inner, children: runs }));
      runs = [];
    }
  };
  const para = { alignment: aligns.at(-1), ...(quote ? { indent: { left: 400 * quote } } : {}) };
  await walk(body, {}, para);
  if (runs.length) out.push(new Paragraph({ spacing: { after: 160 }, ...para, children: runs }));
  // A <div align> closed further on, with Markdown between, aligns that too.
  for (const m of html.replace(/<!--[^]*?-->/g, '').matchAll(/<(\/?)(div|center)(?=[\s/>])([^>]*)>/gi)) {
    if (m[1]) aligns.pop();
    else aligns.push(ALIGN[m[2].toLowerCase() === 'center' ? 'center' : /\balign\s*=\s*["']?(\w+)/i.exec(m[3])?.[1].toLowerCase()] || aligns.at(-1));
  }
  return out;
}

const cellBorder = { style: BorderStyle.SINGLE, size: 4, color: 'C9CED6' };
const tableCell = (children, header, more = {}) => new TableCell({
  children, ...more,
  shading: header ? { type: ShadingType.CLEAR, fill: 'F1F3F5', color: 'auto' } : undefined,
  margins: { top: 60, bottom: 60, left: 120, right: 120 },
  borders: { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder }
});

/**
 * The document body (paragraphs and tables) for a list of block tokens. `starts` collects the first
 * number of each numbered list, `notes` the footnotes by number.
 */
async function blocks(tokens, path, starts = [], notes = {}) {
  const out = [];
  const lists = []; // stack of { ordered, ref }
  const aligns = []; // of the <div>s open around the text
  let quote = 0;
  let box = null; // the colour of the "> [!NOTE]" box around the text
  let pendingCheck = null;
  // Where the text of the quote or list item around a block starts.
  const textStart = () => (lists.length ? (quote ? 400 * quote + 200 + 260 * (lists.length - 1) + 360 : 720 * lists.length) : 400 * quote);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    switch (t.type) {
      case 'heading_open': {
        const level = Number(t.tag.slice(1)) - 1;
        out.push(new Paragraph({ heading: HEADINGS[level], alignment: aligns.at(-1), children: await inlineRuns(tokens[i + 1].children, path) }));
        i += 2;
        break;
      }
      case 'paragraph_open': {
        const inline = tokens[i + 1];
        const runs = await inlineRuns(inline.children, path, t.meta?.alertTitle ? { bold: true, color: box } : quote && !box ? { color: '4A5260' } : {});
        const list = lists[lists.length - 1];
        const inItem = t.hidden || (list && tokens[i - 1]?.type === 'list_item_open');
        const opts = { children: runs, spacing: { after: list ? 60 : 160 }, alignment: aligns.at(-1) };
        if (quote) Object.assign(opts, { indent: { left: 400 * quote }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: box || 'D0D7DE', space: 8 } } });
        if (list && inItem) {
          const level = Math.min(lists.length - 1, 8);
          if (pendingCheck !== null) { opts.children = [new TextRun({ text: pendingCheck ? '☑ ' : '☐ ' }), ...runs]; }
          Object.assign(opts, list.ordered ? { numbering: { reference: list.ref, level } } : { bullet: { level } });
          pendingCheck = null;
        } else if (list) {
          opts.indent = { left: 720 * lists.length };
        }
        if (quote && list) {
          // A list in a quote. Word draws the bar beside the bullet, so it's set further out by as much
          // as the bullet is in (31 points at most), to stay in line with the rest of the quote's.
          const start = 200 + 260 * (lists.length - 1), item = !!(opts.numbering || opts.bullet), text = start + 360;
          opts.indent = { left: 400 * quote + text, ...(item ? { hanging: 360 } : {}) };
          opts.border.left.space = Math.min(31, 8 + (item ? start : text) / 20);
        }
        out.push(new Paragraph(opts));
        i += 2;
        break;
      }
      case 'bullet_list_open': lists.push({ ordered: false }); break;
      case 'ordered_list_open': starts.push(Number(t.attrGet('start') ?? 1)); lists.push({ ordered: true, ref: 'num' + (starts.length - 1) }); break;
      case 'bullet_list_close': case 'ordered_list_close': lists.pop(); break;
      case 'list_item_open': {
        // "- [ ] task": the print renderer turned it into a checkbox html token.
        const inline = tokens[i + 2];
        const first = inline?.children?.[0];
        if (first?.type === 'html_inline' && /checkbox/i.test(first.content)) { pendingCheck = /checked/i.test(first.content); inline.children.shift(); }
        break;
      }
      case 'blockquote_open': quote++; if (t.meta?.alert) box = ALERT_COLOURS[t.meta.alert].slice(1); break;
      case 'blockquote_close': if (!--quote) box = null; break;
      case 'fence': case 'code_block': {
        const info = (t.info || '').trim().split(/\s/)[0].toLowerCase();
        if (info === 'mermaid') {
          try {
            const img = await diagramPng(t.content);
            out.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ data: img.data, type: 'png', transformation: { width: img.width, height: img.height } })] }));
            break;
          } catch { /* fall through: show the source */ }
        }
        const lines = t.content.replace(/\n$/, '').split('\n');
        const left = textStart() + 120, list = lists.at(-1);
        // An item that starts with code has no paragraph to carry its number or bullet: the first line does.
        const level = Math.min(lists.length - 1, 8);
        let item = list && tokens[i - 1]?.type === 'list_item_open'
          ? { ...(list.ordered ? { numbering: { reference: list.ref, level } } : { bullet: { level } }), indent: { left, right: 120, hanging: 480 } } : {};
        if (t.type === 'fence') out.push(new Paragraph({
          children: [new TextRun({ text: codeLabel(t.info), size: 16, color: '5B6472' })],
          shading: { type: ShadingType.CLEAR, fill: 'F6F8FA', color: 'auto' },
          spacing: { after: 0, line: 260 }, indent: { left, right: 120 }, keepNext: true, ...item
        }));
        if (t.type === 'fence') item = {};
        lines.forEach((l, k) => out.push(new Paragraph({
          children: [new TextRun({ text: l || ' ', font: MONO, size: 19 })],
          shading: { type: ShadingType.CLEAR, fill: 'F6F8FA', color: 'auto' },
          spacing: { after: k === lines.length - 1 ? 160 : 0, line: 260 },
          indent: { left, right: 120 }, ...(k ? {} : item)
        })));
        break;
      }
      case 'math_block':
        out.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: t.content, font: 'Cambria Math', italics: true })], spacing: { after: 160 } }));
        break;
      case 'footnote_open': {
        const end = tokens.findIndex((x, k) => k > i && x.type === 'footnote_close');
        const inside = (await blocks(tokens.slice(i + 1, end), path, starts, notes)).body.filter((x) => x instanceof Paragraph);
        notes[t.meta.id + 1] = { children: inside.length ? inside : [new Paragraph('')] };
        i = end;
        break;
      }
      case 'hr':
        out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D0D7DE', space: 1 } }, spacing: { after: 200 } }));
        break;
      case 'table_open': {
        const rows = [];
        let row = null, header = false;
        for (i++; i < tokens.length && tokens[i].type !== 'table_close'; i++) {
          const x = tokens[i];
          if (x.type === 'thead_open') header = true;
          else if (x.type === 'thead_close') header = false;
          else if (x.type === 'tr_open') row = [];
          else if (x.type === 'tr_close') { rows.push(new TableRow({ children: row, tableHeader: header })); row = null; }
          else if (x.type === 'th_open' || x.type === 'td_open') {
            const align = /text-align:(\w+)/.exec(x.attrGet('style') || '')?.[1];
            const runs = await inlineRuns(tokens[i + 1].children, path, header ? { bold: true } : {});
            row.push(tableCell([new Paragraph({ children: runs, alignment: ALIGN[align] || AlignmentType.LEFT })], header));
            i += 2;
          }
        }
        out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
        out.push(new Paragraph({ children: [] }));
        break;
      }
      case 'html_block':
        out.push(...await htmlBlocks(t.content, path, starts, aligns, quote));
        break;
    }
  }
  return { body: out, starts, notes };
}

/** A .docx file (as bytes) for a note. */
export async function markdownToDocx(text, { title = '', path = '' } = {}) {
  webDone = new Map(); webDown = new Set();
  const { body, starts, notes } = await blocks(markdownTokens(text), path);
  const levels = (start) => Array.from({ length: 9 }, (_, l) => ({
    level: l, start, format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN][l % 3],
    text: `%${l + 1}.`, alignment: AlignmentType.START,
    style: { paragraph: { indent: { left: 720 * (l + 1), hanging: 360 } } }
  }));
  const doc = new Document({
    title, creator: 'ForgePad', footnotes: notes,
    styles: {
      default: { document: { run: { font: 'Calibri', size: 22 } } },
      characterStyles: [{ id: 'Hyperlink', name: 'Hyperlink', run: { color: '0B62C4', underline: {} } }]
    },
    numbering: { config: (starts.length ? starts : [1]).map((start, k) => ({ reference: 'num' + k, levels: levels(start) })) },
    sections: [{ properties: {}, children: body.length ? body : [new Paragraph('')] }]
  });
  return Packer.toBase64String(doc);
}
