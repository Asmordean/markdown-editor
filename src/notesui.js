// Notes features on top of the vault: templates, daily notes, the quick switcher,
// backlinks under the outline, the Tags panel, and opening [[links]] and #tags.
import * as P from './platform.js';
import { notes, noteName, tagHits } from './notes.js';
import { openPalette } from './palette.js';
import { modal } from './prefs.js';
import { remember } from './links.js';

let ctx; // { settings, openPaths(paths), cur(), view(), refreshVault(), askName(title, value, ok), saveSettings(), sideTab(name) }

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const BAD = /[\\/:*?"<>|]/;

// ---------------------------------------------------------------- dates and placeholders

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const p2 = (n) => String(n).padStart(2, '0');

/** Formats a date with YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm ss A. Text in [brackets] is kept. */
export function formatDate(d, fmt) {
  const h12 = d.getHours() % 12 || 12;
  const map = {
    YYYY: d.getFullYear(), YY: String(d.getFullYear()).slice(2), MMMM: MONTHS[d.getMonth()], MMM: MONTHS[d.getMonth()].slice(0, 3),
    MM: p2(d.getMonth() + 1), M: d.getMonth() + 1, DD: p2(d.getDate()), D: d.getDate(), dddd: DAYS[d.getDay()], ddd: DAYS[d.getDay()].slice(0, 3),
    HH: p2(d.getHours()), H: d.getHours(), hh: p2(h12), h: h12, mm: p2(d.getMinutes()), ss: p2(d.getSeconds()), A: d.getHours() < 12 ? 'AM' : 'PM'
  };
  return fmt.replace(/\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|H|hh|h|mm|ss|A/g, (m, lit) => lit ?? String(map[m]));
}

const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

/**
 * Fills a template: {{title}}, {{date}}, {{time}}, {{date:FORMAT}}, {{time:FORMAT}},
 * {{yesterday}}, {{tomorrow}} (daily-note names) and {{cursor}} (where the caret goes).
 * Returns { text, cursor } (cursor = -1 when the template has none).
 */
export function fillTemplate(src, { title = '', date = new Date() } = {}) {
  const dfmt = ctx?.settings.dailyFormat || 'YYYY-MM-DD';
  let text = src.replace(/\{\{\s*(\w+)(?::([^}]*))?\s*\}\}/g, (m, key, fmt) => {
    switch (key.toLowerCase()) {
      case 'title': return title;
      case 'date': return formatDate(date, fmt?.trim() || 'YYYY-MM-DD');
      case 'time': return formatDate(date, fmt?.trim() || 'HH:mm');
      case 'yesterday': return formatDate(addDays(date, -1), fmt?.trim() || dfmt);
      case 'tomorrow': return formatDate(addDays(date, 1), fmt?.trim() || dfmt);
      case 'cursor': return m;
      default: return m;
    }
  });
  const i = text.search(/\{\{\s*cursor\s*\}\}/i);
  if (i >= 0) text = text.replace(/\{\{\s*cursor\s*\}\}/gi, '');
  return { text, cursor: i };
}

// ---------------------------------------------------------------- templates

const EXAMPLES = {
  'Daily note.md': '# {{date:dddd, MMMM D, YYYY}}\n\n← [[{{yesterday}}]] · [[{{tomorrow}}]] →\n\n## To do\n- [ ] {{cursor}}\n\n## Notes\n\n',
  'Meeting.md': '# {{title}}\n\n**Date:** {{date}} {{time}}\n**People:** \n\n## Agenda\n- {{cursor}}\n\n## Decisions\n\n## Follow-up\n- [ ] \n',
  'Client note.md': '# {{title}}\n\n**Date:** {{date}}  \n**Visit:** \n\n## Subjective\n{{cursor}}\n\n## Objective\n\n## Assessment\n\n## Plan\n\n#client\n'
};

// Templates live in the vault's hidden .template folder (#18): they sync with the
// vault but stay out of the vault list, tags and links.
export const TEMPLATE_DIR = '.template';
const templatesDir = () => P.join(ctx.settings.vault, TEMPLATE_DIR);
const TEMPLATE_EXT = /\.(md|markdown|txt|canvas)$/i;

