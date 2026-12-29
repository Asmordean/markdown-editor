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
 * Replaces {{title}}, {{date}}, {{time}}, {{date:FORMAT}}, {{time:FORMAT}}, {{yesterday}} and
 * {{tomorrow}}. `dayName(date)` gives a daily note's name. Anything else is left as it is.
 */
function expand(src, { title = '', date = new Date(), dayName = (d) => formatDate(d, 'YYYY-MM-DD') } = {}) {
  return src.replace(/\{\{\s*(\w+)(?::([^}]*))?\s*\}\}/g, (m, key, fmt) => {
    const f = fmt?.trim();
    switch (key.toLowerCase()) {
      case 'title': return title;
      case 'date': return formatDate(date, f || 'YYYY-MM-DD');
      case 'time': return formatDate(date, f || 'HH:mm');
      case 'yesterday': return f ? formatDate(addDays(date, -1), f) : dayName(addDays(date, -1));
      case 'tomorrow': return f ? formatDate(addDays(date, 1), f) : dayName(addDays(date, 1));
      default: return m;
    }
  });
}

/** Fills a template's text. Returns { text, cursor }: where {{cursor}} was, or -1. */
export function fillTemplate(src, values) {
  let text = expand(src, values);
  const i = text.search(/\{\{\s*cursor\s*\}\}/i);
  if (i >= 0) text = text.replace(/\{\{\s*cursor\s*\}\}/gi, '');
  return { text, cursor: i };
}

// A template can start with a block saying where its notes go:
//   ---
//   folder: Journal/{{date:YYYY}}/{{date:MM}}
//   filename: {{date:YYYY-MM-DD}}
//   ---
// Those two lines never reach the note; other properties in the block do.
const BLOCK = /^\uFEFF?---[ \t]*\r?\n((?:.*\r?\n)*?)---[ \t]*(?:\r?\n|$)/;

/** Splits a template into { folder, filename, body, error }; folder and filename only if set. */
function splitTemplate(src) {
  const m = BLOCK.exec(src);
  if (!m) return { body: src, error: /^\uFEFF?---[ \t]*\r?\n(folder|filename)[ \t]*:/i.test(src) ? 'The folder and filename lines need a line with --- below them.' : '' };
  const out = { body: src, error: '' }, keep = [];
  for (const line of m[1].split(/(?<=\n)/)) {
    const k = /^(folder|filename)[ \t]*:[ \t]*(.*?)[ \t]*\r?\n?$/i.exec(line);
    if (!k) { keep.push(line); continue; }
    const key = k[1].toLowerCase();
    if (key in out) out.error = `“${key}” is set twice.`;
    out[key] = k[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  if (!('folder' in out) && !('filename' in out)) return out;
  const rest = src.slice(m[0].length), kept = keep.join('');
  out.body = kept.trim() ? '---\n' + kept + '---\n' + rest : rest;
  return out;
}

/** Why `name` can't be one folder or file name, or ''. The rules fit Windows too, as vaults sync. */
function nameProblem(name) {
  if (!name.trim()) return 'a name is empty';
  if (name === '.' || name === '..') return `“${name}” isn’t allowed, as notes have to stay inside the vault`;
  if (name.startsWith('.')) return `“${name}” starts with a dot, which is kept for hidden folders`;
  if (BAD.test(name)) return `“${name}” contains one of \\ / : * ? " < > |`;
  if (/[\x00-\x1f\x7f]/.test(name)) return 'a name contains a character that can’t be typed';
  if (/[. ]$|^ /.test(name)) return `“${name}” starts or ends with a space, or ends with a dot`;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return `“${name}” is a name Windows doesn’t allow`;
  if (name.length > 150) return 'a name is longer than 150 characters';
  return '';
}

/**
 * Works out where a note from this template goes: { folders, name, error }. The checks run on
 * the filled-in text, so nothing a fill-in produces can lead out of the vault. `folders` or
 * `name` is null when the template doesn't set it.
 */
function placeNote({ folder, filename, error }, values) {
  if (error) return { error };
  const fill = (key, src) => {
    const text = expand(src, values);
    const left = /\{\{[^}]*\}?\}?|\}\}/.exec(text);
    return left ? { error: `The ${key} line can’t use ${left[0]}.` } : { text };
  };
  let folders = null, name = null;
  if (values.title && BAD.test(values.title)) return { error: `The title can’t contain \\ / : * ? " < > |` };
  if (folder != null) {
    const f = fill('folder', folder);
    if (f.error) return f;
    if (/^[\\/~]|^[a-z]:/i.test(f.text)) return { error: 'The folder line has to be a folder inside the vault, such as Journal/2026, not a full path.' };
    folders = f.text ? f.text.replace(/\/$/, '').split('/') : [];
    for (const x of folders) { const p = nameProblem(x); if (p) return { error: `The folder line can’t be used: ${p}.` }; }
  }
  if (filename != null) {
    const f = fill('filename', filename);
    if (f.error) return f;
    name = f.text.replace(/\.(md|markdown|txt)$/i, '');
    if (name.includes('/')) return { error: 'The filename line can’t contain “/”. Put folders in the folder line.' };
    const p = nameProblem(name);
    if (p) return { error: `The filename line can’t be used: ${p}.` };
  }
  return { folders, name, error: '' };
}

