// Canvas: a free-form board for .canvas files (the open JSON Canvas 1.0 format,
// https://jsoncanvas.org, the same files Obsidian uses). The file's JSON stays the
// tab's document, so saving, undo, hot exit, sync and secure folders work as for
// any other file; this view just draws it and writes changes back as JSON.
import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { askHtml, noPicture, pictureAnswerClick, pictureDecision, picturePath, pictureSrc, waitReason } from './livepreview.js';
import { convertFileSrc } from '@tauri-apps/api/core';
import * as P from './platform.js';
import { mathPlugin, finishHtml } from './mathdiag.js';
import { cardEditor } from './cardeditor.js';
import { extendedMarkdown } from './extended.js';
import { htmlTags, sizeStyle } from './html.js';
import { withoutProperties } from './frontmatter.js';

const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
md.use(mathPlugin).use(footnote).use(htmlTags).use(extendedMarkdown);
// A card isn't a page to jump around in: its footnotes are numbered, without links.
md.renderer.rules.footnote_ref = (tokens, i) => `<sup>${tokens[i].meta.id + 1}</sup>`;
md.renderer.rules.footnote_anchor = () => '';
// Pictures are found from the folder of the canvas (or of the note a card shows), and follow the
// "Pictures from the web" preference and the answers for this canvas.
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const t = tokens[idx], src = t.attrGet('src') || '', title = t.attrGet('title'), e = md.utils.escapeHtml;
  const alt = self.renderInlineAsText(t.children || [], options, env), why = waitReason(src, env.dir, env.path || '');
  if (why.endsWith('?')) return askHtml(src, alt, why.slice(0, -1));
  if (why) return `<span class="cv-hintline">[image: ${e(alt || src)}]</span>`;
  return `<img src="${e(pictureSrc(src, env.dir))}" alt="${e(alt)}"${title ? ` title="${e(title)}"` : ''}${t.meta ? ` style="${sizeStyle(t.meta)}"` : ''} data-src="${e(src)}">`;
};

/** Says so in place of a card's picture whose file isn't there. Returns `dir`, the folder they're found from. */
function missing(box, dir) {
  box.addEventListener('error', (e) => { if (e.target.dataset?.src && picturePath(e.target.dataset.src, dir)) e.target.replaceWith(noPicture(e.target.dataset.src, e.target.alt, dir)); }, true);
  return dir;
}

/** Spec colours "1"–"6", with names (shown in the menu, so colour isn't the only cue). */
export const COLORS = [
  { id: '1', name: 'Red', hex: '#e5534b' },
  { id: '2', name: 'Orange', hex: '#e0823d' },
  { id: '3', name: 'Yellow', hex: '#d4b63a' },
  { id: '4', name: 'Green', hex: '#57ab5a' },
  { id: '5', name: 'Cyan', hex: '#39c5cf' },
  { id: '6', name: 'Purple', hex: '#a371f7' }
];
// Only "#rgb", "#rgba", "#rrggbb" or "#rrggbbaa" are used from a file: the colour ends up
// inside SVG markup, so anything else could inject HTML.
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const colorHex = (c) => (!c ? '' : HEX.test(c) ? c : COLORS.find((x) => x.id === c)?.hex || '');
const colorName = (c) => (!c ? 'No colour' : /^#/.test(c) ? c : COLORS.find((x) => x.id === c)?.name || c);
const IMG = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
const SIDES = ['top', 'right', 'bottom', 'left'];
const OUT = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] }; // away from the card
const HEAD = 13; // length of an arrowhead
const svgEl = (tag, cls, attrs = {}) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  el.setAttribute('class', cls);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