/** 1.1 kept templates in a visible folder (default "Templates"): offer to move them once. */
async function moveOldTemplates() {
  const s = ctx.settings;
  const old = P.join(s.vault, s.templatesFolder || 'Templates');
  const asked = (s.templatesMoveAsked ||= {});
  if (asked[s.vault] || !(await P.exists(old)) || await P.exists(templatesDir())) return;
  const files = (await P.listDir(old).catch(() => [])).filter((e) => !e.dir && TEMPLATE_EXT.test(e.name));
  if (!files.length) return;
  asked[s.vault] = true;
  ctx.saveSettings?.();
  const ok = await P.confirm(`Templates now live in the vault's hidden “${TEMPLATE_DIR}” folder, out of the vault list.\n\nMove the folder “${P.baseName(old)}” (${files.length} template${files.length === 1 ? '' : 's'}) there?`, 'Move templates');
  if (!ok) return;
  try { await P.renamePath(old, templatesDir()); ctx.flash('Templates moved to ' + TEMPLATE_DIR); ctx.refreshVault(); }
  catch (e) { P.showError('Couldn’t move the templates: ' + e); }
}

export async function listTemplates() {
  if (!ctx.settings.vault) return [];
  await moveOldTemplates();
  const dir = templatesDir();
  if (!(await P.exists(dir))) return [];
  const out = [];
  const walk = async (d, prefix) => {
    for (const e of await P.listDir(d).catch(() => [])) {
      if (e.name.startsWith('.')) continue;
      if (e.dir) await walk(e.path, prefix + e.name + '/');
      else if (TEMPLATE_EXT.test(e.name)) out.push({ name: prefix + e.name.replace(/\.(md|markdown)$/i, ''), path: e.path, file: prefix + e.name });
    }
  };
  await walk(dir, '');
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function writeExamples() {
  const dir = templatesDir();
  await P.makeDir(dir);
  for (const [name, text] of Object.entries(EXAMPLES)) {
    const p = P.join(dir, name);
    if (!(await P.exists(p))) await P.writeText(p, text);
  }
}

/** The templates, creating the folder with examples the first time. */
async function templatesOrSetup() {
  const list = await listTemplates();
  if (list.length) return list;
  const ok = await P.confirm('There are no templates yet. Add three examples (Daily note, Meeting, Client note)?\n\nEdit them, or add your own, in Settings › Templates… or with File › Save as Template….', 'Add examples');
  if (!ok) return [];
  await writeExamples();
  return listTemplates();
}

/** File › Save as Template…: the current tab's text becomes a template. */
export async function saveAsTemplate() {
  const tab = ctx.cur(), v = ctx.view();
  if (!tab || !v) return;
  if (!ctx.settings.vault) { P.showError('Templates are kept in the vault. Choose a vault in Preferences first.'); return; }
  await moveOldTemplates();
  const ext = (/\.(md|markdown|txt|canvas)$/i.exec(tab.path || tab.name) || ['.md'])[0];
  let name = await ctx.askName('Save as template', tab.name.replace(/\.\w+$/, ''), 'Save');
  if (!name) return;
  name = name.trim();
  if (BAD.test(name) || name.startsWith('.')) { P.showError('A name can’t start with a dot or contain \\ / : * ? " < > |'); return; }
  if (!TEMPLATE_EXT.test(name)) name += ext;
  const path = P.join(templatesDir(), name);
  if (await P.exists(path) && !(await P.confirm(`A template called “${name.replace(/\.(md|markdown)$/i, '')}” already exists. Replace it?`, 'Replace'))) return;
  await P.makeDir(templatesDir());
  await P.writeText(path, v.state.doc.toString());
  ctx.flash('Saved template ' + name.replace(/\.(md|markdown)$/i, ''));
}

/** Settings › Templates…: the installed templates, to open, add, rename or delete. */
export async function openTemplatesWindow() {
  if (!ctx.settings.vault) { P.showError('Templates are kept in the vault. Choose a vault in Preferences first.'); return; }
  let list = await listTemplates();
  let picked = list[0]?.path || '';
  const m = modal(`
    <h2>Templates</h2>
    <p class="hint">Kept in the vault's hidden <code>${TEMPLATE_DIR}</code> folder. Fill-ins: <code>{{title}}</code> <code>{{date}}</code> <code>{{time}}</code> <code>{{date:dddd, MMMM D}}</code> <code>{{yesterday}}</code> <code>{{tomorrow}}</code>, and <code>{{cursor}}</code> for where the caret goes.</p>
    <div class="th-list tp-list" role="listbox" tabindex="0"></div>
    <div class="row th-tools">
      <button class="bt" data-t="edit" title="Open the template in a tab; save it as usual">Edit</button>
      <button class="bt" data-t="new" title="A new, empty template">New…</button>
      <button class="bt" data-t="rename">Rename…</button>
      <button class="bt" data-t="delete" title="Move the template to the Trash">Delete</button>
      <button class="bt" data-t="examples" title="Add Daily note, Meeting and Client note (existing ones are kept)">Add examples</button>
      <button class="bt" data-t="folder" title="Show the folder in your file manager">Show folder</button>
    </div>
    <div class="modal-actions"><button class="bt primary" id="tp-close">Close</button></div>`);
  m.el.querySelector('.modal').classList.add('th-modal');
  const box = m.el.querySelector('.tp-list');
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const kind = (f) => /\.canvas$/i.test(f) ? 'Canvas' : /\.txt$/i.test(f) ? 'Text' : 'Markdown';
  const draw = () => {
    box.innerHTML = list.length
      ? list.map((t) => `<button class="th-item${t.path === picked ? ' sel' : ''}" role="option" aria-selected="${t.path === picked}" data-p="${esc(t.path)}">
          <span class="th-check">${t.path === picked ? '✓' : ''}</span><span class="th-name">${esc(t.name)}</span><span class="th-kind">${kind(t.file)}</span></button>`).join('')
      : '<p class="hint" style="padding:10px">No templates yet. Use <b>New…</b>, <b>Add examples</b>, or File › Save as Template….</p>';
    for (const b of m.el.querySelectorAll('[data-t=edit],[data-t=rename],[data-t=delete]')) b.disabled = !picked;
  };
  const reload = async (keep) => { list = await listTemplates(); picked = keep && list.some((t) => t.path === keep) ? keep : list[0]?.path || ''; draw(); };
  draw();
  const edit = async () => { if (!picked) return; m.close(); await ctx.openPaths([picked]); };
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (b) { picked = b.dataset.p; draw(); } });
  box.addEventListener('dblclick', (e) => { if (e.target.closest('[data-p]')) edit(); });
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); edit(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = list.findIndex((t) => t.path === picked) + (e.key === 'ArrowDown' ? 1 : -1);
    if (list[i]) { picked = list[i].path; draw(); box.querySelector('.sel')?.scrollIntoView({ block: 'nearest' }); }
  });
  m.el.querySelector('#tp-close').onclick = () => m.close();
  m.el.querySelector('.th-tools').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-t]')?.dataset.t;
    const cur = list.find((x) => x.path === picked);
    if (t === 'edit') edit();
    else if (t === 'new') {
      let name = await ctx.askName('New template', 'My template', 'Create');
      if (!name) return;
      name = name.trim();
      if (BAD.test(name) || name.startsWith('.')) { P.showError('A name can’t start with a dot or contain \\ / : * ? " < > |'); return; }
      if (!TEMPLATE_EXT.test(name)) name += '.md';
      const path = P.join(templatesDir(), name);
      if (await P.exists(path)) { P.showError('That template already exists.'); return; }
      await P.makeDir(templatesDir());
      await P.writeText(path, /\.canvas$/i.test(name) ? '{\n\t"nodes": [],\n\t"edges": []\n}\n' : '# {{title}}\n\n{{cursor}}\n');
      picked = path; m.close(); await ctx.openPaths([path]);
    } else if (t === 'rename' && cur) {
      let name = await ctx.askName('Rename template', cur.name, 'Rename');
      if (!name || name.trim() === cur.name) return;
      name = name.trim();
      if (BAD.test(name) || name.startsWith('.')) { P.showError('A name can’t start with a dot or contain \\ / : * ? " < > |'); return; }
      const ext = (/\.\w+$/.exec(cur.path) || ['.md'])[0];
      if (!TEMPLATE_EXT.test(name)) name += ext;
      const to = P.join(P.dirName(cur.path), name);
      if (await P.exists(to)) { P.showError('That template already exists.'); return; }
      try { await P.renamePath(cur.path, to); } catch (err) { P.showError(String(err)); return; }
      if (ctx.settings.dailyTemplate === cur.name) { ctx.settings.dailyTemplate = name.replace(/\.(md|markdown)$/i, ''); ctx.saveSettings?.(); }
      await reload(to);
    } else if (t === 'delete' && cur) {
      if (!(await P.confirm(`Move the template “${cur.name}” to the Trash?`, 'Delete'))) return;
      try { await P.trashPath(cur.path); } catch (err) { P.showError(String(err)); return; }
      await reload();
    } else if (t === 'examples') { await writeExamples(); await reload(picked); }
    else if (t === 'folder') { await P.makeDir(templatesDir()); P.revealPath(templatesDir()); }
  });
}

