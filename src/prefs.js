// Preferences dialog and the first-run "choose your vault" dialog.
import * as P from './platform.js';
import { frameDialog } from './dialog.js';
import { showDialog } from './float.js';
import { THEME_TOOLS, THEME_HELP, wireThemes } from './themepicker.js';
import { TEMPLATE_TOOLS, TEMPLATE_HELP, TEMPLATE_BODY, wireTemplates } from './notesui.js';

const FONT_SUGGESTIONS = [
  'Inter', 'Segoe UI', 'Noto Sans', 'Ubuntu', 'Cantarell', 'Arial', 'Georgia', 'Charter', 'Cambria', 'Merriweather',
  'Source Serif 4', 'Literata', 'iA Writer Quattro S', 'JetBrains Mono', 'Cascadia Code', 'Cascadia Mono', 'Consolas',
  'Fira Code', 'Source Code Pro', 'Hack', 'DejaVu Sans Mono', 'Noto Sans Mono', 'Ubuntu Mono'
];

/**
 * `onDismiss` runs when the dialog is closed with the X, Esc or a click outside it. `modeless`: the rest of ForgePad
 * can be used meanwhile. `key`: the name under which its window's place is remembered (float.js).
 */
export function modal(html, { dismissable = true, onDismiss, modeless = false, key = '' } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap' + (modeless ? ' modeless' : '');
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="${!modeless}">${html}</div>`;
  const dismiss = () => { shown.close(); onDismiss?.(); };
  frameDialog(wrap.firstChild, dismissable ? dismiss : null);
  const shown = showDialog(wrap, { onClose: dismissable ? dismiss : null, modeless, key });
  if (dismissable) {
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) dismiss(); });
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); dismiss(); } });
    // Focus falls back to the page when the focused control is redrawn; Esc still has to work.
    const onKey = (e) => {
      if (!wrap.isConnected) { document.removeEventListener('keydown', onKey); return; }
      if (e.key === 'Escape' && e.target === document.body && [...document.querySelectorAll('.modal-wrap')].at(-1) === wrap) dismiss();
    };
    document.addEventListener('keydown', onKey);
  }
  setTimeout(() => wrap.querySelector('button:not(.dlg-x), input, select')?.focus(), 0);
  return { el: wrap, close: shown.close, focus: shown.focus };
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** First run: the vault must be chosen before anything else. Resolves to { path, history, keep }. */
export function chooseVaultFirstRun(defaultVault) {
  return new Promise((resolve) => {
    const m = modal(`
      <h2>Welcome to ForgePad</h2>
      <p>Pick a folder for your <b>notes vault</b>. ForgePad keeps your unsaved notes in
      <code>.temp</code> and saved versions in <code>.versionhistory</code> inside it, so nothing is lost
      if the app closes. You can change it later in Preferences.</p>
      <label class="fld"><span>Vault folder</span><input id="fr-path" value="${esc(defaultVault)}" spellcheck="false"></label>
      <label class="chk"><input type="checkbox" id="fr-hist" checked> Keep a version history when saving</label>
      <label class="fld"><span>Keep last</span><span class="inline"><input type="number" id="fr-keep" min="1" max="500" value="5"> versions of each file</span></label>
      <p class="hint">Older versions are kept as small compressed files and can be reopened from Vault › Version History. You can change this later in Preferences.</p>
      <div class="modal-actions">
        <button class="bt" id="fr-browse">Browse…</button>
        <button class="bt primary" id="fr-ok">Use folder</button>
      </div>`, { dismissable: false });
    const input = m.el.querySelector('#fr-path');
    m.el.querySelector('#fr-browse').onclick = async () => {
      const d = await P.pickFolder(input.value);
      if (d) input.value = d;
    };
    m.el.querySelector('#fr-ok').onclick = async () => {
      const path = input.value.trim();
      if (!path) return;
      try { await P.makeDir(path); } catch (e) { P.showError('Could not create that folder.\n\n' + e); return; }
      m.close();
      const keep = Math.max(1, Math.min(500, Number(m.el.querySelector('#fr-keep').value) || 5));
      resolve({ path, history: m.el.querySelector('#fr-hist').checked, keep });
    };
  });
}

// Category icons (stroke icons, like the rest of the app).
const ICONS = {
  general: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  appearance: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/>',
  theme: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 0 0 17z" fill="currentColor"/>',
  markdown: '<rect x="2.5" y="5.5" width="19" height="13" rx="2"/><path d="M6 15V9l2.5 3L11 9v6M15.5 9v6M13.5 13l2 2 2-2"/>',
  pictures: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9 8"/>',
  templates: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h5"/>',
  writing: '<path d="M4 7V5h16v2M12 5v14M9 19h6"/>',
  vault: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="12" cy="12" r="3.2"/><path d="M12 8.8V7M12 17v-1.8M15.2 12H17M7 12h1.8"/>',
  printing: '<path d="M7 9V3h10v6M7 17H4v-7h16v7h-3"/><rect x="7" y="14" width="10" height="7"/>',
  updates: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'
};

let lastPage = 'general';

/**
 * Preferences, laid out like KDE's settings windows: a search box and the categories on
 * the left, the chosen page (with tabs where it has several parts) on the right, and
 * OK / Apply / Cancel. Changes wait until Apply or OK; Cancel, Esc or the X drop them.
 * `s` is the live settings object; `apply(key, value)` applies and saves one change.
 * `actions` holds the theme / pictures / vault callbacks (those act straight away).
 */
export function openPreferences(s, themes, apply, actions, page = lastPage) {
  const fontList = `<datalist id="font-list">${FONT_SUGGESTIONS.map((f) => `<option value="${esc(f)}">`).join('')}</datalist>`;
  const sec = (title, body, shown = false) => `<section><h3${shown ? '' : ' class="sr-only"'}>${title}</h3>${body}</section>`;
  // A number box; `pt` shows a px setting in points (px × 0.75).
  const num = (k, { min, max, step, pt = false, unit = '' }) => {
    const v = pt ? +(s[k] * 0.75).toFixed(2) : s[k];
    return `<span class="inline"><input type="number" data-k="${k}"${pt ? ' data-pt' : ''} min="${min}" max="${max}" step="${step}" value="${v}">${unit ? ` <span class="unit">${unit}</span>` : ''}</span>`;
  };
  const sel = (k, opts) => `<select data-k="${k}">${opts.map(([v, t]) => `<option value="${v}"${(s[k] ?? '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  const bk = actions.backupHtml?.() || { tools: '', help: '', body: '' };
  const PAGES = [
    { id: 'general', name: 'General', tabs: [['', sec('General', `
        <label class="fld"><span>Default text file type</span>${sel('newFileType', [['md', 'Markdown (.md)'], ['txt', 'Plain text (.txt)'], ['custom', 'Custom extension']])}</label>
        <label class="fld"><span>Custom extension</span><input data-k="newFileExt" value="${esc(s.newFileExt)}" placeholder="log" maxlength="40" spellcheck="false"></label>
        <p class="hint help" data-about="Default text file type">What File › New starts, and the extension offered when you first save it. A custom extension can be any, such as log, ini or js; ForgePad colours the code of the ones it knows. Notes made in the vault panel are always Markdown unless you type another extension.</p>
        <label class="fld"><span>Recent file limit</span>${num('recentLimit', { min: 0, max: 50, step: 1, unit: 'files' })}</label>
        <label class="fld"><span>Markdown in split view</span>${sel('splitRendered', [['right', 'Rendered on the right'], ['left', 'Rendered on the left']])}</label>
        <p class="hint help" data-about="Markdown in split view">Splitting the view of a Markdown file shows it twice: its source on one side, and rendered on the other.</p>
        <label class="chk"><input type="checkbox" data-k="restoreWindows"${s.restoreWindows !== false ? ' checked' : ''}> Restore previous windows on launch</label>
        <p class="hint help">Every window that was open comes back with its files. When off, only the one you used last does; the others are under Recently Closed Windows in the command palette (Ctrl+Shift+P).</p>
        <label class="chk"><input type="checkbox" data-k="floatWindows"${s.floatWindows !== false ? ' checked' : ''}> Open dialogs in windows of their own</label>
        <p class="hint help">Search, Help, Preferences and the other dialogs can then be dragged off the text and to another screen. When off, they show over the text, inside ForgePad’s window.</p>
        <label class="chk"><input type="checkbox" data-k="autoClose"${s.autoClose !== false ? ' checked' : ''}> Close brackets and quotes automatically</label>
        <p class="hint help">Typing ( [ { or a quotation mark also puts in the closing one after the caret.</p>`)]] },
    { id: 'appearance', name: 'Appearance', tabs: [['', sec('Appearance', `
        <label class="fld"><span>Interface font</span><input data-k="uiFont" list="font-list" placeholder="Default (Inter / Segoe UI)" value="${esc(s.uiFont)}"></label>
        <label class="fld"><span>Size</span>${num('uiSize', { min: 7, max: 18, step: 0.25, unit: 'pt' })}</label>
        <p class="hint help" data-about="Size">The size of the menus, toolbar, side panel, tabs and status bar. 9.75 pt is the usual size.</p>
        <label class="fld"><span>Code and Source mode font</span><input data-k="editorFont" list="font-list" placeholder="Default (JetBrains Mono / Cascadia Code)" value="${esc(s.editorFont)}"></label>
        <p class="hint help" data-about="Fonts">Any font installed on your system works. Type its exact name.</p>
        <label class="fld"><span>Spacing</span>${num('lineGap', { min: 0, max: 24, step: 0.5, unit: 'pt between lines' })}</label>
        <p class="hint help" data-about="Spacing">Space added between the lines of a note, in Source and Rendered mode.</p>
        <label class="fld"><span>Left panel spacing</span>${num('sideGap', { min: 0, max: 12, step: 0.25, unit: 'pt' })}</label>
        <p class="hint help" data-about="Left panel spacing">Space above and below each line of the Outline and Vault lists.</p>
        <label class="chk"><input type="checkbox" data-k="stayRendered"${s.stayRendered !== false ? ' checked' : ''}> Stay rendered while editing</label>
        <p class="hint help">Markdown symbols show only around the caret, tables are edited cell by cell, and selected text gets a formatting toolbar. When off, the whole line you’re on shows its symbols, and clicking a table shows its Markdown.</p>
        <label class="chk"><input type="checkbox" data-k="highlightOnNavigate"${s.highlightOnNavigate !== false ? ' checked' : ''}> Highlight the heading after following a link</label>`)]] },
    { id: 'theme', name: 'Theme', parent: 'appearance', tabs: [['', sec('Theme', `
        <div class="row th-tools">${THEME_TOOLS}</div>
        <div class="hint help">${THEME_HELP}</div>
        <div class="th-list pf-list" role="listbox" tabindex="0"></div>`)]] },
    { id: 'markdown', name: 'Markdown', tabs: [['', sec('Markdown', `
        <label class="fld"><span>Default Markdown display mode</span>${sel('defaultMode', [['rendered', 'Rendered'], ['source', 'Source']])}</label>
        <p class="hint help" data-about="Default Markdown display mode">How a Markdown note looks when it opens. Ctrl+/ switches a tab between the two.</p>
        <label class="fld"><span>Text font</span><input data-k="proseFont" list="font-list" placeholder="Default (Inter / Segoe UI)" value="${esc(s.proseFont)}"></label>
        <label class="fld"><span>Text size</span>${num('rdSize', { min: 7.5, max: 30, step: 0.25, pt: true, unit: 'pt' })}</label>
        <label class="fld"><span>Maximum line width</span>${num('rdWidth', { min: 480, max: 2400, step: 20, unit: 'px' })}</label>
        <label class="chk"><input type="checkbox" data-k="rdFill"${s.rdFill ? ' checked' : ''}> Use the full window width</label>
        <label class="chk"><input type="checkbox" data-k="pasteMarkdown"${s.pasteMarkdown !== false ? ' checked' : ''}> Paste web pages and documents as Markdown</label>
        <p class="hint help">Headings, links, lists and tables pasted from a web page, Word or Google Docs, and cells from a spreadsheet, become Markdown. Ctrl+Shift+V always pastes plain text.</p>
        ${P.isWindows ? `<label class="chk"><input type="checkbox" data-k="emojiMenu"${s.emojiMenu ? ' checked' : ''}> Show Emoji in the right-click menu</label>
        <p class="hint help">Windows' emoji picker. Win+. opens it either way.</p>` : ''}`)]] },
    { id: 'pictures', name: 'Pictures', tabs: [['', sec('Pictures', `
        <label class="fld"><span>Pictures from the web</span>${sel('remoteImages', [['always', 'Always load them'], ['ask', 'Ask for each note'], ['deny', 'Don’t load them']])}</label>
        <div class="fld"><span>Permission cache</span><span class="inline sd-buttons"><button class="bt" id="forget-pictures">Clear…</button><button class="bt" id="manage-pictures">Manage…</button></span></div>
        <p class="hint help" data-about="Pictures">Loading a picture from the web lets its website see that the note was opened. With “Ask”, a box where the picture would be asks once for each note and keeps your answer; pictures not loaded show as a placeholder you can click. Pictures from outside the vault are asked about the same way, because they break if those files move. Manage… shows the notes with an answer and removes them one by one; Clear… removes them all, so every note asks again.</p>`)]] },
    { id: 'templates', name: 'Templates', tabs: [['', sec('Templates', `
        <div class="row tp-tools">${TEMPLATE_TOOLS}</div>
        <div class="hint help">${TEMPLATE_HELP}</div>
        ${TEMPLATE_BODY}
        <label class="fld pf-daily"><span>Daily note template</span><input data-k="dailyTemplate" value="${esc(s.dailyTemplate)}" placeholder="(none)" spellcheck="false"></label>
        <p class="hint help" data-about="Daily notes">The calendar button on the toolbar opens today's note, made from this template. The lines at the top of the template say where daily notes go, such as <code>folder: Journal/{{date:YYYY}}/{{date:MM}}</code> and <code>filename: {{date:YYYY-MM-DD}}</code>. Codes: YYYY year, MM month, DD day, dddd weekday, MMMM month name.</p>`)]] },
    { id: 'writing', name: 'Writing', tabs: [['', sec('Writing', `
        <label class="chk"><input type="checkbox" data-k="spell"${s.spell ? ' checked' : ''}> Automatic spell check</label>
        <p class="hint help" data-about="Spell check">Checks Markdown and plain text as you type. Code is skipped.</p>
        <label class="fld"><span>Dictionary</span>${sel('spellLang', [...(P.isWindows ? [['', 'System default']] : [['', 'Automatic']]), ['en_CA', 'English (Canada)'], ['en_GB', 'English (UK)'], ['en_US', 'English (US)'], ...(P.isWindows ? [] : [['system', 'The system’s']])])}</label>
        <p class="hint help" data-about="Dictionary">${P.isWindows
          ? 'The English dictionaries come with ForgePad. For other languages choose System default, and add the language in Windows under Settings › Time &amp; language › Language &amp; region.'
          : 'The English dictionaries come with ForgePad, and Automatic picks the one for your system’s language. For other languages, Automatic and The system’s use the Hunspell dictionaries installed on your computer; restart ForgePad after adding one.'}</p>
        <div class="fld"><span>Your dictionary</span><span class="inline"><button class="bt" id="edit-words">Edit words…</button></span></div>
        <p class="hint help" data-about="Your dictionary">Words that are never marked as misspelled. Right-click a marked word to add it, or use Edit › Add Word to Dictionary.</p>`)]] },
    { id: 'printing', name: 'Printing', tabs: [['', sec('Printing', `
        <label class="fld"><span>Paper size</span>${sel('printPaper', [['letter', 'Letter (8.5 × 11 in)'], ['legal', 'Legal (8.5 × 14 in)'], ['a4', 'A4 (210 × 297 mm)'], ['a5', 'A5 (148 × 210 mm)']])}</label>
        <label class="fld"><span>Margins</span>${sel('printMargin', [['narrow', 'Narrow (0.5 in)'], ['normal', 'Normal (0.75 in)'], ['wide', 'Wide (1 in)']])}</label>
        <label class="fld"><span>Text size</span>${num('printSize', { min: 6, max: 24, step: 0.5, unit: 'pt' })}</label>
        <p class="hint help" data-about="Printing">Used by File › Print and File › Export › PDF. The print window can still change the paper and margins for one print.</p>`)]] },
    { id: 'vault', name: 'Vault', tabs: [
      ['Vault', sec('Vault', `
        <label class="fld"><span>Vault folder</span><span class="inline wide"><input id="vault-path" class="grow" value="${esc(s.vault)}" readonly><button class="bt" data-act="changeVault">Change…</button></span></label>
        <label class="chk"><input type="checkbox" data-k="historyEnabled"${s.historyEnabled ? ' checked' : ''}> Keep a version history when saving</label>
        <label class="fld"><span>Keep last</span>${num('historyKeep', { min: 1, max: 500, step: 1, unit: 'versions of each file' })}</label>
        <p class="hint help" data-about="Version history">Versions are gzip files in <code>${esc(s.vault ? P.join(s.vault, '.versionhistory') : '.versionhistory')}</code>. Open them with Vault › Version History.</p>`)],
      ['Remote Vault', sec('Remote Vault', `
        <div class="row bk-tools">${bk.tools}</div>
        ${bk.help}
        <div class="pf-backup">${bk.body}</div>
        <p class="hint help" data-about="Changes">Remote Vault settings are saved as you change them. The server's files are under Vault › Remote Vault….</p>`)]
    ] },
    { id: 'updates', name: 'Updates', tabs: [['', sec('Updates', `
        <div class="fld"><span>Version</span><p class="pf-version">ForgePad ${esc(actions.version?.() || '')}</p></div>
        <label class="chk"><input type="checkbox" data-k="checkUpdates"${s.checkUpdates ? ' checked' : ''}> Check for updates when ForgePad starts</label>
        <div class="fld"><span></span><span class="inline"><button class="bt" data-act="checkUpdates">Check now</button></span></div>`)]] }
  ];
  // `page` may name a tab too, as 'vault/1'.
  const [pageId, startTab] = String(page).split('/');
  page = pageId;
  if (!PAGES.some((p) => p.id === page)) page = 'general';
  // The help texts move to the help panel when the dialog opens, so their words are kept here.
  const helpWords = new Map();
  for (const p of PAGES) p.tabs.forEach(([, html], i) => {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    helpWords.set(p.id + '/' + i, [...tmp.querySelectorAll('.help')].map((e) => e.textContent).join(' '));
  });
  const icon = (id) => `<svg class="pf-ico" viewBox="0 0 24 24" aria-hidden="true">${ICONS[id] || ''}</svg>`;

  const m = modal(`
    <h2>Preferences</h2>
    <div class="pf">
      <div class="pf-side">
        <input type="search" class="pf-search" placeholder="Search…" aria-label="Search settings">
        <div class="pf-cats" role="tablist" aria-orientation="vertical">
          ${PAGES.map((p) => `<button class="pf-cat${p.parent ? ' sub' : ''}" role="tab" data-page="${p.id}">${icon(p.id)}<span>${p.name}</span></button>`).join('')}
        </div>
        <p class="pf-none hint" hidden>No setting matches.</p>
      </div>
      <div class="pf-main">
        ${PAGES.map((p) => `<div class="pf-page" data-page="${p.id}" role="tabpanel" hidden>
          <div class="pf-title">${p.name}</div>
          ${p.tabs.length > 1 ? `<div class="pf-tabs" role="tablist">${p.tabs.map(([t], i) => `<button class="pf-tab" role="tab" data-tab="${i}">${t}</button>`).join('')}</div>` : ''}
          <div class="pf-scroll">${p.tabs.map(([, html], i) => `<div class="pf-pane prefs" data-tab="${i}">${html}</div>`).join('')}</div>
        </div>`).join('')}
        <div class="pf-actions">
          <button class="bt" data-help>Help</button>
          <span class="pf-gap"></span>
          <button class="bt primary" id="pref-done">OK</button>
          <button class="bt" id="pref-apply" disabled>Apply</button>
          <button class="bt" id="pref-cancel">Cancel</button>
        </div>
      </div>
    </div>
    ${fontList}`, { onDismiss: () => onDismiss(), key: 'preferences' });
  let onDismiss = () => {};
  const $ = (q) => m.el.querySelector(q);
  const all = (q) => [...m.el.querySelectorAll(q)];
  $('.modal').classList.add('pf-modal');

  // ---- pages and tabs
  const tabOf = new Map(PAGES.map((p) => [p.id, 0]));
  if (startTab) tabOf.set(page, Number(startTab) || 0);
  const showTab = (pageEl, i) => {
    pageEl.querySelectorAll('.pf-tab').forEach((t) => { const on = Number(t.dataset.tab) === i; t.classList.toggle('on', on); t.setAttribute('aria-selected', on); });
    pageEl.querySelectorAll('.pf-pane').forEach((p) => { p.hidden = Number(p.dataset.tab) !== i; });
    tabOf.set(pageEl.dataset.page, i);
  };
  const show = (id) => {
    page = lastPage = id;
    all('.pf-cat').forEach((c) => { const on = c.dataset.page === id; c.classList.toggle('on', on); c.setAttribute('aria-selected', on); });
    all('.pf-page').forEach((p) => { p.hidden = p.dataset.page !== id; if (!p.hidden) showTab(p, tabOf.get(id)); });
  };
  all('.pf-cat').forEach((c) => c.addEventListener('click', () => show(c.dataset.page)));
  $('.pf-cats').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const vis = all('.pf-cat').filter((c) => !c.hidden);
    const i = vis.findIndex((c) => c.dataset.page === page) + (e.key === 'ArrowDown' ? 1 : -1);
    if (vis[i]) { show(vis[i].dataset.page); vis[i].focus(); }
  });
  all('.pf-tab').forEach((t) => t.addEventListener('click', () => showTab(t.closest('.pf-page'), Number(t.dataset.tab))));

  // ---- search: the categories (and tabs) with a matching setting, matches marked
  const words = new Map();
  for (const pane of all('.pf-pane')) words.set(pane, (pane.textContent + ' ' + helpWords.get(pane.closest('.pf-page').dataset.page + '/' + pane.dataset.tab)).toLowerCase());
  const rows = (pane) => [...pane.querySelectorAll('.fld, .chk, .hint.help')];
  $('.pf-search').addEventListener('input', () => {
    const q = $('.pf-search').value.trim().toLowerCase();
    all('.pf-hit').forEach((el) => el.classList.remove('pf-hit'));
    let firstPage = null;
    for (const p of PAGES) {
      const pageEl = $(`.pf-page[data-page="${p.id}"]`);
      const panes = [...pageEl.querySelectorAll('.pf-pane')];
      const hits = panes.filter((pane) => !q || words.get(pane).includes(q) || p.name.toLowerCase().includes(q));
      $(`.pf-cat[data-page="${p.id}"]`).hidden = !hits.length;
      pageEl.querySelectorAll('.pf-tab').forEach((t) => t.classList.toggle('dim', !!q && !hits.includes(panes[Number(t.dataset.tab)])));
      if (q) for (const pane of hits) for (const r of rows(pane)) if (r.textContent.toLowerCase().includes(q) || r.querySelector('input,select')?.value?.toLowerCase().includes(q)) r.classList.add('pf-hit');
      if (hits.length && !firstPage) firstPage = p.id;
      if (q && hits.length) tabOf.set(p.id, Number(hits[0].dataset.tab));
    }
    $('.pf-none').hidden = !!firstPage;
    if (firstPage && $(`.pf-cat[data-page="${page}"]`).hidden) show(firstPage);
    else if (firstPage) show(page);
  });

  // ---- changes wait for Apply / OK
  const pending = new Map();
  const val = (k) => (pending.has(k) ? pending.get(k) : s[k]);
  // Every touched setting is applied on OK (re-applying one is harmless); Apply lights up for real changes.
  const dirty = () => { $('#pref-apply').disabled = ![...pending].some(([k, v]) => v !== s[k]); };
  const applyAll = () => {
    for (const [k, v] of pending) apply(k, v);
    pending.clear();
    dirty();
  };
  const refreshWidth = () => { $('[data-k=rdWidth]').disabled = !!val('rdFill'); };
  const refreshExt = () => { $('[data-k=newFileExt]').disabled = val('newFileType') !== 'custom'; };
  refreshWidth();
  refreshExt();
  all('[data-k]').forEach((inp) => {
    const k = inp.dataset.k;
    const ev = inp.type === 'text' || inp.tagName === 'INPUT' && inp.type !== 'checkbox' ? 'input' : 'change';
    inp.addEventListener(ev, () => {
      let v = inp.type === 'checkbox' ? inp.checked : inp.type === 'number' ? Number(inp.value) : inp.value;
      if (inp.type === 'number') {
        if (inp.value === '' || !isFinite(v) || v < Number(inp.min || 0) || v > Number(inp.max || Infinity)) return;
        if (inp.hasAttribute('data-pt')) v = +(v / 0.75).toFixed(3); // shown in pt, kept in px
      }
      pending.set(k, v);
      dirty();
      if (k === 'rdFill') refreshWidth();
      if (k === 'newFileType') refreshExt();
    });
  });
  // Theme: picking one shows it straight away; it's kept with Apply / OK, and Cancel puts the old one back.
  const themeAtOpen = s.theme;
  wireThemes($('.pf-page[data-page=theme]'), actions.themeCtx(), {
    commit: () => { applyAll(); m.close(); },
    onPick: (id) => { pending.set('theme', id); dirty(); }
  });
  const cancel = () => { if (val('theme') !== s.theme || s.theme !== themeAtOpen) actions.previewTheme(s.theme); };
  $('#pref-apply').onclick = applyAll;
  $('#pref-done').onclick = () => { applyAll(); m.close(); };
  $('#pref-cancel').onclick = () => { m.close(); cancel(); };
  onDismiss = cancel;

  // ---- Templates and Remote Vault act straight away, as in their own windows
  if (s.vault) wireTemplates($('.pf-page[data-page=templates]'), $('.pf-page[data-page=templates]'), { close: () => { applyAll(); m.close(); } });
  else $('.pf-page[data-page=templates] .tp-list').innerHTML = '<p class="hint">Templates are kept in the vault. Choose a vault first.</p>';
  actions.wireBackup?.($('.pf-page[data-page=vault]'));

  // ---- buttons that act straight away
  const forgetLabel = () => { $('#forget-pictures').disabled = !Object.keys(actions.pictureChoices()).length; };
  forgetLabel();
  $('#forget-pictures').onclick = async () => { await actions.forgetPictures(); forgetLabel(); };
  $('#manage-pictures').onclick = () => managePictures(actions, forgetLabel);
  $('#edit-words').onclick = () => editWords(s.dictionary || [], (list) => apply('dictionary', list));
  all('[data-act]').forEach((b) => {
    b.onclick = async () => {
      const act = b.dataset.act;
      // These open another window in place of Preferences: keep what was changed here.
      const leaves = act !== 'changeVault' && act !== 'checkUpdates';
      if (leaves) applyAll();
      const r = await actions[act]?.();
      if (act === 'changeVault' && r) $('#vault-path').value = r;
      if (leaves && r !== false) m.close();
    };
  });

  show(page);
  setTimeout(() => $('.pf-search').focus(), 0);
  return m;
}

/** The user's own spelling dictionary: one word a line. */
function editWords(words, save) {
  const m = modal(`
    <h2>Your dictionary</h2>
    <p class="hint">Words that are never marked as misspelled, one on each line. A word in lower case also counts with a capital.</p>
    <textarea class="dict-words" rows="14" spellcheck="false" aria-label="Words">${esc(words.join('\n'))}</textarea>
    <div class="modal-actions"><button class="bt" id="dw-cancel">Cancel</button><button class="bt primary" id="dw-save">Save</button></div>`);
  const box = m.el.querySelector('textarea');
  m.el.querySelector('#dw-cancel').onclick = m.close;
  m.el.querySelector('#dw-save').onclick = () => {
    save([...new Set(box.value.split(/\s+/).filter(Boolean))].sort((a, b) => a.localeCompare(b)));
    m.close();
  };
  setTimeout(() => box.focus(), 0);
}

/**
 * Picture permissions, like a browser's list of site data: the notes with an answer about pictures,
 * a search, and Remove / Remove all. Nothing changes until Save changes. `done` runs after saving.
 */
export function managePictures(actions, done) {
  let all = actions.pictureChoices();
  const vault = actions.vault();
  const name = (p) => (vault && p.startsWith(vault + '/') ? p.slice(vault.length + 1) : p);
  const said = (v, yes, no) => (v === true ? yes : v === false ? no : '—');
  const m = modal(`
    <h2>Picture permissions</h2>
    <p class="hint">Notes keep your answer about pictures from the web and from outside the vault. Remove a note to have it ask again.</p>
    <input type="search" class="pm-search" placeholder="Search notes" aria-label="Search notes">
    <div class="pm-list" role="listbox" aria-multiselectable="true" tabindex="0">
      <div class="pm-row pm-head"><span>Note</span><span>From the web</span><span>Outside the vault</span></div>
      <div class="pm-rows"></div>
    </div>
    <div class="modal-actions">
      <button class="bt" id="pm-remove">Remove</button><button class="bt" id="pm-remove-all">Remove all</button>
      <span class="pm-gap"></span>
      <button class="bt" id="pm-cancel">Cancel</button><button class="bt primary" id="pm-save">Save changes</button>
    </div>`);
  const $ = (q) => m.el.querySelector(q);
  const rows = $('.pm-rows'), search = $('.pm-search');
  let shown = [], picked = new Set(), anchor = -1;
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    shown = Object.keys(all).filter((p) => !q || name(p).toLowerCase().includes(q)).sort((a, b) => name(a).localeCompare(name(b)));
    rows.innerHTML = shown.length ? shown.map((p, i) => `<div class="pm-row${picked.has(p) ? ' sel' : ''}" role="option" aria-selected="${picked.has(p)}" data-i="${i}" title="${esc(p)}">`
      + `<span>${esc(name(p))}</span><span>${said(all[p].web, 'Load', 'Don’t load')}</span><span>${said(all[p].outside, 'Show', 'Don’t show')}</span></div>`).join('')
      : `<p class="pm-empty">${Object.keys(all).length ? 'No note matches.' : 'No note has an answer about pictures.'}</p>`;
    $('#pm-remove').disabled = !picked.size;
    $('#pm-remove-all').disabled = !shown.length;
  };
  rows.addEventListener('mousedown', (e) => {
    const r = e.target.closest('.pm-row');
    if (!r) return;
    const i = Number(r.dataset.i), p = shown[i];
    if (e.shiftKey && anchor >= 0) { picked = new Set(shown.slice(Math.min(anchor, i), Math.max(anchor, i) + 1)); }
    else if (e.ctrlKey || e.metaKey) { picked.has(p) ? picked.delete(p) : picked.add(p); anchor = i; }
    else { picked = new Set([p]); anchor = i; }
    draw();
  });
  const remove = (list) => { for (const p of list) { delete all[p]; picked.delete(p); } anchor = -1; draw(); };
  $('.pm-list').addEventListener('keydown', (e) => { if (e.key === 'Delete' && picked.size) remove([...picked]); });
  search.addEventListener('input', () => { picked.clear(); anchor = -1; draw(); });
  $('#pm-remove').onclick = () => remove([...picked]);
  $('#pm-remove-all').onclick = () => remove(shown);
  $('#pm-cancel').onclick = m.close;
  $('#pm-save').onclick = () => { actions.setPictureChoices(all); m.close(); done?.(); };
  draw();
  search.focus();
  return m;
}
