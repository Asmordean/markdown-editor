// Find in Files: the side panel's Search tab. Searching runs in Rust; replacing
// is done here so open tabs get the change in their editor (undoable) and
// closed files are rewritten on disk.
import * as P from './platform.js';
import { searchText, searchTyped, extendedOn, setExtended, EXTENDED_HELP } from './search.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let app; // { settings, openAt(path, line, col, len), replaceInTab(path, fn) -> bool|null, currentPath(), focusEditor() }
let last = null; // last search request
let otherFolder = null;

export function initFindInFiles(deps) {
  app = deps;
  const root = $('side-search');
  root.innerHTML = `
    <div class="ff">
      <div class="ff-row"><input id="ff-q" placeholder="Find in files" spellcheck="false" aria-label="Find in files">
        <button class="ff-opt" id="ff-case" title="Match case" aria-pressed="false">Aa</button>
        <button class="ff-opt" id="ff-word" title="Whole word" aria-pressed="false">ab</button>
        <button class="ff-opt" id="ff-re" title="Regular expression" aria-pressed="false">.*</button>
        <button class="ff-opt" id="ff-extended" title="${EXTENDED_HELP}" aria-label="Extended" aria-pressed="false">\\n</button></div>
      <div class="ff-row"><input id="ff-r" placeholder="Replace with" spellcheck="false" aria-label="Replace with">
        <button class="ff-btn" id="ff-replace" title="Replace all in the results">Replace all</button></div>
      <div class="ff-row"><select id="ff-scope" aria-label="Where to search">
          <option value="vault">Vault</option><option value="folder">This file's folder</option><option value="other">Other folder…</option></select>
        <input id="ff-ext" placeholder="md, txt (all files)" spellcheck="false" aria-label="File types" title="File extensions to include, comma separated. Empty means all text files."></div>
      <div class="ff-status" id="ff-status"></div>
    </div>
    <div class="ff-results" id="ff-results"></div>`;
  for (const id of ['ff-case', 'ff-word', 'ff-re', 'ff-extended']) {
    $(id).onclick = () => {
      press(id, !pressed(id));
      // One or the other: a regular expression has its own \n and \t.
      if (id === 'ff-re' && pressed(id)) press('ff-extended', false);
      if (id === 'ff-extended') { if (pressed(id)) press('ff-re', false); setExtended(pressed(id)); }
      run();
    };
  }
  $('ff-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
  $('ff-ext').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); run(); } });
  $('ff-scope').onchange = async () => {
    if ($('ff-scope').value === 'other') {
      const d = await P.pickFolder(otherFolder || app.settings.vault);
      if (!d) { $('ff-scope').value = 'vault'; return; }
      otherFolder = d;
      $('ff-scope').querySelector('option[value=other]').textContent = 'Folder: ' + P.baseName(d);
    }
    run();
  };
  $('ff-replace').onclick = replaceAll;
}

const pressed = (id) => $(id).getAttribute('aria-pressed') === 'true';
const press = (id, on) => $(id).setAttribute('aria-pressed', String(on));

/** Opens the Search tab with `text` (usually the editor selection) filled in. */
export function focusFindInFiles(text) {
  const q = $('ff-q');
  // The choice is shared with the editor's own search. Several lines only fit in the box as \n.
  if (!pressed('ff-re')) press('ff-extended', extendedOn());
  if (text && (!text.includes('\n') || (pressed('ff-extended') && text.length <= 1000))) q.value = searchTyped(text, pressed('ff-extended'));
  q.focus();
  q.select();
  if (q.value) run();
}

function opts() {
  return {
    caseSensitive: pressed('ff-case'),
    wholeWord: pressed('ff-word'),
    regex: pressed('ff-re'),
    extended: pressed('ff-extended'),
    exts: $('ff-ext').value.split(/[\s,;]+/).map((x) => x.replace(/^\*?\./, '').toLowerCase()).filter(Boolean)
  };
}

function scopeRoot() {
  const s = $('ff-scope').value;
  if (s === 'folder') { const p = app.currentPath(); return p ? P.dirName(p) : app.settings.vault; }
  if (s === 'other') return otherFolder || app.settings.vault;
  return app.settings.vault;
}