/** What the bar says about the template being edited: { error } or { note }, null if it sets no place. */
export function templateStatus(path, text) {
  if (!templateName(path) || /\.canvas$/i.test(path)) return null;
  const t = splitTemplate(text);
  if (!t.error && t.folder == null && t.filename == null) return null;
  const { folders, name, error } = placeNote(t, { title: 'Title' });
  if (error) return { error };
  const ext = (/\.\w+$/.exec(path) || ['.md'])[0];
  const dir = folders?.join('/');
  if (name == null) return { note: `New notes are saved in ${dir || 'the top of the vault'}.` };
  return { note: `New notes are saved as ${dir ? dir + '/' : ''}${name}${ext}.` };
}

// ---------------------------------------------------------------- templates

const EXAMPLES = {
  'Daily note.md': '# {{date:dddd, MMMM D, YYYY}}\n\n← [[{{yesterday}}]] · [[{{tomorrow}}]] →\n\n## To do\n- [ ] {{cursor}}\n\n## Notes\n\n',
  'Meeting.md': '# {{title}}\n\n**Date:** {{date}} {{time}}\n**People:** \n\n## Agenda\n- {{cursor}}\n\n## Decisions\n\n## Follow-up\n- [ ] \n',
  'Client note.md': '# {{title}}\n\n**Date:** {{date}}  \n**Visit:** \n\n## Subjective\n{{cursor}}\n\n## Objective\n\n## Assessment\n\n## Plan\n\n#client\n'
};

/**
 * The lines that say where daily notes go: year and month folders inside the daily notes folder,
 * or right in that folder (`flat`) for a template that doesn't have the lines.
 */