function pickTemplate(list, placeholder) {
  return new Promise((resolve) => {
    let done = false;
    openPalette(list.map((t) => ({ label: t.name, keys: '', run: () => { done = true; resolve(t); } })), { placeholder, onClose: () => { if (!done) resolve(null); } });
  });
}

/** Moves the caret of the active editor to `pos` (after the file opens). */
function caretTo(pos) {
  if (pos < 0) return;
  const v = ctx.view();
  if (!v) return;
  v.dispatch({ selection: { anchor: Math.min(pos, v.state.doc.length) }, scrollIntoView: true });
  v.focus();
}

/** File › New Note from Template… (in `dir`, default the vault). */
export async function newFromTemplate(dir = ctx.settings.vault) {
  if (!ctx.settings.vault) return;
  const list = await templatesOrSetup();
  if (!list.length) return;
  const t = await pickTemplate(list, 'Pick a template for the new note…');
  if (!t) return;
  const ext = (/\.\w+$/.exec(t.path) || ['.md'])[0];
  let name = await ctx.askName('New note from “' + t.name + '”', P.baseName(t.name) + ' ' + formatDate(new Date(), 'YYYY-MM-DD'), 'Create');
  if (!name) return;
  if (BAD.test(name)) { P.showError('A name can’t contain \\ / : * ? " < > |'); return; }
  if (!/\.\w+$/.test(name)) name += ext;
  const path = P.join(dir, name);
  if (await P.exists(path)) { P.showError(name + ' already exists in this folder.'); return; }
  const src = await P.readText(t.path);
  const { text, cursor } = /\.canvas$/i.test(ext) ? { text: src, cursor: -1 } : fillTemplate(src, { title: name.replace(/\.\w+$/, '') });
  await P.writeText(path, text);
  notes.update(path, text);
  ctx.settings.vaultOpen[dir] = true;
  await ctx.openPaths([path]);
  caretTo(cursor);
  ctx.refreshVault();
}