async function run() {
  const typed = $('ff-q').value;
  const list = $('ff-results');
  last = null; // Replace all is for the results on screen
  if (!typed) { list.innerHTML = ''; $('ff-status').textContent = ''; return; }
  const root = scopeRoot();
  if (!root) { $('ff-status').textContent = 'Save the file first, or pick a folder.'; return; }
  const o = opts();
  const { find: query, problem } = searchText({ find: typed, extended: o.extended, regexp: o.regex });
  if (problem) { list.innerHTML = ''; $('ff-status').textContent = problem; return; }
  $('ff-status').textContent = 'Searching…';
  let res;
  try { res = await P.searchFiles(root, query, o); }
  catch (e) { $('ff-status').textContent = 'Error: ' + e; list.innerHTML = ''; return; }
  if (res.cancelled) return; // a newer search replaced this one
  last = { root, typed, query, ...o, res };
  const n = res.total;
  $('ff-status').textContent = n
    ? `${n}${res.truncated ? '+' : ''} match${n === 1 ? '' : 'es'} in ${res.files.length} file${res.files.length === 1 ? '' : 's'} (${res.scanned} searched)`
    : `No matches (${res.scanned} files searched in ${P.baseName(root) || root})`;
  render(res, root);
}

function render(res, root) {
  const list = $('ff-results');
  list.innerHTML = '';
  for (const f of res.files) {
    const head = document.createElement('div');
    head.className = 'ff-file';
    const rel = f.path.slice(root.length).replace(/^[\\/]/, '');
    head.innerHTML = `<span class="nm">${esc(P.baseName(f.path))}</span><span class="dir">${esc(P.dirName(rel))}</span><span class="cnt">${f.hits.length}</span>`;
    head.title = f.path;
    list.appendChild(head);
    for (const h of f.hits.slice(0, 200)) {
      const b = document.createElement('button');
      b.className = 'ff-hit';
      const start = Math.max(0, h.col - 30);
      const pre = (start ? '…' : '') + h.text.slice(start, h.col).replace(/^\s+/, '');
      b.innerHTML = `<span class="ln">${h.line}</span><span class="tx">${esc(pre)}<mark>${esc(h.text.slice(h.col, h.col + h.len))}${h.more ? '↵' : ''}</mark>${esc(h.text.slice(h.col + h.len, h.col + h.len + 120))}</span>`;
      b.onclick = () => app.openAt(f.path, h.line, h.col, h.len);
      list.appendChild(b);
    }
  }
}

function buildRegExp(o) {
  let src = o.regex ? o.query : o.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (o.wholeWord) src = `\\b(?:${src})\\b`;
  return new RegExp(src, 'gm' + (o.caseSensitive ? '' : 'i'));
}

async function replaceAll() {
  if (!last || !last.res.files.length) return;
  const search = last, { typed, regex, extended } = search, typedWith = $('ff-r').value;
  const { replace: with_, problem } = searchText({ find: typed, replace: typedWith, extended, regexp: regex });
  if (problem) { $('ff-status').textContent = problem; return; }
  const files = last.res.files.map((f) => f.path);
  if (!(await P.confirm(`Replace ${last.res.total}${last.res.truncated ? '+' : ''} match${last.res.total === 1 ? '' : 'es'} of “${typed}” with “${typedWith}” in ${files.length} file${files.length === 1 ? '' : 's'}?\n\nOpen files are changed in the editor (undo works there). Closed files are saved straight to disk.`, 'Replace all'))) return;
  let re;
  try { re = buildRegExp(search); } catch (e) { P.showError('That pattern does not work here: ' + e.message); return; }
  const fn = (text) => text.replace(re, regex ? with_ : () => with_);
  let changed = 0, failed = [];
  for (const path of files) {
    const inTab = app.replaceInTab(path, fn);
    if (inTab != null) { if (inTab) changed++; continue; }
    try {
      const { text, encoding } = await P.readFileText(path);
      const crlf = text.includes('\r\n');
      const out = fn(text.replace(/\r\n/g, '\n'));
      if (out !== text.replace(/\r\n/g, '\n')) { await P.writeText(path, crlf ? out.replace(/\n/g, '\r\n') : out, false, encoding); changed++; }
    } catch (e) { failed.push(P.baseName(path)); }
  }
  $('ff-status').textContent = `Replaced in ${changed} file${changed === 1 ? '' : 's'}.` + (failed.length ? ' Failed: ' + failed.join(', ') : '');
  await run();
}
