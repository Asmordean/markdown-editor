// Preferences dialog and the first-run "choose your vault" dialog.
import * as P from './platform.js';
import { frameDialog } from './dialog.js';

const FONT_SUGGESTIONS = [
  'Inter', 'Segoe UI', 'Noto Sans', 'Ubuntu', 'Cantarell', 'Arial', 'Georgia', 'Charter', 'Cambria', 'Merriweather',
  'Source Serif 4', 'Literata', 'iA Writer Quattro S', 'JetBrains Mono', 'Cascadia Code', 'Cascadia Mono', 'Consolas',
  'Fira Code', 'Source Code Pro', 'Hack', 'DejaVu Sans Mono', 'Noto Sans Mono', 'Ubuntu Mono'
];

/** `onDismiss` runs when the dialog is closed with the X, Esc or a click outside it. */
export function modal(html, { dismissable = true, onDismiss } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  const dismiss = () => { close(); onDismiss?.(); };
  frameDialog(wrap.firstChild, dismissable ? dismiss : null);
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
  return { el: wrap, close };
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
      <p class="hint">Older versions are kept as small compressed files and can be reopened from File › Version history. You can change this later in Preferences.</p>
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
  appearance: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/>',
  rendered: '<path d="M4 5h16M4 10h10M4 15h16M4 20h8"/>',
  pictures: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9 8"/>',
  notes: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h5"/>',
  writing: '<path d="M4 7V5h16v2M12 5v14M9 19h6"/>',
  vault: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="12" cy="12" r="3.2"/><path d="M12 8.8V7M12 17v-1.8M15.2 12H17M7 12h1.8"/>',
  sync: '<path d="M20 12a8 8 0 0 1-14 5.3M4 12a8 8 0 0 1 14-5.3"/><path d="M18 3v4h-4M6 21v-4h4"/>',
  updates: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'
};