/** Outline entries for a canvas: groups, with the cards inside them indented. */
export function canvasOutline(text) {
  let d;
  try { d = JSON.parse(text); } catch { return []; }
  const nodes = Array.isArray(d?.nodes) ? d.nodes : [];
  const title = (n) => n.type === 'group' ? (n.label || 'Group')
    : n.type === 'file' ? (n.file || '').split('/').pop()
    : n.type === 'link' ? n.url
    : ((n.text || '').split('\n').find((l) => l.trim()) || 'Empty card').replace(/^[>\-\s]+/, '').replace(/[*_`#]/g, '').trim().slice(0, 80) || 'Card';
  const inside = (n, g) => n.x >= g.x && n.y >= g.y && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height;
  const groups = nodes.filter((n) => n.type === 'group').sort((a, b) => a.y - b.y || a.x - b.x);
  const cards = nodes.filter((n) => n.type !== 'group').sort((a, b) => a.y - b.y || a.x - b.x);
  const out = [];
  const used = new Set();
  for (const g of groups) {
    out.push({ id: g.id, text: title(g), level: 1 });
    for (const c of cards) if (!used.has(c.id) && inside(c, g)) { used.add(c.id); out.push({ id: c.id, text: title(c), level: 2 }); }
  }
  for (const c of cards) if (!used.has(c.id)) out.push({ id: c.id, text: title(c), level: 1 });
  return out;
}

export const EMPTY_CANVAS = '{\n  "nodes": [],\n  "edges": []\n}\n';

export class CanvasView {
  /**
   * host: element to draw in. api: { getText(), setText(json), undo(), redo(),
   * vault(), openPath(abs), flash(msg) }
   */
  constructor(host, api) {
    this.api = api;
    this.el = document.createElement('div');
    this.el.className = 'cv';
    this.el.tabIndex = 0;
    this.el.hidden = true;
    this.el.innerHTML = `
      <div class="cv-tools">
        <button class="bt sm" data-a="text" title="Drag on the board to draw a new card">+ Card</button>
        <button class="bt sm" data-a="file" title="A card showing a vault file or image">+ File…</button>
        <button class="bt sm" data-a="link" title="A card for a web link">+ Link…</button>
        <button class="bt sm" data-a="group" title="A labelled box: wraps the selected cards, or drag on the board to draw one">+ Group</button>
        <span class="cv-sep"></span>
        <button class="bt sm" data-a="color" title="Colour of the selected cards or arrows">Colour ▾</button>
        <button class="bt sm" data-a="delete" title="Delete the selection (Del)">Delete</button>
        <span class="cv-sep"></span>
        <button class="bt sm" data-a="fit" title="Show everything (Shift+1)">Fit</button>
        <button class="bt sm" data-a="zoomout" title="Zoom out (Ctrl+−)">−</button>
        <span class="cv-zoom">100%</span>
        <button class="bt sm" data-a="zoomin" title="Zoom in (Ctrl+=)">+</button>
      </div>
      <div class="cv-board"><div class="cv-world"><svg class="cv-edges"><g class="cv-eg"></g></svg><div class="cv-nodes"></div><svg class="cv-edges cv-ends"></svg></div></div>
      <div class="cv-error" hidden></div>
      <div class="cv-drawhint" hidden></div>
      <div class="cv-hint">+ Card adds a card · drag the board to move around · Ctrl+wheel to zoom · drag a card’s side dot to another card for an arrow · drag an arrowhead to move it</div>`;
    host.appendChild(this.el);
    this.board = this.el.querySelector('.cv-board');
    this.world = this.el.querySelector('.cv-world');
    this.nodesEl = this.el.querySelector('.cv-nodes');
    this.edgesG = this.el.querySelector('.cv-eg');
    this.endsG = this.el.querySelector('.cv-ends');
    this.data = { nodes: [], edges: [] };
    this.sel = new Set();
    this.vp = { x: 0, y: 0, z: 1 };
    this.lastText = null;
    this.bind();
  }

  // ------------------------------------------------------------ show / load / save

  show(tab) {
    this.tab = tab;
    this.el.hidden = false;
    if (tab.canvasVp) this.vp = { ...tab.canvasVp };
    this.load(true);
    if (!tab.canvasVp) this.fit();
    this.el.focus();
  }
  hide() {
    if (this.tab) this.tab.canvasVp = { ...this.vp };
    this.el.hidden = true;
    this.tab = null;
    this.endEdit();
  }
  get visible() { return !this.el.hidden; }

  /** Re-reads the tab's JSON (after undo, a Source-mode edit or a reload). */
  load(force = false) {
    const text = this.api.getText();
    if (!force && text === this.lastText) return;
    this.lastText = text;
    const err = this.el.querySelector('.cv-error');
    try {
      const d = text.trim() ? JSON.parse(text) : { nodes: [], edges: [] };
      this.data = { ...d, nodes: Array.isArray(d.nodes) ? d.nodes : [], edges: Array.isArray(d.edges) ? d.edges : [] };
      err.hidden = true;
    } catch (e) {
      err.hidden = false;
      err.textContent = 'This canvas file has a JSON error, so it can’t be drawn. Switch to Source mode to fix it.\n\n' + e.message;
      this.data = { nodes: [], edges: [] };
    }
    for (const id of [...this.sel]) if (!this.byId(id) && !this.edgeById(id)) this.sel.delete(id);
    this.render();
  }

  /** Writes the board back to the tab as JSON (one undo step per change). */
  commit() {
    const out = { ...this.data, nodes: this.data.nodes, edges: this.data.edges };
    const text = JSON.stringify(out, null, '\t') + '\n';
    this.lastText = text;
    this.api.setText(text);
  }

  byId(id) { return this.data.nodes.find((n) => n.id === id); }
  edgeById(id) { return this.data.edges.find((e) => e.id === id); }

  // ------------------------------------------------------------ drawing

  applyVp() {
    this.world.style.transform = `translate(${this.vp.x}px, ${this.vp.y}px) scale(${this.vp.z})`;
    this.el.querySelector('.cv-zoom').textContent = Math.round(this.vp.z * 100) + '%';
    this.board.style.backgroundSize = `${24 * this.vp.z}px ${24 * this.vp.z}px`;
    this.board.style.backgroundPosition = `${this.vp.x}px ${this.vp.y}px`;
  }

  render() {
    this.applyVp();
    this.nodesEl.innerHTML = '';
    // Groups first so cards sit on top of them.
    const order = [...this.data.nodes].sort((a, b) => (a.type === 'group' ? 0 : 1) - (b.type === 'group' ? 0 : 1));
    for (const n of order) this.nodesEl.appendChild(this.nodeEl(n));
    this.renderEdges();
  }

  nodeEl(n) {
    const el = document.createElement('div');
    el.className = `cv-node cv-${n.type}` + (this.sel.has(n.id) ? ' sel' : '');
    el.dataset.id = n.id;
    Object.assign(el.style, { left: n.x + 'px', top: n.y + 'px', width: n.width + 'px', height: n.height + 'px' });
    const c = colorHex(n.color);
    if (c) el.style.setProperty('--cc', c);
    if (c) el.classList.add('colored');
    el.title = n.color ? colorName(n.color) : '';
    const body = document.createElement('div');
    body.className = 'cv-body';
    if (n.type === 'text') {
      body.innerHTML = md.render(n.text || '', { path: this.tab?.path || '', dir: missing(body, P.dirName(this.tab?.path || '')) }) || '<p class="cv-empty">Empty card</p>';
      if (/\$|```\s*(mermaid|math)/.test(n.text || '')) finishHtml(body, { light: false });
    }
    else if (n.type === 'group') {
      const lab = document.createElement('div');
      lab.className = 'cv-glabel';
      lab.textContent = n.label || 'Group';
      el.appendChild(lab);
    } else if (n.type === 'link') {
      let host = n.url;
      try { host = new URL(n.url).host; } catch { /* keep url */ }
      body.innerHTML = `<div class="cv-ftitle">🔗 ${esc(host)}</div><div class="cv-url">${esc(n.url)}</div><p class="cv-hintline">Double-click to open in your browser</p>`;
    } else if (n.type === 'file') this.fileBody(n, body);
    if (n.type !== 'group') el.appendChild(body);
    const grip = document.createElement('div');
    grip.className = 'cv-resize';
    el.appendChild(grip);
    if (n.type !== 'group') for (const s of SIDES) {
      const h = document.createElement('div');
      h.className = 'cv-handle ' + s;
      h.dataset.side = s;
      el.appendChild(h);
    }
    return el;
  }

  fileBody(n, body) {
    const vault = this.api.vault();
    // ".." worked out here: the file server doesn't take it.
    const abs = vault ? P.resolvePath(P.join(vault, n.file || '')) : n.file;
    const name = (n.file || '').split('/').pop();
    // A card whose path leads out of the vault ("../") shows its file only when that's allowed.
    const d = pictureDecision(this.tab?.path || '', 'local', abs);
    if (d !== 'show') {
      body.innerHTML = `<div class="cv-ftitle">${IMG.test(n.file || '') ? '🖼' : '📄'} ${esc(name)}</div>`
        + (d === 'ask' ? askHtml(n.file || '', '', 'outside') : '<p class="cv-hintline">Outside the vault: not shown</p>');
      return;
    }
    if (IMG.test(n.file || '')) {
      const img = document.createElement('img');
      img.alt = name;
      img.src = P.isTauri ? convertFileSrc(abs) : n.file;
      img.onerror = () => { body.innerHTML = `<div class="cv-ftitle">🖼 ${esc(name)}</div><p class="cv-hintline">Image not found</p>`; };
      body.classList.add('cv-img');
      body.appendChild(img);
      return;
    }
    body.innerHTML = `<div class="cv-ftitle">📄 ${esc(name)}</div><div class="cv-fbody">…</div>`;
    P.readText(abs).then((t) => {
      const box = body.querySelector('.cv-fbody');
      if (!box) return;
      if (/\.(md|markdown)$/i.test(name)) box.innerHTML = md.render(withoutProperties(t.slice(0, 20000)), { path: this.tab?.path || '', dir: missing(box, P.dirName(abs)) });
      else { box.textContent = t.slice(0, 4000); box.classList.add('mono'); }
    }).catch((e) => {
      const box = body.querySelector('.cv-fbody');
      if (box) box.textContent = String(e).includes('SECURE_LOCKED') ? '🔒 In a locked secure folder' : 'File not found';
    });
  }

  anchor(n, side) {
    const cx = n.x + n.width / 2, cy = n.y + n.height / 2;
    return { top: [cx, n.y], bottom: [cx, n.y + n.height], left: [n.x, cy], right: [n.x + n.width, cy] }[side] || [cx, cy];
  }
  /** Side of card `n` nearest to the world point p (where an arrow was dropped, #6). */
  nearestSide(n, p) {
    const d = { top: Math.abs(p.y - n.y), bottom: Math.abs(p.y - (n.y + n.height)), left: Math.abs(p.x - n.x), right: Math.abs(p.x - (n.x + n.width)) };
    return SIDES.reduce((a, b) => (d[b] < d[a] ? b : a));
  }
  /** Side of `a` facing `b`, when the file doesn't say. */
  facing(a, b) {
    const dx = (b.x + b.width / 2) - (a.x + a.width / 2), dy = (b.y + b.height / 2) - (a.y + a.height / 2);
    return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'bottom' : 'top');
  }
  /**
   * An arrow from p1 to p2, leaving and arriving straight out of the given sides (null = a
   * loose end). Returns the paths { line, heads }; the line stops inside each head, so it
   * never shows past the tip.
   */
  shape(p1, s1, p2, s2, startHead, endHead) {
    const d = Math.max(40, Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 3);
    const along = (p, u, n) => [p[0] + u[0] * n, p[1] + u[1] * n];
    const toward = (a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    const c1 = s1 ? along(p1, OUT[s1], d) : null, c2 = s2 ? along(p2, OUT[s2], d) : null;
    const u1 = OUT[s1] || toward(p1, c2 || p2), u2 = OUT[s2] || toward(p2, c1 || p1);
    const a = startHead ? along(p1, u1, HEAD - 3) : p1, b = endHead ? along(p2, u2, HEAD - 3) : p2;
    const head = (p, u) => {
      const tip = along(p, u, 1), base = along(p, u, HEAD), notch = along(p, u, HEAD - 3);
      return `M${tip} L${base[0] - u[1] * 6},${base[1] + u[0] * 6} L${notch} L${base[0] + u[1] * 6},${base[1] - u[0] * 6} Z`;
    };
    return { line: `M${a} C${c1 || a} ${c2 || b} ${b}`, heads: [startHead && head(p1, u1), endHead && head(p2, u2)].filter(Boolean).join(' ') };
  }
  hasHead(e, end) { return (end === 'to' ? e.toEnd || 'arrow' : e.fromEnd) === 'arrow'; }

  renderEdges() {
    this.edgesG.innerHTML = '';
    this.endsG.innerHTML = '';
    for (const e of this.data.edges) {
      const a = this.byId(e.fromNode), b = this.byId(e.toNode);
      if (!a || !b) continue;
      const s1 = OUT[e.fromSide] ? e.fromSide : this.facing(a, b), s2 = OUT[e.toSide] ? e.toSide : this.facing(b, a);
      const p1 = this.anchor(a, s1), p2 = this.anchor(b, s2);
      const { line, heads } = this.shape(p1, s1, p2, s2, this.hasHead(e, 'from'), this.hasHead(e, 'to'));
      const col = colorHex(e.color);
      const sel = this.sel.has(e.id) ? ' sel' : '';
      const g = svgEl('g', 'cv-e' + sel);
      g.dataset.edge = e.id;
      if (col) g.style.setProperty('--ec', col);
      const hit = svgEl('path', 'cv-ehit', { d: line });
      hit.dataset.edge = e.id;
      g.append(svgEl('path', 'cv-eglow', { d: line + ' ' + heads }), svgEl('path', 'cv-edge', { d: line }), svgEl('path', 'cv-ahead', { d: heads }), hit);
      this.edgesG.appendChild(g);
      if (e.label) {
        const t = svgEl('text', 'cv-elabel', { x: (p1[0] + p2[0]) / 2, y: (p1[1] + p2[1]) / 2 - 6 });
        t.textContent = e.label;
        g.appendChild(t);
      }
      // The ends to drag, above the cards: every arrowhead, and a plain end while its arrow is
      // selected. A plain end starts further out, to leave the card's dot free for new arrows.
      for (const [end, p, s] of [['from', p1, s1], ['to', p2, s2]]) {
        const u = OUT[s], head = this.hasHead(e, end);
        const at = (n) => ({ cx: p[0] + u[0] * n, cy: p[1] + u[1] * n });
        const grab = svgEl('g', 'cv-eend' + (head ? '' : ' plain') + sel);
        grab.dataset.edge = e.id;
        grab.dataset.end = end;
        grab.append(svgEl('circle', 'cv-egrab', { ...at(head ? 10 : 16), r: 10 }));
        if (!head) grab.append(svgEl('circle', 'cv-egrip', { ...at(16), r: 5 }));
        this.endsG.appendChild(grab);
      }
    }
  }

  // ------------------------------------------------------------ geometry helpers

  toWorld(cx, cy) {
    const r = this.board.getBoundingClientRect();
    return { x: (cx - r.left - this.vp.x) / this.vp.z, y: (cy - r.top - this.vp.y) / this.vp.z };
  }
  zoomAt(z, cx, cy) {
    const r = this.board.getBoundingClientRect();
    const nz = Math.min(3, Math.max(0.1, z));
    const px = cx ?? r.left + r.width / 2, py = cy ?? r.top + r.height / 2;
    const w = this.toWorld(px, py);
    this.vp.z = nz;
    this.vp.x = px - r.left - w.x * nz;
    this.vp.y = py - r.top - w.y * nz;
    this.applyVp();
  }
  fit() {
    const ns = this.data.nodes;
    const r = this.board.getBoundingClientRect();
    if (!ns.length || !r.width) { this.vp = { x: r.width / 2 || 200, y: r.height / 2 || 150, z: 1 }; this.applyVp(); return; }
    const x1 = Math.min(...ns.map((n) => n.x)), y1 = Math.min(...ns.map((n) => n.y));
    const x2 = Math.max(...ns.map((n) => n.x + n.width)), y2 = Math.max(...ns.map((n) => n.y + n.height));
    const z = Math.min(1.2, Math.max(0.1, Math.min((r.width - 80) / (x2 - x1 || 1), (r.height - 80) / (y2 - y1 || 1))));
    this.vp = { z, x: (r.width - (x2 - x1) * z) / 2 - x1 * z, y: (r.height - (y2 - y1) * z) / 2 - y1 * z };
    this.applyVp();
  }
  center() {
    const r = this.board.getBoundingClientRect();
    return this.toWorld(r.left + r.width / 2, r.top + r.height / 2);
  }

  /** Centres a card and selects it (from the outline). */
  focusNode(id) {
    const n = this.byId(id);
    if (!n) return;
    const r = this.board.getBoundingClientRect();
    this.vp.x = r.width / 2 - (n.x + n.width / 2) * this.vp.z;
    this.vp.y = r.height / 2 - (n.y + n.height / 2) * this.vp.z;
    this.sel = new Set([id]);
    this.render();
    this.el.focus();
  }

  // ------------------------------------------------------------ editing actions

  addNode(n) {
    n.id = newId();
    n.x = Math.round(n.x); n.y = Math.round(n.y);
    this.data.nodes.push(n);
    this.sel = new Set([n.id]);
    this.commit();
    this.render();
    return n;
  }
  /** + Card / + Group: drag out the box like a rectangle tool (#5). Esc cancels. */
  setDraw(kind) {
    this.drawMode = this.drawMode === kind ? null : kind;
    this.el.classList.toggle('drawing', !!this.drawMode);
    this.el.querySelectorAll('.cv-tools [data-a]').forEach((b) => b.classList.toggle('on', b.dataset.a === this.drawMode));
    const h = this.el.querySelector('.cv-drawhint');
    h.hidden = !this.drawMode;
    h.textContent = this.drawMode === 'group'
      ? 'Drag on the board to draw the group · Esc to cancel'
      : 'Drag on the board to draw the card (or click for the usual size) · Esc to cancel';
    this.el.focus();
  }
  drawRect(e) {
    const kind = this.drawMode;
    const a = this.toWorld(e.clientX, e.clientY);
    const box = document.createElement('div');
    box.className = 'cv-rubber';
    this.nodesEl.appendChild(box);
    let b = a;
    const rect = () => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) });
    const show = () => { const r = rect(); Object.assign(box.style, { left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px' }); };
    show();
    const mv = (ev) => { b = this.toWorld(ev.clientX, ev.clientY); show(); };
    const up = async () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
      box.remove();
      this.setDraw(null);
      let r = rect();
      // A plain click (or a tiny drag) makes the usual size, with its corner at the click.
      const small = r.width * this.vp.z < 12 && r.height * this.vp.z < 12;
      if (kind === 'group') {
        if (small) r = { x: a.x, y: a.y, width: 500, height: 360 };
        const label = await this.api.ask('Group name', 'Group');
        if (label == null) return;
        this.addNode({ type: 'group', label, ...r, width: Math.max(120, Math.round(r.width)), height: Math.max(80, Math.round(r.height)) });
      } else {
        if (small) r = { x: a.x, y: a.y, width: 260, height: 120 };
        const n = this.addNode({ type: 'text', text: '', ...r, width: Math.max(80, Math.round(r.width)), height: Math.max(40, Math.round(r.height)) });
        this.startEdit(n.id);
      }
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  }
  async addFile() {
    const vault = this.api.vault();
    const picked = await P.pickFiles();
    if (!picked.length) return;
    let at = this.center();
    for (const abs of picked) {
      if (!vault || !P.inside(abs, vault)) { P.showInfo(`${P.baseName(abs)} isn’t in your vault. Canvas cards can show files from the vault; drag it into the vault first.`); continue; }
      const rel = abs.slice(vault.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
      const img = IMG.test(rel);
      this.addNode({ type: 'file', file: rel, x: at.x - 160, y: at.y - 110, width: img ? 320 : 400, height: img ? 240 : 300 });
      at = { x: at.x + 40, y: at.y + 40 };
    }
  }
  async addLink() {
    const url = await this.api.ask('Web link', 'https://');
    if (!url || !/^https?:\/\/./i.test(url)) return;
    const at = this.center();
    this.addNode({ type: 'link', url, x: at.x - 160, y: at.y - 60, width: 320, height: 120 });
  }
  async addGroup() {
    const picked = this.data.nodes.filter((n) => this.sel.has(n.id) && n.type !== 'group');
    if (!picked.length) { this.setDraw('group'); return; }
    const label = await this.api.ask('Group name', 'Group');
    if (label == null) return;
    let g;
    if (picked.length) {
      const x1 = Math.min(...picked.map((n) => n.x)) - 30, y1 = Math.min(...picked.map((n) => n.y)) - 50;
      const x2 = Math.max(...picked.map((n) => n.x + n.width)) + 30, y2 = Math.max(...picked.map((n) => n.y + n.height)) + 30;
      g = { type: 'group', label, x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    }
    this.addNode(g);
  }
  deleteSel() {
    if (!this.sel.size) return;
    const ids = this.sel;
    this.data.nodes = this.data.nodes.filter((n) => !ids.has(n.id));
    this.data.edges = this.data.edges.filter((e) => !ids.has(e.id) && !ids.has(e.fromNode) && !ids.has(e.toNode));
    this.sel = new Set();
    this.commit();
    this.render();
  }
  setColor(c) {
    for (const id of this.sel) {
      const o = this.byId(id) || this.edgeById(id);
      if (!o) continue;
      if (c) o.color = c; else delete o.color;
    }
    this.commit();
    this.render();
  }
  colorMenu(anchor) {
    if (!this.sel.size) { this.api.flash('Select a card or an arrow first'); return; }
    document.querySelector('.cv-menu')?.remove();
    const m = document.createElement('div');
    m.className = 'cv-menu popup';
    const items = [{ id: '', name: 'No colour', hex: '' }, ...COLORS];
    m.innerHTML = items.map((c) => `<button class="mi" data-c="${c.id}"><span class="sw" style="${c.hex ? 'background:' + c.hex : ''}"></span>${c.name}</button>`).join('') +
      '<button class="mi" data-c="custom"><span class="sw">#</span>Custom colour…</button>';
    const r = anchor.getBoundingClientRect();
    Object.assign(m.style, { position: 'fixed', left: r.left + 'px', top: r.bottom + 4 + 'px' });
    document.body.appendChild(m);
    const close = () => { m.remove(); document.removeEventListener('mousedown', out, true); };
    const out = (e) => { if (!m.contains(e.target)) close(); };
    setTimeout(() => document.addEventListener('mousedown', out, true), 0);
    m.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-c]');
      if (!b) return;
      close();
      if (b.dataset.c === 'custom') {
        const v = await this.api.ask('Colour (hex, like #3a7bd5)', '#');
        if (v && /^#[0-9a-f]{6}$/i.test(v.trim())) this.setColor(v.trim());
      } else this.setColor(b.dataset.c);
    });
  }

  startEdit(id, at = null) {
    const n = this.byId(id);
    if (!n) return;
    if (n.type === 'group') {
      this.api.ask('Group name', n.label || '').then((v) => { if (v != null) { n.label = v; this.commit(); this.render(); } });
      return;
    }
    if (n.type === 'link') {
      this.api.ask('Web link', n.url).then((v) => { if (v && /^https?:\/\/./i.test(v)) { n.url = v; this.commit(); this.render(); } });
      return;
    }
    if (n.type === 'file') { this.api.openPath(P.join(this.api.vault(), n.file)); return; }
    this.endEdit();
    const el = this.nodesEl.querySelector(`[data-id="${n.id}"]`);
    if (!el) return;
    // Where the double-click landed, as "the nth time this word appears", so the
    // caret can go to the same word in the Markdown source.
    let hint = null;
    if (at) {
      const body = el.querySelector('.cv-body');
      const r = document.caretRangeFromPoint?.(at.x, at.y);
      const node = r?.startContainer;
      if (node?.nodeType === 3 && body?.contains(node)) {
        const t = node.nodeValue, i = r.startOffset;
        let a = i, b = i;
        while (a > 0 && /[\p{L}\p{N}_]/u.test(t[a - 1])) a--;
        while (b < t.length && /[\p{L}\p{N}_]/u.test(t[b])) b++;
        const word = t.slice(a, b);
        if (word) {
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          let before = '';
          while (walker.nextNode() && walker.currentNode !== node) before += walker.currentNode.nodeValue + ' ';
          before += t.slice(0, a);
          const re = new RegExp('(?<![\\p{L}\\p{N}_])' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}_])', 'gu');
          hint = { word, nth: (before.match(re) || []).length, off: i - a, re };
        }
      }
    }
    // Same editing as Rendered mode: formatting stays, symbols show on the caret's line.
    const host = document.createElement('div');
    host.className = 'cv-edit';
    el.querySelector('.cv-body').replaceWith(host);
    el.classList.add('editing');
    host.addEventListener('keydown', (e) => e.stopPropagation());
    const ed = { id, card: null };
    this.editing = ed;
    ed.card = cardEditor(host, n.text || '', this.tab?.path || '', (text) => {
      if (this.editing === ed) this.editing = null;
      const node = this.byId(id);
      if (node && node.text !== text) { node.text = text; this.commit(); }
      this.render();
      if (!this.el.contains(document.activeElement) || document.activeElement === document.body) this.el.focus();
    }, at, hint);
  }
  endEdit() {
    const ed = this.editing;
    if (!ed) return;
    ed.card.finish();
  }

  // ------------------------------------------------------------ mouse and keys

  bind() {
    this.el.querySelector('.cv-tools').addEventListener('click', (e) => {
      const b = e.target.closest('[data-a]');
      if (!b) return;
      const a = b.dataset.a;
      if (a === 'text') this.setDraw('text');
      else if (a === 'file') this.addFile();
      else if (a === 'link') this.addLink();
      else if (a === 'group') this.addGroup();
      else if (a === 'color') this.colorMenu(b);
      else if (a === 'delete') this.deleteSel();
      else if (a === 'fit') this.fit();
      else if (a === 'zoomin') this.zoomAt(this.vp.z * 1.2);
      else if (a === 'zoomout') this.zoomAt(this.vp.z / 1.2);
    });

    this.board.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoomAt(this.vp.z * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
      else { this.vp.x -= e.shiftKey ? e.deltaY : e.deltaX; this.vp.y -= e.shiftKey ? 0 : e.deltaY; this.applyVp(); }
    }, { passive: false });

    this.board.addEventListener('dblclick', (e) => {
      const node = e.target.closest('.cv-node');
      const nn = node && this.byId(node.dataset.id);
      if (nn?.type === 'link') { P.openUrl(nn.url).catch((err) => P.showError(String(err))); return; }
      if (node) { if (this.editing?.id !== node.dataset.id) this.startEdit(node.dataset.id, { x: e.clientX, y: e.clientY }); return; }
      const hit = e.target.closest('.cv-ehit, .cv-eend');
      if (hit) {
        const ed = this.edgeById(hit.dataset.edge);
        this.api.ask('Arrow label', ed.label || '').then((v) => { if (v != null) { if (v) ed.label = v; else delete ed.label; this.commit(); this.render(); } });
      }
    });

    // The buttons of a picture question in a card answer it; the card doesn't move.
    this.board.addEventListener('pointerdown', (e) => { if (e.target.closest?.('.cm-lp-picask')) e.stopPropagation(); }, true);
    this.board.addEventListener('mousedown', (e) => { if (e.target.closest?.('.cm-lp-picask')) pictureAnswerClick(e, this.tab?.path || ''); }, true);
    this.board.addEventListener('pointerdown', (e) => this.onDown(e));
    this.el.addEventListener('keydown', (e) => this.onKey(e));
  }

  onDown(e) {
    if (this.editing && e.target.closest('.cv-edit')) return;
    if (this.drawMode && e.button === 0) { e.preventDefault(); this.endEdit(); this.drawRect(e); return; }
    if (e.button === 1 || (e.button === 0 && !e.target.closest('.cv-node, .cv-ehit, .cv-eend'))) {
      // Pan the board; a plain click on empty space clears the selection.
      e.preventDefault();
      this.endEdit();
      const sx = e.clientX, sy = e.clientY, ox = this.vp.x, oy = this.vp.y;
      let moved = false;
      const mv = (ev) => { moved = true; this.vp.x = ox + ev.clientX - sx; this.vp.y = oy + ev.clientY - sy; this.applyVp(); };
      const up = () => {
        window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
        if (!moved && e.button === 0) { this.sel = new Set(); this.render(); }
      };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
      this.el.focus();
      return;
    }
    if (e.button !== 0) return;
    const hit = e.target.closest('.cv-ehit, .cv-eend');
    if (hit) {
      e.preventDefault();
      this.endEdit();
      // Where several arrows end in the same place, the selected one is picked up.
      const ends = hit.matches('.cv-eend') ? document.elementsFromPoint(e.clientX, e.clientY).map((x) => x.closest('.cv-eend')).filter(Boolean) : [];
      const end = ends.find((x) => this.sel.has(x.dataset.edge)) || ends[0];
      const id = (end || hit).dataset.edge;
      this.sel = e.shiftKey ? new Set([...this.sel, id]) : new Set([id]);
      this.paintSel();
      this.el.focus();
      if (end) this.dragEnd(e, this.edgeById(id), end.dataset.end);
      return;
    }
    const nodeEl = e.target.closest('.cv-node');
    const n = this.byId(nodeEl.dataset.id);
    if (!n) return;
    this.endEdit();
    e.preventDefault();
    this.el.focus();
    if (e.target.classList.contains('cv-handle')) return this.dragEdge(e, n, e.target.dataset.side);
    if (e.target.classList.contains('cv-resize')) return this.dragResize(e, n);
    if (e.shiftKey) { if (this.sel.has(n.id)) this.sel.delete(n.id); else this.sel.add(n.id); }
    else if (!this.sel.has(n.id)) this.sel = new Set([n.id]);
    this.dragMove(e);
  }

  /** Updates the selection outline without rebuilding the cards and arrows. Rebuilding them on
   *  pointerdown replaced the element under the pointer, so the browser never saw a
   *  double-click on the card and it couldn't be edited again (#14). */
  paintSel() {
    this.nodesEl.querySelectorAll('.cv-node').forEach((el) => el.classList.toggle('sel', this.sel.has(el.dataset.id)));
    this.world.querySelectorAll('.cv-e, .cv-eend').forEach((el) => el.classList.toggle('sel', this.sel.has(el.dataset.edge)));
  }

  dragMove(e) {
    // Moving a group carries the cards inside it.
    const moving = new Set([...this.sel].filter((id) => this.byId(id)));
    for (const id of [...moving]) {
      const g = this.byId(id);
      if (g.type !== 'group') continue;
      for (const n of this.data.nodes) {
        if (n.x >= g.x && n.y >= g.y && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height) moving.add(n.id);
      }
    }
    const start = this.toWorld(e.clientX, e.clientY);
    const orig = new Map([...moving].map((id) => { const n = this.byId(id); return [id, { x: n.x, y: n.y }]; }));
    let moved = false;
    this.paintSel();
    const mv = (ev) => {
      const p = this.toWorld(ev.clientX, ev.clientY);
      const dx = Math.round(p.x - start.x), dy = Math.round(p.y - start.y);
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;
      for (const [id, o] of orig) {
        const n = this.byId(id);
        n.x = o.x + dx; n.y = o.y + dy;
        const el = this.nodesEl.querySelector(`[data-id="${id}"]`);
        if (el) { el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; }
      }
      this.renderEdges();
    };
    const up = () => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
      if (moved) this.commit();
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  }

  dragResize(e, n) {
    const start = this.toWorld(e.clientX, e.clientY);
    const w0 = n.width, h0 = n.height;
    const el = this.nodesEl.querySelector(`[data-id="${n.id}"]`);
    const mv = (ev) => {
      const p = this.toWorld(ev.clientX, ev.clientY);
      n.width = Math.max(80, Math.round(w0 + p.x - start.x));
      n.height = Math.max(40, Math.round(h0 + p.y - start.y));
      el.style.width = n.width + 'px'; el.style.height = n.height + 'px';
      this.renderEdges();
    };
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); this.commit(); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  }

  /** Drags a new arrow out of a card's side dot. */
  dragEdge(e, from, side) {
    this.dragLoose(from, side, { toHead: true }, (t, toSide) => {
      this.data.edges.push({ id: newId(), fromNode: from.id, fromSide: side, toNode: t.id, toSide, toEnd: 'arrow' });
    });
  }

  /** Drags one end ('from' or 'to') of an arrow to another card, or another side of its card. */
  dragEnd(e, edge, end) {
    const other = end === 'to' ? 'from' : 'to';
    const fixed = this.byId(edge[other + 'Node']), moving = this.byId(edge[end + 'Node']);
    const side = OUT[edge[other + 'Side']] ? edge[other + 'Side'] : this.facing(fixed, moving);
    const stop = () => { window.removeEventListener('pointermove', start); window.removeEventListener('pointerup', stop); };
    // A plain click only selects, so a double-click can still edit the label.
    const start = (ev) => {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
      stop();
      const els = [...this.world.querySelectorAll('.cv-e, .cv-eend')].filter((x) => x.dataset.edge === edge.id);
      els.forEach((x) => x.classList.add('moving'));
      this.dragLoose(fixed, side, { color: colorHex(edge.color), fromHead: this.hasHead(edge, other), toHead: this.hasHead(edge, end) }, (t, s) => {
        if (edge[end + 'Node'] === t.id && edge[end + 'Side'] === s) return false;
        edge[end + 'Node'] = t.id;
        edge[end + 'Side'] = s;
      }, () => els.forEach((x) => x.classList.remove('moving')))(ev);
    };
    window.addEventListener('pointermove', start); window.addEventListener('pointerup', stop);
  }

  /**
   * Draws an arrow from a side of `from` to the pointer until the button is released. Over or
   * just beside a card it snaps to the nearest side, and `drop(card, side)` makes the change
   * (false = nothing changed). Returns the move handler.
   */
  dragLoose(from, side, { color = '', fromHead = false, toHead = false }, drop, done) {
    const p1 = this.anchor(from, side);
    const temp = svgEl('g', 'cv-e temp');
    if (color) temp.style.setProperty('--ec', color);
    const line = svgEl('path', 'cv-edge'), heads = svgEl('path', 'cv-ahead');
    temp.append(line, heads);
    this.edgesG.appendChild(temp);
    const usable = (n) => n && n.id !== from.id && n.type !== 'group';
    const targetAt = (ev) => {
      const over = document.elementsFromPoint(ev.clientX, ev.clientY).map((x) => x.closest('.cv-node')).find((x) => x && this.el.contains(x));
      const n = over && this.byId(over.dataset.id);
      if (n && n.type !== 'group') return usable(n) ? n : null;
      const p = this.toWorld(ev.clientX, ev.clientY);
      let best = null, min = 20 / this.vp.z;
      for (const c of this.data.nodes) {
        if (!usable(c)) continue;
        const gap = Math.hypot(Math.max(c.x - p.x, 0, p.x - c.x - c.width), Math.max(c.y - p.y, 0, p.y - c.y - c.height));
        if (gap <= min) { min = gap; best = c; }
      }
      return best;
    };
    const clear = () => this.nodesEl.querySelectorAll('.drop, .hot').forEach((x) => x.classList.remove('drop', 'hot'));
    const mv = (ev) => {
      const p = this.toWorld(ev.clientX, ev.clientY);
      clear();
      const t = targetAt(ev);
      let to = [p.x, p.y], ts = null;
      if (t) {
        // Snap to the side of the target nearest the pointer, and show which one.
        ts = this.nearestSide(t, p);
        to = this.anchor(t, ts);
        const el = [...this.nodesEl.children].find((x) => x.dataset.id === t.id);
        el?.classList.add('drop');
        el?.querySelector('.cv-handle.' + ts)?.classList.add('hot');
      }
      const s = this.shape(p1, side, to, ts, fromHead, toHead);
      line.setAttribute('d', s.line);
      heads.setAttribute('d', s.heads);
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up);
      temp.remove();
      clear();
      done?.();
      const t = targetAt(ev);
      if (!t || drop(t, this.nearestSide(t, this.toWorld(ev.clientX, ev.clientY))) === false) return;
      this.commit();
      this.render();
    };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    return mv;
  }

  onKey(e) {
    if (this.editing) return;
    if (this.drawMode && e.key === 'Escape') { this.setDraw(null); return; }
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSel(); }
    else if (e.key === 'Escape') { this.sel = new Set(); this.render(); }
    else if (ctrl && e.key.toLowerCase() === 'a') { e.preventDefault(); this.sel = new Set(this.data.nodes.map((n) => n.id)); this.render(); }
    else if (ctrl && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); this.api.undo(); this.load(); }
    else if (ctrl && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); this.api.redo(); this.load(); }
    else if (ctrl && (e.key === '=' || e.key === '+')) { e.preventDefault(); this.zoomAt(this.vp.z * 1.2); }
    else if (ctrl && e.key === '-') { e.preventDefault(); this.zoomAt(this.vp.z / 1.2); }
    else if (e.shiftKey && e.key === '!') this.fit();
    else if (e.key === 'Enter' && this.sel.size === 1) { e.preventDefault(); this.startEdit([...this.sel][0]); }
    else if (ctrl && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      const copies = this.data.nodes.filter((n) => this.sel.has(n.id)).map((n) => ({ ...n, id: newId(), x: n.x + 30, y: n.y + 30 }));
      this.data.nodes.push(...copies);
      this.sel = new Set(copies.map((n) => n.id));
      this.commit();
      this.render();
    } else if (e.key.startsWith('Arrow') && this.sel.size) {
      e.preventDefault();
      const d = e.shiftKey ? 50 : 10;
      const [dx, dy] = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
      for (const id of this.sel) { const n = this.byId(id); if (n) { n.x += dx; n.y += dy; } }
      this.commit();
      this.render();
    }
  }
}