/** Edit › Insert Template…: the filled template goes in at the caret. */
export async function insertTemplate() {
  const v = ctx.view(), tab = ctx.cur();
  if (!v || !tab) return;
  const list = (await templatesOrSetup()).filter((t) => !/\.canvas$/i.test(t.path));
  if (!list.length) return;
  const t = await pickTemplate(list, 'Insert a template at the caret…');
  if (!t) return;
  const { text, cursor } = fillTemplate(await P.readText(t.path), { title: tab.name.replace(/\.\w+$/, '') });
  const at = v.state.selection.main;
  v.dispatch({ changes: { from: at.from, to: at.to, insert: text }, selection: { anchor: at.from + (cursor >= 0 ? cursor : text.length) }, scrollIntoView: true });
  v.focus();
}

// ---------------------------------------------------------------- daily notes

/** Opens today's note (or another day's), creating it from the daily template. */
export async function openDaily(date = new Date()) {
  const s = ctx.settings;
  if (!s.vault) return;
  const name = formatDate(date, s.dailyFormat || 'YYYY-MM-DD');
  if (BAD.test(name.replace(/\//g, ''))) { P.showError('The daily note name format makes a name with \\ : * ? " < > | in it. Change it in Preferences › Notes.'); return; }
  const dir = P.join(s.vault, s.dailyFolder || '');
  const path = P.join(dir, name + '.md');
  if (await P.exists(path)) { await ctx.openPaths([path]); return; }
  let src = '# {{date:dddd, MMMM D, YYYY}}\n\n{{cursor}}\n';
  const tname = (s.dailyTemplate || '').trim();
  if (tname) {
    const t = (await listTemplates()).find((x) => x.name.toLowerCase() === tname.toLowerCase());
    if (t) src = await P.readText(t.path);
  }
  const { text, cursor } = fillTemplate(src, { title: name, date });
  await P.makeDir(P.dirName(path));
  await P.writeText(path, text);
  notes.update(path, text);
  s.vaultOpen[dir] = true;
  await ctx.openPaths([path]);
  caretTo(cursor);
  ctx.refreshVault();
}

/** For a daily note: the note before or after it. */
export async function openDailyBeside(step) {
  const t = ctx.cur();
  const fmt = ctx.settings.dailyFormat || 'YYYY-MM-DD';
  const base = t?.path ? parseDaily(noteName(t.path), fmt) : null;
  await openDaily(addDays(base || new Date(), step));
}
function parseDaily(name, fmt) {
  // Only the common Y-M-D orders are read back; anything else counts from today.
  const m = /(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})/.exec(name);
  if (!m || !/YYYY.*MM.*DD/.test(fmt)) return null;
  return new Date(+m[1], +m[2] - 1, +m[3]);
}

// ---------------------------------------------------------------- links and tags

/** Opens the note a [[link]] names, creating it in the vault (next to this note) when missing. */
export async function openWiki({ target, heading }) {
  if (!target) { if (heading) jumpToHeading(heading); return; }
  const from = ctx.cur()?.path || '';
  await notes.loading;
  let path = notes.resolve(target, from);
  if (!path) {
    // A file that isn't a note (say [[plan.canvas]] or [[photo.png]]).
    const direct = P.join(ctx.settings.vault, target);
    if (/\.\w+$/.test(target) && !/\.(md|markdown)$/i.test(target) && await P.exists(direct)) { await ctx.openPaths([direct]); return; }
  }
  remember();
  if (!path) {
    const rel = target.replace(/\.(md|markdown)$/i, '');
    if (rel.split('/').some((x) => BAD.test(x) || x === '..' || !x.trim())) { P.showError(`“${target}” can’t be used as a note name.`); return; }
    const dir = rel.includes('/') ? ctx.settings.vault : (from && P.inside(from, ctx.settings.vault) ? P.dirName(from) : ctx.settings.vault);
    path = P.join(dir, rel + '.md');
    await P.makeDir(P.dirName(path));
    const text = '# ' + P.baseName(rel) + '\n\n';
    await P.writeText(path, text);
    notes.update(path, text);
    ctx.refreshVault();
    ctx.flash('Created ' + P.baseName(path));
  }
  await ctx.openPaths([path]);
  if (heading) jumpToHeading(heading);
}

/** Opens a note at the nth use of a tag (the file may have changed since it was indexed). */
async function openTagPlace({ path, tag, nth, pos }) {
  remember();
  await ctx.openPaths([path]);
  const v = ctx.view();
  if (!v || !P.samePath(ctx.cur()?.path || '', path)) return;
  const h = tagHits(v.state.doc.toString()).filter((x) => x.tag === tag);
  const hit = h[Math.min(nth, h.length - 1)];
  caretTo(hit ? hit.pos + hit.label.length : pos);
}

function jumpToHeading(h) {
  const v = ctx.view();
  if (!v) return;
  const want = h.toLowerCase().trim();
  for (let i = 1; i <= v.state.doc.lines; i++) {
    const l = v.state.doc.line(i);
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(l.text);
    if (m && m[1].toLowerCase() === want) { caretTo(l.from); return; }
  }
}

/** Ctrl+Shift+O: open a note by name; Enter on a name that doesn't exist creates it. */
export function quickSwitcher() {
  const items = notes.all().map((n) => {
    const rel = notes.rel(n.path);
    const folder = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    return { label: n.name, keys: folder, run: () => ctx.openPaths([n.path]) };
  });
  openPalette(items, {
    placeholder: 'Open a note by name (Enter on a new name creates it)…',
    create: (q) => ({ label: `Create note “${q}”`, keys: 'new', run: () => openWiki({ target: q }) })
  });
}

// ---------------------------------------------------------------- backlinks

export function renderBacklinks() {
  const box = document.getElementById('backlinks');
  if (!box) return;
  const t = ctx.cur();
  const isNote = t?.path && /\.(md|markdown)$/i.test(t.path) && ctx.settings.vault && P.inside(t.path, ctx.settings.vault);
  box.hidden = !isNote;
  if (!isNote) return;
  const list = notes.backlinks(t.path);
  box.innerHTML = `<div class="side-label">Linked from${list.length ? ' · ' + list.length : ''}</div>` +
    (list.length ? '' : '<div class="side-empty small">No notes link here yet. Type [[ in a note to link to another.</div>');
  for (const n of list) {
    const b = document.createElement('button');
    b.className = 'ol';
    b.textContent = n.name;
    b.title = notes.rel(n.path);
    b.addEventListener('click', () => ctx.openPaths([n.path]));
    box.appendChild(b);
  }
}

// ---------------------------------------------------------------- tags panel

const openTags = new Set();
let tagFilter = '';

export function renderTags() {
  const body = document.getElementById('side-tags');
  if (!body || body.hidden) return;
  const all = notes.tags();
  if (!body.querySelector('.tag-filter')) {
    body.innerHTML = `<div class="side-label">Tags</div><input class="tag-filter" placeholder="Filter tags" spellcheck="false"><div class="tag-list outline-list"></div><div class="side-empty" hidden></div>`;
    body.querySelector('.tag-filter').addEventListener('input', (e) => { tagFilter = e.target.value.trim().toLowerCase().replace(/^#/, ''); renderTags(); });
  }
  const listEl = body.querySelector('.tag-list');
  const empty = body.querySelector('.side-empty');
  listEl.innerHTML = '';
  let shown = 0;
  for (const [tag, list] of all) {
    if (tagFilter && !tag.includes(tagFilter)) continue;
    shown++;
    const open = openTags.has(tag);
    const b = document.createElement('button');
    b.className = 'ol tag-row';
    b.dataset.tag = tag;
    b.innerHTML = `<span class="ol-tw">${open ? '▾' : '▸'}</span><span class="tag-name">#${esc(tag)}</span><span class="tag-n">${list.length}</span>`;
    b.addEventListener('click', () => { if (open) openTags.delete(tag); else openTags.add(tag); renderTags(); });
    listEl.appendChild(b);
    if (open) for (const n of list) {
      const nb = document.createElement('button');
      nb.className = 'ol tag-note';
      nb.textContent = n.name;
      nb.title = notes.rel(n.path);
      nb.addEventListener('click', () => ctx.openPaths([n.path]));
      listEl.appendChild(nb);
    }
  }
  empty.hidden = shown > 0;
  empty.textContent = all.size ? 'No tags match.' : 'No tags yet. Type #word anywhere in a note (no space after the #) to tag it.';
}

/** Shows the Tags panel with this tag opened. */
export function showTag(tag) {
  openTags.add(tag);
  tagFilter = '';
  ctx.sideTab('tags');
  const body = document.getElementById('side-tags');
  const f = body.querySelector('.tag-filter');
  if (f) f.value = '';
  renderTags();
  body.querySelector(`.tag-row[data-tag="${CSS.escape(tag)}"]`)?.scrollIntoView({ block: 'nearest' });
}

// ---------------------------------------------------------------- setup

export function initNotesUI(c) {
  ctx = c;
  window.addEventListener('fp-wiki', (e) => openWiki(e.detail));
  window.addEventListener('fp-tag', (e) => showTag(e.detail.tag));
  window.addEventListener('fp-open-at', (e) => openTagPlace(e.detail));
  let t = 0;
  notes.onChange(() => { clearTimeout(t); t = setTimeout(() => { renderBacklinks(); renderTags(); }, 150); });
}