async function dailyBlock(flat = false) {
  const s = ctx.settings;
  // "Daily" was the default up to 1.4.2. Without such a folder, the new default is used.
  if (s.dailyFolder === 'Daily' && !(await P.exists(P.join(s.vault, 'Daily')))) { s.dailyFolder = 'Journal'; ctx.saveSettings?.(); }
  const parts = (s.dailyFormat || 'YYYY-MM-DD').split('/');
  const file = parts.pop();
  const base = (s.dailyFolder || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const folder = [base, ...(parts.length || flat ? parts : ['YYYY', 'MM']).map((x) => `{{date:${x}}}`)].filter(Boolean).join('/');
  return `---\nfolder: ${folder}\nfilename: {{date:${file}}}\n---\n`;
}

/** Where notes from the ready-made templates go, by template name. */
const PLACES = {
  'daily note': () => dailyBlock(),
  meeting: () => '---\nfolder: Meetings/{{date:YYYY}}\nfilename: {{date:YYYY-MM-DD}} {{title}}\n---\n',
  'client note': () => '---\nfolder: Clients\nfilename: {{title}} {{date:YYYY-MM-DD}}\n---\n'
};

/** Adds the folder and filename lines of `block` to a template, keeping everything in it. */
function addPlace(src, block) {
  const nl = src.includes('\r\n') ? '\r\n' : '\n';
  const lines = block.split('\n').slice(1, 3).join(nl) + nl;
  return BLOCK.test(src) ? src.replace(/^\uFEFF?---[ \t]*\r?\n/, (m) => m + lines) : '---' + nl + lines + '---' + nl + src.replace(/^\uFEFF/, '');
}

/**
 * Templates from before 1.4.3 don't say where their notes go. Once per vault, offers to add
 * that to the ready-made ones. Closing the question asks again at the next start.
 */
export async function offerTemplateUpdate() {
  const s = ctx.settings, vault = s.vault;
  if (!vault || s.templatePlacesAsked?.[vault] || !(await P.exists(templatesDir()))) return;
  const old = [];
  for (const t of await listTemplates()) {
    const key = t.name.toLowerCase();
    const place = key === (s.dailyTemplate || '').trim().toLowerCase() ? PLACES['daily note'] : PLACES[key];
    if (!place || /\.canvas$/i.test(t.path)) continue;
    const src = await P.readText(t.path), tpl = splitTemplate(src);
    if (tpl.error || tpl.folder != null || tpl.filename != null) continue;
    const block = await place();
    const at = placeNote(splitTemplate(block), { title: 'Title' });
    if (!at.error) old.push({ ...t, src, block, to: [...at.folders, at.name + (/\.\w+$/.exec(t.path) || ['.md'])[0]].join('/') });
  }
  const done = () => { (s.templatePlacesAsked ||= {})[vault] = true; ctx.saveSettings?.(); };
  if (!old.length) { done(); return; }
  const m = modal(`
    <h2>Update your templates?</h2>
    <p>Templates can now say where their notes are saved. <b>Update</b> adds two lines for that at the top of the ticked templates. Nothing else in them changes.</p>
    ${old.map((t, i) => `<label class="chk"><input type="checkbox" data-i="${i}" checked> <span><b>${esc(t.name)}</b><br><span class="hint">New notes go to <code>${esc(t.to)}</code></span></span></label>`).join('')}
    <p class="hint">With <b>Keep my version</b>, your templates work as before. You can add the lines later: Help in the Templates window (Settings menu) shows how.</p>
    <div class="modal-actions"><button class="bt" id="tu-keep">Keep my version</button><button class="bt primary" id="tu-ok">Update</button></div>`);
  m.el.querySelector('#tu-keep').onclick = () => { done(); m.close(); };
  m.el.querySelector('#tu-ok').onclick = async () => {
    const picked = old.filter((t, i) => m.el.querySelector(`[data-i="${i}"]`).checked);
    m.close();
    try {
      for (const t of picked) {
        // Synced or edited while the question was open: leave it alone.
        if (await P.readText(t.path) === t.src) await P.writeText(t.path, addPlace(t.src, t.block));
      }
      done();
      if (picked.length) ctx.flash(`Updated ${picked.length} template${picked.length === 1 ? '' : 's'}`);
    } catch (e) { P.showError('The templates couldn’t be updated.\n\n' + e); }
  };
  m.el.querySelector('#tu-ok').focus();
}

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
  const ok = await P.confirm(`Templates now live in the vault’s hidden “${TEMPLATE_DIR}” folder, out of the vault list.\n\nMove the folder “${P.baseName(old)}” (${files.length} template${files.length === 1 ? '' : 's'}) there?`, 'Move');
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
    if (!(await P.exists(p))) await P.writeText(p, await PLACES[name.replace('.md', '').toLowerCase()]() + text);
  }
}

/** Remembers, per vault, that the ready-made templates were offered. */
function setupDone() {
  (ctx.settings.templatesSetup ||= {})[ctx.settings.vault] = true;
  ctx.saveSettings?.();
}

/** The name of the template at `path`, or '' when it isn't one. */
export function templateName(path) {
  if (!path || !ctx?.settings.vault || !P.inside(path, templatesDir())) return '';
  return P.baseName(path).replace(/\.(md|markdown)$/i, '');
}

/** The templates, creating the folder with examples the first time. */
async function templatesOrSetup() {
  const list = await listTemplates();
  if (list.length) return list;
  const ok = await P.confirm('There are no templates yet. Add three examples (Daily note, Meeting, Client note)?\n\nEdit them, or add your own, in Settings › Templates… or with File › New › Template….', 'Add defaults');
  if (!ok) return [];
  await writeExamples();
  setupDone();
  return listTemplates();
}

/** File › New › Template…: the current tab's text becomes a template. */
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
  const problem = templateStatus(path, v.state.doc.toString())?.error;
  if (problem) { P.showError('The template wasn’t saved.\n\n' + problem); return; }
  await P.makeDir(templatesDir());
  await P.writeText(path, v.state.doc.toString());
  ctx.flash('Saved template ' + name.replace(/\.(md|markdown)$/i, ''));
}

