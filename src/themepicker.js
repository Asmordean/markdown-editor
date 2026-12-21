// Settings › Theme…: one window for everything about themes (#10). Clicking a
// theme previews it; Apply keeps it, Cancel (or Esc) puts the old one back.
import * as P from './platform.js';
import * as T from './themes.js';
import { modal } from './prefs.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SWATCHES = ['background', 'panel', 'text', 'accent', 'heading', 'keyword', 'string', 'number'];

/** The theme buttons, for a dialog's tool row or a Preferences page. */
export const THEME_TOOLS = `
      <button class="bt" data-t="new" title="Copy the selected theme to a new file and open it">New</button>
      <button class="bt" data-t="edit" title="Open the selected theme's JSON in a tab; saving it applies the changes">Edit</button>
      <button class="bt" data-t="import" title="Add a theme .json file">Import</button>
      <button class="bt" data-t="export" title="Save a copy of the selected theme">Export</button>
      <button class="bt" data-t="folder" title="Open the themes folder">Folder</button>
      <button class="bt" data-t="md" title="Fonts, sizes and colours of headings, quotes, code and more in Rendered mode">Markdown</button>`;
export const THEME_HELP = `
      <p>Click a theme to try it. <b>Apply</b> keeps it; <b>Cancel</b> goes back to the one you had.</p>
      <p><b>New</b> copies the selected theme to a new file. <b>Edit</b> opens the selected theme as JSON; saving it applies the changes. <b>Markdown</b> opens the file that sets how headings, quotes, code and more look in Rendered mode.</p>`;

/**
 * ctx: { current() → theme id, apply(id) (saves the setting), configDir,
 *        openPaths(paths), editMdStyle() }
 */
export function openThemeWindow(ctx) {
  const m = modal(`
    <h2>Theme</h2>
    <div class="dlg-tools th-tools">${THEME_TOOLS}
      <button class="bt" data-help>Help</button>
    </div>
    <div class="help hint">${THEME_HELP}</div>
    <div class="th-list" role="listbox" tabindex="0"></div>
    <div class="modal-actions">
      <button class="bt" id="th-cancel">Cancel</button>
      <button class="bt primary" id="th-apply">Apply</button>
    </div>`, { onDismiss: () => finish(false) }); // the X, Esc and a click outside count as Cancel
  m.el.querySelector('.modal').classList.add('th-modal');
  let done = false;
  const finish = (apply) => {
    if (done) return;
    done = true;
    m.close();
    if (apply) ctx.apply(themes.picked());
    else T.applyTheme(themes.original);
  };
  const themes = wireThemes(m.el, ctx, { commit: () => finish(true) });
  m.el.querySelector('#th-apply').onclick = () => finish(true);
  m.el.querySelector('#th-cancel').onclick = () => finish(false);
  setTimeout(() => m.el.querySelector('.th-list').focus(), 0);
}

/**
 * The theme list and its buttons inside `root` (the Theme window or Preferences › Theme).
 * Clicking a theme previews it and calls onPick(id); `commit()` keeps the picked theme and
 * closes what holds the list (before a button opens a file in a tab).
 */
export function wireThemes(root, ctx, { commit, onPick = () => {} }) {
  const original = ctx.current();
  let picked = original;
  const list = root.querySelector('.th-list');

  const preview = (id) => { picked = id; T.applyTheme(id); draw(); list.focus(); onPick(id); };
  const draw = () => {
    list.innerHTML = Object.entries(T.themes)
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([id, t]) => `<button class="th-item${id === picked ? ' sel' : ''}" role="option" aria-selected="${id === picked}" data-id="${esc(id)}">
        <span class="th-check">${id === picked ? '✓' : ''}</span>
        <span class="th-name">${esc(t.name)}${id === original ? ' <span class="th-cur">(current)</span>' : ''}</span>
        <span class="th-kind">${t.dark ? 'Dark' : 'Light'}</span>
        <span class="th-sw">${SWATCHES.map((k) => `<i style="background:${esc(t.colors[k])}" title="${k}"></i>`).join('')}</span>
      </button>`).join('');
    list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  };
  draw();

  list.addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (b) preview(b.dataset.id); });
  list.addEventListener('dblclick', (e) => { if (e.target.closest('[data-id]')) commit(); });
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const ids = [...list.querySelectorAll('[data-id]')].map((b) => b.dataset.id);
    const i = ids.indexOf(picked) + (e.key === 'ArrowDown' ? 1 : -1);
    if (ids[i]) preview(ids[i]);
  });

  const reload = async (select) => {
    T.themeErrors.length = 0;
    await T.loadThemes(ctx.configDir);
    if (T.themeErrors.length) P.showError('There is a problem in a theme file:\n\n' + T.themeErrors.join('\n'));
    preview(T.themes[select] ? select : T.themes[picked] ? picked : Object.keys(T.themes)[0]);
  };

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-t]');
    if (!b || !b.closest('.th-tools')) return;
    if (!b) return;
    const t = T.themes[picked];
    switch (b.dataset.t) {
      case 'new': {
        const path = await P.pickSavePath(P.join(T.themesDir, 'my-theme.json'), [{ name: 'Theme (JSON)', extensions: ['json'] }]);
        if (!path) return;
        const id = P.baseName(path).replace(/\.json$/i, '');
        await P.writeText(path, JSON.stringify({ name: id.replace(/[-_]/g, ' '), dark: t.dark, colors: t.colors }, null, 2) + '\n');
        await reload(id);
        commit();
        await ctx.openPaths([path]);
        return;
      }
      case 'edit':
        commit();
        await ctx.openPaths([T.themePath(picked)]);
        return;
      case 'import': {
        const files = await P.pickFiles([{ name: 'Theme (JSON)', extensions: ['json'] }]);
        let last = null;
        for (const f of files) {
          let data;
          try { data = JSON.parse(await P.readText(f)); if (!data || typeof data.colors !== 'object') throw new Error('it has no "colors" section'); }
          catch (err) { P.showError(`${P.baseName(f)} isn’t a ForgePad theme: ${err.message}`); continue; }
          let id = P.baseName(f).replace(/\.json$/i, '').replace(/[^\w .-]+/g, '-') || 'theme';
          for (let n = 2; T.themes[id] || await P.exists(T.themePath(id)); n++) id = id.replace(/-\d+$/, '') + '-' + n;
          await P.writeText(T.themePath(id), JSON.stringify(data, null, 2) + '\n');
          last = id;
        }
        if (last) await reload(last);
        return;
      }
      case 'export': {
        const path = await P.pickSavePath(picked + '.json', [{ name: 'Theme (JSON)', extensions: ['json'] }]);
        if (!path) return;
        try { await P.writeText(path, await P.readText(T.themePath(picked))); }
        catch (err) { P.showError('Could not export the theme.\n\n' + err); }
        return;
      }
      case 'folder':
        P.revealPath(T.themePath(picked)).catch((err) => P.showError(String(err)));
        return;
      case 'md':
        commit();
        await ctx.editMdStyle();
    }
  });
  return { original, picked: () => picked };
}
