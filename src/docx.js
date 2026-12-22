// File › Export as Word (.docx): the note's Markdown turned into a Word document
// with real headings, lists, tables, links, code and pictures. Mermaid diagrams go
// in as pictures; math goes in as its TeX source (Word has no TeX).
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, ExternalHyperlink, Table, TableRow, TableCell,
  WidthType, BorderStyle, ImageRun, FootnoteReferenceRun, AlignmentType, LevelFormat, ShadingType
} from 'docx';
import { convertFileSrc } from '@tauri-apps/api/core';
import * as P from './platform.js';
import { findPicture, waitReason } from './livepreview.js';
import { markdownTokens } from './print.js';
import { mermaidSvg } from './mathdiag.js';

const MONO = 'Consolas';
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

/**
 * Picture bytes and size for an address in the note at `path` (local files the note may show).
 * It's drawn and read back: the app's content policy doesn't let a page read files itself, and
 * Word doesn't take every format (SVG, WebP).
 */
async function imageData(src, path) {
  if (/^(https?:)?\/\//i.test(src)) return null; // the app can't fetch from the internet
  try {
    const dir = path && P.dirName(path), file = await findPicture(src, dir), inNote = /^data:/i.test(src);
    if (P.isTauri && !inNote && (!file || waitReason(src, dir, path))) return null;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = file && P.isTauri ? convertFileSrc(file) : src;
    await img.decode();
    const w = img.naturalWidth || 300, h = img.naturalHeight || 150;
    const shrink = Math.min(1, 2400 / Math.max(w, h)); // sharp enough for a page
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * shrink)); c.height = Math.max(1, Math.round(h * shrink));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const jpg = /\.jpe?g$/i.test(file || src);
    const b64 = c.toDataURL(jpg ? 'image/jpeg' : 'image/png', 0.92).split(',')[1];
    return { data: Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)), type: jpg ? 'jpg' : 'png', ...fit(w, h) };
  } catch { return null; }
}

/** Scales to at most 6 inches wide (576 px at 96 dpi). */
const fit = (w, h) => (w > 576 ? { width: 576, height: Math.round((h * 576) / w) } : { width: w, height: h });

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
  let linkRuns = null;
  const push = (r) => (linkRuns ? linkRuns.push(r) : out.push(r));
  const style = (extra = {}) => ({ ...base, bold: st.bold || base.bold, italics: st.italics || base.italics, strike: st.strike, ...extra });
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
      case 'code_inline': push(new TextRun({ text: t.content, font: MONO, ...style(), shading: { type: ShadingType.CLEAR, fill: 'F1F3F5', color: 'auto' } })); break;
      case 'math_inline': push(new TextRun({ text: t.content, font: 'Cambria Math', ...style({ italics: true }) })); break;
      case 'softbreak': push(new TextRun({ text: ' ', ...style() })); break;
      case 'hardbreak': push(new TextRun({ break: 1 })); break;
      case 'link_open': st.link = t.attrGet('href'); linkRuns = []; break;
      case 'link_close':
        if (/^(https?:|mailto:)/i.test(st.link || '')) out.push(new ExternalHyperlink({ link: st.link, children: linkRuns }));
        else out.push(...linkRuns);
        linkRuns = null; st.link = null;
        break;
      // Word numbers them itself, and takes one mark per footnote: another use of it is just the number.
      case 'footnote_ref':
        if (t.meta.subId > 0) push(new TextRun({ text: String(t.meta.id + 1), ...style(), superScript: true }));
        else push(new FootnoteReferenceRun(t.meta.id + 1));
        break;
      case 'image': {
        const img = await imageData(t.attrGet('src') || '', path);
        if (img) push(new ImageRun({ data: img.data, type: img.type, transformation: { width: img.width, height: img.height } }));
        else push(new TextRun({ text: '[image: ' + (t.content || t.attrGet('src')) + ']', italics: true, color: '666666' }));
        break;
      }
      case 'html_inline': {
        if (/^<input[^>]*checkbox/i.test(t.content)) push(new TextRun({ text: /checked/i.test(t.content) ? '☑ ' : '☐ ', ...style() }));
        else if (/^<br\s*\/?>$/i.test(t.content)) push(new TextRun({ break: 1 }));
        break;
      }
      default: if (t.content) push(new TextRun({ text: t.content, ...style() }));
    }
  }
  return out;
}

const cellBorder = { style: BorderStyle.SINGLE, size: 4, color: 'C9CED6' };

/**
 * The document body (paragraphs and tables) for a list of block tokens. `starts` collects the first
 * number of each numbered list, `notes` the footnotes by number.
 */
async function blocks(tokens, path, starts = [], notes = {}) {
  const out = [];
  const lists = []; // stack of { ordered, ref }
  let quote = 0;
  let pendingCheck = null;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    switch (t.type) {
      case 'heading_open': {
        const level = Number(t.tag.slice(1)) - 1;
        out.push(new Paragraph({ heading: HEADINGS[level], children: await inlineRuns(tokens[i + 1].children, path) }));
        i += 2;
        break;
      }
      case 'paragraph_open': {
        const inline = tokens[i + 1];
        const runs = await inlineRuns(inline.children, path, quote ? { color: '4A5260' } : {});
        const list = lists[lists.length - 1];
        const inItem = t.hidden || (list && tokens[i - 1]?.type === 'list_item_open');
        const opts = { children: runs, spacing: { after: list ? 60 : 160 } };
        if (quote) Object.assign(opts, { indent: { left: 400 * quote }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: 'D0D7DE', space: 8 } } });
        if (list && inItem) {
          const level = Math.min(lists.length - 1, 8);
          if (pendingCheck !== null) { opts.children = [new TextRun({ text: pendingCheck ? '☑ ' : '☐ ' }), ...runs]; }
          Object.assign(opts, list.ordered ? { numbering: { reference: list.ref, level } } : { bullet: { level } });
          pendingCheck = null;
        } else if (list) {
          opts.indent = { left: 720 * lists.length };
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
      case 'blockquote_open': quote++; break;
      case 'blockquote_close': quote--; break;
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
        lines.forEach((l, k) => out.push(new Paragraph({
          children: [new TextRun({ text: l || ' ', font: MONO, size: 19 })],
          shading: { type: ShadingType.CLEAR, fill: 'F6F8FA', color: 'auto' },
          spacing: { after: k === lines.length - 1 ? 160 : 0, line: 260 },
          indent: { left: 120, right: 120 }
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
            row.push(new TableCell({
              children: [new Paragraph({ children: runs, alignment: align === 'center' ? AlignmentType.CENTER : align === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT })],
              shading: header ? { type: ShadingType.CLEAR, fill: 'F1F3F5', color: 'auto' } : undefined,
              margins: { top: 60, bottom: 60, left: 120, right: 120 },
              borders: { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder }
            }));
            i += 2;
          }
        }
        out.push(new Table({ rows, width: { size: 100, type: WidthType.PERCENTAGE } }));
        out.push(new Paragraph({ children: [] }));
        break;
      }
      case 'html_block':
        if (t.content.trim()) out.push(new Paragraph({ children: [new TextRun({ text: t.content.replace(/<[^>]+>/g, '').trim() })] }));
        break;
    }
  }
  return { body: out, starts, notes };
}

/** A .docx file (as bytes) for a note. */
export async function markdownToDocx(text, { title = '', path = '' } = {}) {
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