/** Asks for a template's file name, adding `ext` if none is typed. Null when canceled or not usable. */
async function askTemplateName(title, value, ok, ext) {
  let name = (await ctx.askName(title, value, ok))?.trim();
  if (!name) return null;
  if (BAD.test(name) || name.startsWith('.')) { P.showError('A name can’t start with a dot or contain \\ / : * ? " < > |'); return null; }
  if (!TEMPLATE_EXT.test(name)) name += ext;
  return name;
}

/** Copies files into the template folder; a name already in use gets a number. */
async function importTemplates() {
  const files = await P.pickFiles([{ name: 'Templates', extensions: ['md', 'markdown', 'txt', 'canvas'] }]);
  if (files.length) await P.makeDir(templatesDir());
  for (const f of files) {
    const name = P.baseName(f);
    if (!TEMPLATE_EXT.test(name)) { P.showError(`${name} can’t be a template. Use a Markdown, text or canvas file.`); continue; }
    try {
      // Templates aren't encrypted, so an encrypted note must not end up here as plain text.
      if (await P.isSecure(f)) { P.showError(`${name} is encrypted, so it wasn’t imported.`); continue; }
      const [, stem, ext] = /^(.*)(\.\w+)$/.exec(name);
      let to = P.join(templatesDir(), name);
      for (let n = 2; await P.exists(to); n++) to = P.join(templatesDir(), `${stem} ${n}${ext}`);
      await P.writeText(to, await P.readText(f));
    } catch (e) { P.showError(`Couldn’t import ${name}: ${e}`); }
  }
}

/** Settings › Templates…: the installed templates. A click opens one to edit. */
/** The template buttons, help, first-use offer and list: for the Templates window or Preferences. */
export const TEMPLATE_TOOLS = `
      <button class="bt" data-t="new" title="Create an empty template and open it">New</button>
      <button class="bt" data-t="import" title="Add Markdown, text or canvas files as templates">Import</button>
      <button class="bt" data-t="rename" title="Then click the template to rename">Rename</button>
      <button class="bt" data-t="delete" title="Then click the template to move to the ${P.isWindows ? 'Recycle Bin' : 'Trash'}">Delete</button>`;
export const TEMPLATE_HELP = `
      <p>Click a template to edit it. Use one with File › New › Note from Template… or Edit › Insert Template…. File › New › Template… turns the current tab into one.</p>
      <p>These are filled in when a template is used: <code>{{title}}</code> <code>{{date}}</code> <code>{{time}}</code> <code>{{date:dddd, MMMM D}}</code> <code>{{yesterday}}</code> <code>{{tomorrow}}</code>. <code>{{cursor}}</code> is where the caret goes.</p>
      <p>To choose where new notes go, start the template with these lines. They aren't copied into the note. Folders are inside the vault and are made when needed.</p>
      <p><code>---</code><br><code>folder: Journal/{{date:YYYY}}/{{date:MM}}</code><br><code>filename: {{date:YYYY-MM-DD}}</code><br><code>---</code></p>
      <p>Templates are kept in the vault's hidden <code>${TEMPLATE_DIR}</code> folder.</p>`;
export const TEMPLATE_BODY = `
    <p class="tp-note" role="status" hidden></p>
    <div class="tp-setup" hidden>
      <p>Would you like to start with some ready-made templates?</p>
      <p class="hint">Daily note, Meeting and Client note. You can change or delete them at any time.</p>
      <div class="row"><button class="bt primary" data-t="defaults">Add defaults</button><button class="bt" data-t="none">Start empty</button></div>
    </div>
    <div class="th-list tp-list"></div>`;

export async function openTemplatesWindow() {
  if (!ctx.settings.vault) { P.showError('Templates are kept in the vault. Choose a vault in Preferences first.'); return; }
  const m = modal(`
    <h2>Templates</h2>
    <div class="dlg-tools tp-tools">${TEMPLATE_TOOLS}
      <button class="bt" data-help>Help</button>
    </div>
    <div class="help hint">${TEMPLATE_HELP}</div>
    ${TEMPLATE_BODY}`);
  m.el.querySelector('.modal').classList.add('th-modal');
  await wireTemplates(m.el, m.el.querySelector('.modal'), { close: m.close });
  setTimeout(() => (m.el.querySelector('.tp-setup:not([hidden]) .primary') || m.el.querySelector('[data-p]') || m.el.querySelector('[data-t=new]')).focus(), 0);
}

/**
 * The template list and its buttons inside `root`. `close()` closes what holds it before a
 * template opens in a tab; Esc on `keys` stops a Rename or Delete that waits for a click.
 */
