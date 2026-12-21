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

/**
 * Preferences. `s` is the live settings object; `apply(key, value)` applies and
 * saves one change. `actions` holds the theme / style / vault callbacks.
 */
export function openPreferences(s, themes, apply, actions) {
  const fontList = `<datalist id="font-list">${FONT_SUGGESTIONS.map((f) => `<option value="${esc(f)}">`).join('')}</datalist>`;
  const m = modal(`
    <h2>Preferences</h2>
    <div class="dlg-tools"><button class="bt" data-help>Help</button></div>
    <div class="prefs">
      <section>
        <h3>Appearance</h3>
        <label class="fld"><span>Theme</span><span class="inline"><input readonly value="${esc(themes[s.theme]?.name || s.theme)}"><button class="bt" data-act="themeWindow">Theme…</button></span></label>
        <p class="hint help">Preview, apply, import, export and edit themes, and the Markdown appearance.</p>
        <label class="fld"><span>Interface font</span><input data-k="uiFont" list="font-list" placeholder="Default (Inter / Segoe UI)" value="${esc(s.uiFont)}"></label>
        <label class="fld"><span>Code and Source mode font</span><input data-k="editorFont" list="font-list" placeholder="Default (JetBrains Mono / Cascadia Code)" value="${esc(s.editorFont)}"></label>
        <p class="hint help" data-about="Fonts">Any font installed on your system works. Type its exact name.</p>
      </section>
      <section>
        <h3>Spacing</h3>
        <label class="fld"><span>Text line spacing: <b id="ls-val">${s.lineSpacing}</b></span>
          <input type="range" min="1" max="2.4" step="0.05" data-k="lineSpacing" value="${s.lineSpacing}"></label>
        <p class="hint help">Rendered Markdown uses a little more (this value + 0.1).</p>
        <label class="fld"><span>Outline and Vault list spacing: <b id="ss-val">${s.sideSpacing} px</b></span>
          <input type="range" min="0" max="8" step="1" data-k="sideSpacing" value="${s.sideSpacing}"></label>
      </section>
      <section>
        <h3>Rendered Markdown</h3>
        <label class="fld"><span>Text font</span><input data-k="proseFont" list="font-list" placeholder="Default (Inter / Segoe UI)" value="${esc(s.proseFont)}"></label>
        <label class="fld"><span>Text size (px)</span><input type="number" min="10" max="40" step="0.5" data-k="rdSize" value="${s.rdSize}"></label>
        <label class="fld"><span>Maximum line width: <b id="w-val">${s.rdFill ? 'window width' : s.rdWidth + ' px'}</b></span>
          <input type="range" min="480" max="2400" step="20" data-k="rdWidth" value="${s.rdWidth}"${s.rdFill ? ' disabled' : ''}></label>
        <label class="chk"><input type="checkbox" data-k="rdFill"${s.rdFill ? ' checked' : ''}> Use the full window width</label>
        <label class="fld"><span>New Markdown tabs open in</span><select data-k="defaultMode">
          <option value="source"${s.defaultMode === 'source' ? ' selected' : ''}>Source mode</option>
          <option value="rendered"${s.defaultMode === 'rendered' ? ' selected' : ''}>Rendered mode</option></select></label>
        <label class="chk"><input type="checkbox" data-k="highlightOnNavigate"${s.highlightOnNavigate !== false ? ' checked' : ''}> Highlight the heading after following a link</label>
        <label class="chk"><input type="checkbox" data-k="stayRendered"${s.stayRendered !== false ? ' checked' : ''}> Stay rendered while editing</label>
        <p class="hint help">Markdown symbols show only around the caret, tables are edited cell by cell, and selected text gets a formatting toolbar. When off, the whole line you’re on shows its symbols, and clicking a table shows its Markdown.</p>
      </section>
      <section>
        <h3>Pictures</h3>
        <label class="fld"><span>Pictures from the web</span><select data-k="remoteImages">
          ${[['always', 'Always load them'], ['ask', 'Ask for each note'], ['deny', 'Don’t load them']]
            .map(([v, t]) => `<option value="${v}"${s.remoteImages === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <div class="site-data">
          <p id="pic-history"></p>
          <span class="sd-buttons"><button class="bt" id="forget-pictures">Clear…</button><button class="bt" id="manage-pictures">Manage…</button></span>
        </div>
        <p class="hint help" data-about="Pictures">Loading a picture from the web lets its website see that the note was opened. With “Ask”, a box where the picture would be asks once for each note and keeps your answer; pictures not loaded show as a placeholder you can click. Pictures from outside the vault are asked about the same way, because they break if those files move. Manage… shows the notes with an answer and removes them one by one; Clear… removes them all, so every note asks again.</p>
      </section>
      <section>
        <h3>Notes</h3>
        <p class="hint help" data-about="Templates">Templates are kept in the vault's hidden <code>.template</code> folder: manage them in Settings › Templates…, or turn the current tab into one with File › Save as Template…. Fill-ins: <code>{{title}}</code> <code>{{date}}</code> <code>{{time}}</code> <code>{{date:dddd, MMMM D}}</code> <code>{{yesterday}}</code> <code>{{tomorrow}}</code>, and <code>{{cursor}}</code> for where the caret goes.</p>
        <label class="fld"><span>Daily note template</span><span class="inline"><input data-k="dailyTemplate" class="grow" value="${esc(s.dailyTemplate)}" placeholder="(none)" spellcheck="false"><button class="bt" data-act="editDaily">Edit…</button></span></label>
        <p class="hint help" data-about="Daily notes">The calendar button on the toolbar opens today's note. The lines at the top of its template say where daily notes go, such as <code>folder: Journal/{{date:YYYY}}/{{date:MM}}</code> and <code>filename: {{date:YYYY-MM-DD}}</code>. Codes: YYYY year, MM month, DD day, dddd weekday, MMMM month name.</p>
      </section>
      <section>
        <h3>Writing</h3>
        <label class="chk"><input type="checkbox" data-k="spell"${s.spell ? ' checked' : ''}> Spell check Markdown and plain text (code is skipped)</label>
        <label class="fld"><span>Spelling</span><select data-k="spellLang">
          ${[['', 'System default'], ['en_CA', 'English (Canada)'], ['en_GB', 'English (UK)'], ['en_US', 'English (US)']]
            .map(([v, t]) => `<option value="${v}"${(s.spellLang || '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
        <p class="hint help">${P.isWindows
          ? 'Windows supplies the dictionaries: add the language under Settings › Time &amp; language › Language &amp; region. The spell checker uses the languages installed there.'
          : 'Uses Hunspell dictionaries. On Arch / CachyOS: <code>sudo pacman -S hunspell-en_ca hunspell-en_gb hunspell-en_us</code>, then restart ForgePad.'}</p>
        <label class="chk"><input type="checkbox" data-k="pasteMarkdown"${s.pasteMarkdown !== false ? ' checked' : ''}> Paste web pages and documents as Markdown</label>
        <p class="hint help">Headings, links, lists and tables pasted from a web page, Word or Google Docs, and cells from a spreadsheet, become Markdown. Ctrl+Shift+V always pastes plain text.</p>
        ${P.isWindows ? `<label class="chk"><input type="checkbox" data-k="emojiMenu"${s.emojiMenu ? ' checked' : ''}> Show Emoji in the right-click menu</label>
        <p class="hint help">Windows' emoji picker. Win+. opens it either way.</p>` : ''}
      </section>
      <section>
        <h3>Updates</h3>
        <label class="chk"><input type="checkbox" data-k="checkUpdates"${s.checkUpdates ? ' checked' : ''}> Check for updates when ForgePad starts</label>
        <div class="row"><button class="bt" data-act="checkUpdates">Check now</button></div>
      </section>
      <section>
        <h3>Remote Vault Sync</h3>
        <p class="hint">${s.backup?.enabled ? `Syncing the vault with <code>${esc(s.backup.user)}@${esc(s.backup.host)}</code> over SFTP.` : 'Keep your vault in step with your own server over SSH (SFTP), for every computer you use.'}</p>
        <div class="row"><button class="bt" data-act="backupSettings">Sync…</button></div>
      </section>
      <section>
        <h3>Vault</h3>
        <label class="fld"><span>Vault folder</span><input id="vault-path" value="${esc(s.vault)}" readonly></label>
        <div class="row"><button class="bt" data-act="changeVault">Change…</button></div>
        <label class="chk"><input type="checkbox" data-k="historyEnabled"${s.historyEnabled ? ' checked' : ''}> Keep a version history when saving</label>
        <label class="fld"><span>Keep last</span><span class="inline"><input type="number" min="1" max="500" data-k="historyKeep" value="${s.historyKeep}"> versions of each file</span></label>
        <p class="hint help" data-about="Version history">Versions are gzip files in <code>${esc(s.vault ? P.join(s.vault, '.versionhistory') : '.versionhistory')}</code>. Open them with File › Version history.</p>
      </section>
    </div>
    ${fontList}
    <div class="modal-actions"><button class="bt primary" id="pref-done">Done</button></div>`);

  m.el.querySelector('#pref-done').onclick = m.close;
  const forgetLabel = () => {
    const n = Object.keys(actions.pictureChoices()).length;
    m.el.querySelector('#pic-history').textContent = n
      ? `Your answers about pictures are kept for ${n} note${n > 1 ? 's' : ''}.`
      : 'No note has an answer about pictures yet.';
    m.el.querySelector('#forget-pictures').disabled = !n;
  };
  forgetLabel();
  m.el.querySelector('#forget-pictures').onclick = async () => { await actions.forgetPictures(); forgetLabel(); };
  m.el.querySelector('#manage-pictures').onclick = () => managePictures(actions, forgetLabel);
  m.el.querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = async () => {
      const r = await actions[b.dataset.act]();
      if (b.dataset.act === 'changeVault' && r) m.el.querySelector('#vault-path').value = r;
      if (b.dataset.act !== 'changeVault' && b.dataset.act !== 'checkUpdates' && r !== false) m.close();
    };
  });
  m.el.querySelectorAll('[data-k]').forEach((inp) => {
    const k = inp.dataset.k;
    const ev = inp.type === 'range' || inp.type === 'text' || inp.tagName === 'INPUT' && inp.type !== 'checkbox' ? 'input' : 'change';
    inp.addEventListener(ev, () => {
      let v = inp.type === 'checkbox' ? inp.checked : inp.type === 'number' || inp.type === 'range' ? Number(inp.value) : inp.value;
      if (inp.type === 'number' && (!isFinite(v) || v <= 0)) return;
      apply(k, v);
      if (k === 'lineSpacing') m.el.querySelector('#ls-val').textContent = v;
      if (k === 'sideSpacing') m.el.querySelector('#ss-val').textContent = v + ' px';
      if (k === 'rdWidth' || k === 'rdFill') {
        const range = m.el.querySelector('[data-k=rdWidth]');
        range.disabled = s.rdFill;
        m.el.querySelector('#w-val').textContent = s.rdFill ? 'window width' : s.rdWidth + ' px';
      }
    });
  });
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