let lastPage = 'appearance';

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
  const PAGES = [
    { id: 'appearance', name: 'Appearance', tabs: [
      ['General', sec('Appearance', `
        <label class="fld"><span>Theme</span><span class="inline"><input readonly value="${esc(themes[s.theme]?.name || s.theme)}"><button class="bt" data-act="themeWindow">Theme…</button></span></label>
        <p class="hint help">Preview, apply, import, export and edit themes, and the Markdown appearance.</p>
        <label class="fld"><span>Interface font</span><input data-k="uiFont" list="font-list" placeholder="Default (Inter / Segoe UI)" value="${esc(s.uiFont)}"></label>
        <label class="fld"><span>Code and Source mode font</span><input data-k="editorFont" list="font-list" placeholder="Default (JetBrains Mono / Cascadia Code)" value="${esc(s.editorFont)}"></label>
        <p class="hint help" data-about="Fonts">Any font installed on your system works. Type its exact name.</p>`)],
      ['Spacing', sec('Spacing', `
        <label class="fld"><span>Text line spacing</span><span class="inline wide"><input type="range" min="1" max="2.4" step="0.05" data-k="lineSpacing" value="${s.lineSpacing}"><b class="val" id="ls-val">${s.lineSpacing}</b></span></label>
        <p class="hint help">Rendered Markdown uses a little more (this value + 0.1).</p>
        <label class="fld"><span>Outline and Vault list spacing</span><span class="inline wide"><input type="range" min="0" max="8" step="1" data-k="sideSpacing" value="${s.sideSpacing}"><b class="val" id="ss-val">${s.sideSpacing} px</b></span></label>`)]
    ] },
    { id: 'rendered', name: 'Rendered Markdown', tabs: [
      ['Text', sec('Rendered Markdown', `
        <label class="fld"><span>Text font</span><input data-k="proseFont" list="font-list" placeholder="Default (Inter / Segoe UI)" value="${esc(s.proseFont)}"></label>
        <label class="fld"><span>Text size (px)</span><span class="inline"><input type="number" min="10" max="40" step="0.5" data-k="rdSize" value="${s.rdSize}"></span></label>
        <label class="fld"><span>Maximum line width</span><span class="inline wide"><input type="range" min="480" max="2400" step="20" data-k="rdWidth" value="${s.rdWidth}"${s.rdFill ? ' disabled' : ''}><b class="val" id="w-val">${s.rdFill ? 'window width' : s.rdWidth + ' px'}</b></span></label>
        <label class="chk"><input type="checkbox" data-k="rdFill"${s.rdFill ? ' checked' : ''}> Use the full window width</label>`)],
      ['Behaviour', sec('Rendered Markdown behaviour', `
        <label class="fld"><span>New Markdown tabs open in</span><select data-k="defaultMode">
          <option value="source"${s.defaultMode === 'source' ? ' selected' : ''}>Source mode</option>
          <option value="rendered"${s.defaultMode === 'rendered' ? ' selected' : ''}>Rendered mode</option></select></label>
        <label class="chk"><input type="checkbox" data-k="stayRendered"${s.stayRendered !== false ? ' checked' : ''}> Stay rendered while editing</label>
        <p class="hint help">Markdown symbols show only around the caret, tables are edited cell by cell, and selected text gets a formatting toolbar. When off, the whole line you’re on shows its symbols, and clicking a table shows its Markdown.</p>
        <label class="chk"><input type="checkbox" data-k="highlightOnNavigate"${s.highlightOnNavigate !== false ? ' checked' : ''}> Highlight the heading after following a link</label>`)]
    ] },
    { id: 'pictures', name: 'Pictures', tabs: [['', sec('Pictures', `
        <label class="fld"><span>Pictures from the web</span><select data-k="remoteImages">
          ${[['always', 'Always load them'], ['ask', 'Ask for each note'], ['deny', 'Don’t load them']]
            .map(([v, t]) => `<option value="${v}"${s.remoteImages === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <div class="fld"><span>Answers kept</span><div class="site-data">
          <p id="pic-history"></p>
          <span class="sd-buttons"><button class="bt" id="forget-pictures">Clear…</button><button class="bt" id="manage-pictures">Manage…</button></span>
        </div></div>
        <p class="hint help" data-about="Pictures">Loading a picture from the web lets its website see that the note was opened. With “Ask”, a box where the picture would be asks once for each note and keeps your answer; pictures not loaded show as a placeholder you can click. Pictures from outside the vault are asked about the same way, because they break if those files move. Manage… shows the notes with an answer and removes them one by one; Clear… removes them all, so every note asks again.</p>`)]] },
    { id: 'notes', name: 'Notes', tabs: [['', sec('Notes', `
        <label class="fld"><span>Daily note template</span><span class="inline"><input data-k="dailyTemplate" class="grow" value="${esc(s.dailyTemplate)}" placeholder="(none)" spellcheck="false"><button class="bt" data-act="editDaily">Edit…</button></span></label>
        <p class="hint help" data-about="Daily notes">The calendar button on the toolbar opens today's note. The lines at the top of its template say where daily notes go, such as <code>folder: Journal/{{date:YYYY}}/{{date:MM}}</code> and <code>filename: {{date:YYYY-MM-DD}}</code>. Codes: YYYY year, MM month, DD day, dddd weekday, MMMM month name.</p>
        <div class="fld"><span>Templates</span><span class="inline"><button class="bt" data-act="templates">Templates…</button></span></div>
        <p class="hint help" data-about="Templates">Templates are kept in the vault's hidden <code>.template</code> folder: manage them in Settings › Templates…, or turn the current tab into one with File › Save as Template…. Fill-ins: <code>{{title}}</code> <code>{{date}}</code> <code>{{time}}</code> <code>{{date:dddd, MMMM D}}</code> <code>{{yesterday}}</code> <code>{{tomorrow}}</code>, and <code>{{cursor}}</code> for where the caret goes.</p>`)]] },
    { id: 'writing', name: 'Writing', tabs: [
      ['Spelling', sec('Spelling', `
        <label class="chk"><input type="checkbox" data-k="spell"${s.spell ? ' checked' : ''}> Spell check Markdown and plain text (code is skipped)</label>
        <label class="fld"><span>Spelling language</span><select data-k="spellLang">
          ${[['', 'System default'], ['en_CA', 'English (Canada)'], ['en_GB', 'English (UK)'], ['en_US', 'English (US)']]
            .map(([v, t]) => `<option value="${v}"${(s.spellLang || '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <p class="hint help">${P.isWindows
          ? 'Windows supplies the dictionaries: add the language under Settings › Time &amp; language › Language &amp; region. The spell checker uses the languages installed there.'
          : 'Uses Hunspell dictionaries. On Arch / CachyOS: <code>sudo pacman -S hunspell-en_ca hunspell-en_gb hunspell-en_us</code>, then restart ForgePad.'}</p>`)],
      ['Pasting', sec('Pasting', `
        <label class="chk"><input type="checkbox" data-k="pasteMarkdown"${s.pasteMarkdown !== false ? ' checked' : ''}> Paste web pages and documents as Markdown</label>
        <p class="hint help">Headings, links, lists and tables pasted from a web page, Word or Google Docs, and cells from a spreadsheet, become Markdown. Ctrl+Shift+V always pastes plain text.</p>
        ${P.isWindows ? `<label class="chk"><input type="checkbox" data-k="emojiMenu"${s.emojiMenu ? ' checked' : ''}> Show Emoji in the right-click menu</label>
        <p class="hint help">Windows' emoji picker. Win+. opens it either way.</p>` : ''}`)]
    ] },
    { id: 'vault', name: 'Vault', tabs: [
      ['Folder', sec('Vault', `
        <label class="fld"><span>Vault folder</span><span class="inline"><input id="vault-path" class="grow" value="${esc(s.vault)}" readonly><button class="bt" data-act="changeVault">Change…</button></span></label>`)],
      ['Version history', sec('Version history', `
        <label class="chk"><input type="checkbox" data-k="historyEnabled"${s.historyEnabled ? ' checked' : ''}> Keep a version history when saving</label>
        <label class="fld"><span>Keep last</span><span class="inline"><input type="number" min="1" max="500" data-k="historyKeep" value="${s.historyKeep}"> versions of each file</span></label>
        <p class="hint help" data-about="Version history">Versions are gzip files in <code>${esc(s.vault ? P.join(s.vault, '.versionhistory') : '.versionhistory')}</code>. Open them with File › Version history.</p>`)]
    ] },
    { id: 'sync', name: 'Remote Vault Sync', tabs: [['', sec('Remote Vault Sync', `
        <div class="fld"><span>Status</span><p class="hint">${s.backup?.enabled ? `Syncing the vault with <code>${esc(s.backup.user)}@${esc(s.backup.host)}</code> over SFTP.` : 'Off. Keep your vault in step with your own server over SSH (SFTP), for every computer you use.'}</p></div>
        <div class="fld"><span></span><span class="inline"><button class="bt" data-act="backupSettings">Sync…</button></span></div>`)]] },
    { id: 'updates', name: 'Updates', tabs: [['', sec('Updates', `
        <label class="chk"><input type="checkbox" data-k="checkUpdates"${s.checkUpdates ? ' checked' : ''}> Check for updates when ForgePad starts</label>
        <div class="fld"><span></span><span class="inline"><button class="bt" data-act="checkUpdates">Check now</button></span></div>`)]] }
  ];
  if (!PAGES.some((p) => p.id === page)) page = 'appearance';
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
          ${PAGES.map((p) => `<button class="pf-cat" role="tab" data-page="${p.id}">${icon(p.id)}<span>${p.name}</span></button>`).join('')}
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
    ${fontList}`);
  const $ = (q) => m.el.querySelector(q);
  const all = (q) => [...m.el.querySelectorAll(q)];
  $('.modal').classList.add('pf-modal');

  // ---- pages and tabs
  const tabOf = new Map(PAGES.map((p) => [p.id, 0]));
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
  const refreshWidth = () => {
    $('[data-k=rdWidth]').disabled = !!val('rdFill');
    $('#w-val').textContent = val('rdFill') ? 'window width' : val('rdWidth') + ' px';
  };
  all('[data-k]').forEach((inp) => {
    const k = inp.dataset.k;
    const ev = inp.type === 'range' || inp.type === 'text' || inp.tagName === 'INPUT' && inp.type !== 'checkbox' ? 'input' : 'change';
    inp.addEventListener(ev, () => {
      const v = inp.type === 'checkbox' ? inp.checked : inp.type === 'number' || inp.type === 'range' ? Number(inp.value) : inp.value;
      if (inp.type === 'number' && (!isFinite(v) || v <= 0)) return;
      pending.set(k, v);
      dirty();
      if (k === 'lineSpacing') $('#ls-val').textContent = v;
      if (k === 'sideSpacing') $('#ss-val').textContent = v + ' px';
      if (k === 'rdWidth' || k === 'rdFill') refreshWidth();
    });
  });
  $('#pref-apply').onclick = applyAll;
  $('#pref-done').onclick = () => { applyAll(); m.close(); };
  $('#pref-cancel').onclick = m.close;

  // ---- buttons that act straight away
  const forgetLabel = () => {
    const n = Object.keys(actions.pictureChoices()).length;
    $('#pic-history').textContent = n
      ? `Your answers about pictures are kept for ${n} note${n > 1 ? 's' : ''}.`
      : 'No note has an answer about pictures yet.';
    $('#forget-pictures').disabled = !n;
  };
  forgetLabel();
  $('#forget-pictures').onclick = async () => { await actions.forgetPictures(); forgetLabel(); };
  $('#manage-pictures').onclick = () => managePictures(actions, forgetLabel);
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