export async function wireTemplates(root, keys, { close }) {
  let list = await listTemplates();
  let action = ''; // 'rename' or 'delete' while waiting for a template to be picked
  const $ = (q) => root.querySelector(q);
  const tools = $('.tp-tools');
  const box = $('.tp-list');
  const kind = (f) => /\.canvas$/i.test(f) ? 'Canvas' : /\.txt$/i.test(f) ? 'Text' : 'Markdown';
  const draw = () => {
    const setup = !list.length && !ctx.settings.templatesSetup?.[ctx.settings.vault];
    $('.tp-setup').hidden = !setup;
    tools.hidden = box.hidden = setup;
    if (!list.length) action = '';
    box.innerHTML = list.length
      ? list.map((t) => `<button class="th-item" data-p="${esc(t.path)}"><span class="th-name">${esc(t.name)}</span><span class="th-kind">${kind(t.file)}</span></button>`).join('')
      : '<div class="tp-empty"><p class="hint">No templates yet. Use <b>New</b> or <b>Import</b>, or start with the ready-made ones.</p><button class="bt" data-t="defaults">Add defaults</button></div>';
    for (const k of ['rename', 'delete']) {
      const b = tools.querySelector(`[data-t=${k}]`);
      b.disabled = !list.length;
      b.setAttribute('aria-pressed', String(action === k));
    }
    $('.tp-note').hidden = !action;
    $('.tp-note').textContent = action ? `Click the template to ${action}, or press Esc to cancel.` : '';
  };
  const reload = async () => { action = ''; list = await listTemplates(); draw(); };
  const open = async (path) => { close(); await ctx.openPaths([path]); };
  const create = async () => {
    const name = await askTemplateName('New template', 'My template', 'Create', '.md');
    if (!name) return;
    const path = P.join(templatesDir(), name);
    if (await P.exists(path)) { P.showError('That template already exists.'); return; }
    await P.makeDir(templatesDir());
    await P.writeText(path, /\.canvas$/i.test(name) ? '{\n\t"nodes": [],\n\t"edges": []\n}\n' : '# {{title}}\n\n{{cursor}}\n');
    await open(path);
  };
  const rename = async (t) => {
    const folder = t.name.slice(0, t.name.lastIndexOf('/') + 1); // a template in a subfolder stays there
    const old = t.name.slice(folder.length);
    const name = await askTemplateName('Rename template', old, 'Rename', (/\.\w+$/.exec(t.path) || ['.md'])[0]);
    if (!name || name === P.baseName(t.path)) return;
    const to = P.join(P.dirName(t.path), name);
    if (await P.exists(to)) { P.showError('That template already exists.'); return; }
    await P.renamePath(t.path, to);
    if (ctx.settings.dailyTemplate === t.name) { ctx.settings.dailyTemplate = folder + name.replace(/\.(md|markdown)$/i, ''); ctx.saveSettings?.(); }
  };
  const remove = async (t) => {
    if (await P.confirm(`Move the template “${t.name}” to the ${P.isWindows ? 'Recycle Bin' : 'Trash'}?`, 'Delete')) await P.trashPath(t.path);
  };

  root.addEventListener('click', async (e) => {
    if (!e.target.closest('.tp-tools, .tp-list, .tp-setup')) return;
    const item = list.find((t) => t.path === e.target.closest('[data-p]')?.dataset.p);
    const t = e.target.closest('[data-t]')?.dataset.t;
    try {
      if (item) {
        if (!action) { await open(item.path); return; }
        await (action === 'rename' ? rename(item) : remove(item));
        await reload();
      } else if (t === 'rename' || t === 'delete') { action = action === t ? '' : t; draw(); }
      else if (t === 'new') await create();
      else if (t === 'import') { await importTemplates(); await reload(); }
      else if (t === 'defaults') { await writeExamples(); setupDone(); await reload(); }
      else if (t === 'none') { setupDone(); draw(); }
    } catch (err) { P.showError(String(err)); }
  });
  keys.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && action) { e.stopPropagation(); action = ''; draw(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...box.querySelectorAll('[data-p]')];
    const i = items.indexOf(box.ownerDocument.activeElement);
    if (i < 0) return;
    e.preventDefault();
    items[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
  });
  draw();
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

/**
 * Writes a new note into `folders` of the vault and opens it. Just before writing, the real
 * place on disk is checked too: a link in the vault must not lead the note out of it.
 */
async function createNote(path, body, values) {
  const s = ctx.settings;
  if (!(await P.insideVault(s.vault, path))) { P.showError('The note wasn’t created, because its folder is really outside your vault.\n\n' + path); return false; }
  const { text, cursor } = /\.canvas$/i.test(path) ? { text: body, cursor: -1 } : fillTemplate(body, values);
  try { await P.makeDir(P.dirName(path)); await P.writeText(path, text); }
  catch (e) { P.showError('The note couldn’t be created.\n\n' + e); return false; }
  notes.update(path, text);
  for (let d = P.dirName(path); P.inside(d, s.vault) && !P.samePath(d, s.vault); d = P.dirName(d)) s.vaultOpen[d] = true;
  await ctx.openPaths([path]);
  caretTo(cursor);
  ctx.refreshVault();
  return true;
}
const inVault = (folders) => folders.reduce((d, f) => P.join(d, f), ctx.settings.vault);

/** File › New › Note from Template…. A folder picked by the user (`dir`) wins over the template's. */
export async function newFromTemplate(dir) {
  if (!ctx.settings.vault) return;
  const list = await templatesOrSetup();
  if (!list.length) return;
  const t = await pickTemplate(list, 'Pick a template for the new note…');
  if (!t) return;
  const daily = await dailyTemplate();
  if (!dir && daily.path === t.path) { await openDaily(); return; }
  const ext = (/\.\w+$/.exec(t.path) || ['.md'])[0];
  const src = await P.readText(t.path);
  const tpl = /\.canvas$/i.test(ext) ? { body: src } : splitTemplate(src);
  // Without {{title}} in it, the filename line says it all.
  const ask = tpl.filename == null || /\{\{\s*title\s*\}\}/i.test(tpl.filename);
  let title = '';
  if (ask) {
    title = await ctx.askName('New note from “' + t.name + '”', P.baseName(t.name) + (tpl.filename == null ? ' ' + formatDate(new Date(), 'YYYY-MM-DD') : ''), 'Create');
    if (!title) return;
    title = title.replace(/\.(md|markdown|txt|canvas)$/i, '');
  }
  const values = { title, date: new Date(), dayName: daily.dayName };
  const place = placeNote(tpl, values);
  const problem = place.error || (place.name == null && nameProblem(title));
  if (problem) { P.showError('The note wasn’t created.\n\n' + problem); return; }
  const name = place.name ?? title;
  const path = P.join(dir || inVault(place.folders || []), name + ext);
  if (await P.exists(path)) {
    if (ask) P.showError(name + ext + ' already exists in this folder.'); else await ctx.openPaths([path]);
    return;
  }
  await createNote(path, tpl.body, { ...values, title: title || name });
}

/** Edit › Insert Template…: the filled template goes in at the caret. */
export async function insertTemplate() {
  const v = ctx.view(), tab = ctx.cur();
  if (!v || !tab) return;
  const list = (await templatesOrSetup()).filter((t) => !/\.canvas$/i.test(t.path));
  if (!list.length) return;
  const t = await pickTemplate(list, 'Insert a template at the caret…');
  if (!t) return;
  const { text, cursor } = fillTemplate(splitTemplate(await P.readText(t.path)).body, { title: tab.name.replace(/\.\w+$/, ''), dayName: (await dailyTemplate()).dayName });
  const at = v.state.selection.main;
  v.dispatch({ changes: { from: at.from, to: at.to, insert: text }, selection: { anchor: at.from + (cursor >= 0 ? cursor : text.length) }, scrollIntoView: true });
  v.focus();
}

// ---------------------------------------------------------------- daily notes

/**
 * The daily note template: { path, folder, filename, body, error, dayName }. A template without
 * folder and filename lines keeps daily notes together in the daily notes folder, as before 1.4.3.
 */
async function dailyTemplate() {
  const s = ctx.settings;
  const want = (s.dailyTemplate || '').trim().toLowerCase();
  const t = want && (await listTemplates()).find((x) => x.name.toLowerCase() === want);
  const src = t ? await P.readText(t.path) : '# {{date:dddd, MMMM D, YYYY}}\n\n{{cursor}}\n';
  const tpl = splitTemplate(src);
  const base = splitTemplate(await dailyBlock(!!t && tpl.folder == null && tpl.filename == null));
  const d = { ...tpl, path: t?.path || '', folder: tpl.folder ?? base.folder, filename: tpl.filename ?? base.filename };
  d.dayName = (date) => expand(d.filename, { date }).replace(/\.(md|markdown)$/i, '');
  return d;
}

/** The day a daily note's name stands for, or null. */
function dayOf(name, dayName) {
  const is = (d) => !isNaN(d) && dayName(d).toLowerCase() === name.toLowerCase() && dayName(addDays(d, 1)) !== dayName(d);
  const m = /(\d{4})\D?(\d{2})\D?(\d{2})/.exec(name);
  if (m) { const d = new Date(+m[1], +m[2] - 1, +m[3]); if (is(d)) return d; }
  // Other formats ("December 20"): look through the days around now.
  const now = new Date();
  for (let i = 0; i <= 800; i++) for (const n of [i, -i]) { const d = addDays(now, n); if (is(d)) return d; }
  return null;
}

/** An existing note for that day elsewhere in the daily notes folder, from before year folders. */
async function olderDaily(name, tpl) {
  const bases = [tpl.folder.split('{{')[0].replace(/[^/]*$/, ''), ctx.settings.dailyFolder || ''].map((b) => b.replace(/^\/+|\/+$/g, ''));
  await notes.loading;
  for (const b of bases) {
    const hit = notes.all().find((n) => n.name.toLowerCase() === name.toLowerCase() && (!b || notes.rel(n.path).toLowerCase().startsWith(b.toLowerCase() + '/')));
    if (hit) return hit.path;
  }
  return '';
}

/** Opens today's note (or another day's), creating it from the daily template. */
export async function openDaily(date = new Date()) {
  if (!ctx.settings.vault) return;
  const tpl = await dailyTemplate();
  const place = placeNote(tpl, { title: '', date, dayName: tpl.dayName });
  if (place.error) { P.showError('The daily note can’t be opened, because of a problem at the top of its template (Settings › Templates…).\n\n' + place.error); return; }
  const path = P.join(inVault(place.folders), place.name + '.md');
  const found = await P.exists(path) ? path : await olderDaily(place.name, tpl);
  if (found) { await ctx.openPaths([found]); return; }
  await createNote(path, tpl.body, { title: place.name, date, dayName: tpl.dayName });
}

/** For a daily note: the note before or after it. */
export async function openDailyBeside(step) {
  if (!ctx.settings.vault) return;
  const t = ctx.cur();
  const base = t?.path ? dayOf(noteName(t.path), (await dailyTemplate()).dayName) : null;
  await openDaily(addDays(base || new Date(), step));
}

/** Preferences: opens the daily note template. False when there's none by that name. */
export async function editDailyTemplate() {
  const { path } = await dailyTemplate();
  if (!path) { P.showInfo(`There’s no template called “${ctx.settings.dailyTemplate || ''}”. Add one in Settings › Templates….`); return false; }
  await ctx.openPaths([path]);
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
    if (!target.split(/[\\/]/).includes('..') && /\.\w+$/.test(target) && !/\.(md|markdown)$/i.test(target) && await P.exists(direct)) { await ctx.openPaths([direct]); return; }
  }
  remember();
  if (!path) {
    const rel = target.replace(/\.(md|markdown)$/i, '');
    // A day without a note yet gets a proper daily note.
    const day = rel.includes('/') ? null : dayOf(rel, (await dailyTemplate()).dayName);
    if (day) { await openDaily(day); if (heading) jumpToHeading(heading); return; }
    if (rel.split('/').some((x) => BAD.test(x) || x === '..' || !x.trim())) { P.showError(`“${target}” can’t be used as a note name.`); return; }
    const dir = rel.includes('/') ? ctx.settings.vault : (from && P.inside(from, ctx.settings.vault) ? P.dirName(from) : ctx.settings.vault);
    path = P.join(dir, rel + '.md');
    if (!(await P.insideVault(ctx.settings.vault, path))) { P.showError('The note wasn’t created, because its folder is really outside your vault.\n\n' + path); return; }
    await P.makeDir(P.dirName(path));
    const text = '# ' + P.baseName(rel) + '\n\n';
    await P.writeText(path, text);
    notes.update(path, text);
    ctx.refreshVault();
    ctx.flash('Created ' + P.baseName(path));
  }
  await ctx.openPaths([path]);
  // Not when it turned out to be open in another window, and is shown there.
  if (heading && P.samePath(ctx.cur()?.path || '', path)) jumpToHeading(heading);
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
