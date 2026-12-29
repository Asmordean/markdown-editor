// The toolbar: the buttons people chose (settings.toolbar) and the window to choose them in.
import { icon, hasIcon } from './icons.js';
import { modal } from './prefs.js';

const SEP = '|', GAP = '<>'; // a line between groups; a space that pushes what follows to the right

export const DEFAULT_TOOLBAR = [
  'file.new', 'note.today', 'file.open', 'file.save', 'file.print', 'file.exportPdf', 'file.close', SEP,
  'edit.cut', 'edit.copy', 'edit.paste', SEP, 'edit.undo', 'edit.redo', SEP,
  'search.find', 'search.replace', 'view.zoomIn', 'view.zoomOut', 'view.wrap', 'edit.blockMode', 'view.whitespace', SEP,
  'fmt.bold', 'fmt.italic', 'fmt.heading', 'fmt.link', 'fmt.code', 'fmt.list', GAP, 'view.minimap', 'view.theme'
];
const layout = (saved) => (Array.isArray(saved) ? saved.filter((x) => typeof x === 'string') : DEFAULT_TOOLBAR);
const plain = (label) => label.replace(/…$/, '');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Draws the buttons. `commands`: id -> { label, keys }; one that isn't there (from a newer version, say) is left out. */
export function drawToolbar(el, saved, commands) {
  el.innerHTML = layout(saved).map((id) => {
    if (id === SEP) return '<span class="sep"></span>';
    if (id === GAP) return '<div class="flex1"></div>';
    const c = commands.get(id);
    if (!c || !hasIcon(id)) return '';
    const name = esc(plain(c.label)), keys = c.keys ? ` (${esc(c.keys)})` : '';
    return `<button class="ib" data-cmd="${id}" title="${name}${keys}" aria-label="${name}">${icon(id)}</button>`;
  }).join('');
}

/** Hides the Markdown buttons for other files, and the lines left with nothing between them. */
export function showToolbarFor(el, markdown) {
  let line = null, any = false; // `any`: there's a button since the last line or space
  for (const b of el.children) {
    if (b.matches('.sep')) {
      b.hidden = !any;
      if (any) line = b;
      any = false;
    } else if (b.matches('.flex1')) {
      if (!any && line) line.hidden = true;
      line = null; any = false;
    } else {
      b.hidden = !markdown && /^(fmt|table)\./.test(b.dataset.cmd);
      if (!b.hidden) { any = true; line = null; }
    }
  }
  if (line) line.hidden = true;
}

/** Settings › Configure Toolbar: what there is on the left, the toolbar on the right. `save(list)` gets null for the usual one. */
export function configureToolbar(saved, commands, save) {
  let list = [...layout(saved)], pick = 0, found = 0;
  const m = modal(`
    <h2>Configure Toolbar</h2>
    <div class="tbc">
      <div class="tbc-col"><label for="tbc-q">Available</label>
        <input type="search" id="tbc-q" placeholder="Search…" spellcheck="false">
        <div class="tbc-list" id="tbc-all" role="listbox" tabindex="0" aria-label="Available buttons"></div></div>
      <div class="tbc-mid">
        <button class="bt" id="tbc-add">Add</button><button class="bt" id="tbc-remove">Remove</button>
        <button class="bt" id="tbc-up">Move up</button><button class="bt" id="tbc-down">Move down</button></div>
      <div class="tbc-col"><label id="tbc-name">On the toolbar</label>
        <div class="tbc-list" id="tbc-mine" role="listbox" tabindex="0" aria-labelledby="tbc-name"></div></div>
    </div>
    <p class="hint">Drag a button to where you want it, or use the buttons in the middle. Double-click adds or removes one.</p>
    <p class="hint help" data-about="Line and space">A line separates groups of buttons. A space pushes everything after it to the right end of the toolbar.</p>
    <p class="hint help" data-about="Markdown buttons">Formatting and table buttons show only while a Markdown file is open.</p>
    <div class="modal-actions"><button class="bt" id="tbc-reset">Reset</button><button class="bt" data-help>Help</button><span class="pm-gap"></span>
      <button class="bt" id="tbc-cancel">Cancel</button><button class="bt primary" id="tbc-ok">OK</button></div>`);
  const $ = (q) => m.el.querySelector(q), all = $('#tbc-all'), mine = $('#tbc-mine');
  $('.modal').classList.add('tbc-modal');
  const EXTRA = { [SEP]: 'Line', [GAP]: 'Space' };
  const nameOf = (id) => EXTRA[id] || (commands.has(id) ? plain(commands.get(id).label) : id);
  const row = (id, i, on) => `<div class="tbc-row${on ? ' on' : ''}${EXTRA[id] ? ' extra' : ''}" role="option" aria-selected="${on}" data-i="${i}">${icon(id) || '<svg viewBox="0 0 24 24"></svg>'}<span>${esc(nameOf(id))}</span>${commands.get(id)?.group ? `<span class="k">${esc(commands.get(id).group)}</span>` : ''}</div>`;
  let offered = [];
  const draw = () => {
    const q = $('#tbc-q').value.trim().toLowerCase(), used = new Set(list);
    offered = [SEP, GAP, ...[...commands.keys()].filter((id) => hasIcon(id) && !used.has(id))]
      .filter((id) => !q || (nameOf(id) + ' ' + (commands.get(id)?.group || '')).toLowerCase().includes(q));
    found = Math.max(0, Math.min(found, offered.length - 1));
    pick = Math.max(0, Math.min(pick, list.length - 1));
    const tops = [all.scrollTop, mine.scrollTop];
    all.innerHTML = offered.map((id, i) => row(id, i, i === found)).join('') || '<p class="pm-empty">Nothing matches.</p>';
    mine.innerHTML = list.map((id, i) => row(id, i, i === pick)).join('') || '<p class="pm-empty">The toolbar is empty.</p>';
    [all.scrollTop, mine.scrollTop] = tops;
    for (const box of [all, mine]) box.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
    $('#tbc-add').disabled = !offered.length;
    $('#tbc-remove').disabled = !list.length;
    $('#tbc-up').disabled = pick <= 0;
    $('#tbc-down').disabled = pick >= list.length - 1;
  };
  const add = (id, at = list.length ? pick + 1 : 0) => { if (!id) return; list.splice(at, 0, id); pick = at; draw(); };
  const remove = (i = pick) => { list.splice(i, 1); if (i < pick) pick--; draw(); };
  const move = (from, to) => { const [id] = list.splice(from, 1); list.splice(to, 0, id); pick = to; draw(); };

  $('#tbc-q').addEventListener('input', () => { found = 0; draw(); });
  $('#tbc-add').onclick = () => add(offered[found]);
  $('#tbc-remove').onclick = () => remove();
  $('#tbc-up').onclick = () => move(pick, pick - 1);
  $('#tbc-down').onclick = () => move(pick, pick + 1);
  $('#tbc-reset').onclick = () => { list = [...DEFAULT_TOOLBAR]; pick = 0; draw(); };
  $('#tbc-cancel').onclick = m.close;
  $('#tbc-ok').onclick = () => { m.close(); save(JSON.stringify(list) === JSON.stringify(DEFAULT_TOOLBAR) ? null : list); };
  all.addEventListener('dblclick', (e) => { if (e.target.closest('.tbc-row')) add(offered[found]); });
  mine.addEventListener('dblclick', (e) => { if (e.target.closest('.tbc-row')) remove(); });
  all.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); found += step; draw(); }
    if (e.key === 'Enter') { e.preventDefault(); add(offered[found]); }
  });
  mine.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], to = pick + step;
    if (step) { e.preventDefault(); if (!e.altKey) { pick = to; draw(); } else if (to >= 0 && to < list.length) move(pick, to); }
    if (e.key === 'Delete' && list.length) { e.preventDefault(); remove(); }
  });

  // Dragging, with pointer events: on Windows the page gets no drag and drop events (see the tabs in main.js).
  m.el.querySelector('.tbc').addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.tbc-row');
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const box = el.parentNode, i = +el.dataset.i, id = box === mine ? list[i] : offered[i];
    box.focus();
    if (box === mine) pick = i; else found = i;
    // Marked without drawing the rows again: a double-click needs the same row under both clicks.
    for (const r of box.children) r.classList.toggle('on', r === el);
    $('#tbc-up').disabled = pick <= 0;
    $('#tbc-down').disabled = pick >= list.length - 1;
    let ghost = null, at = -1;
    const page = box.ownerDocument, win = page.defaultView; // the dialog can be in a window of its own
    const line = Object.assign(document.createElement('div'), { className: 'tbc-line' });
    const go = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
        ghost = Object.assign(document.createElement('div'), { className: 'drag-ghost', textContent: nameOf(id) });
        page.body.append(ghost);
      }
      ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 10}px)`;
      const r = mine.getBoundingClientRect();
      at = -1;
      line.remove();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top - 20 || ev.clientY > r.bottom + 20) return;
      if (ev.clientY < r.top + 14) mine.scrollTop -= 10;
      if (ev.clientY > r.bottom - 14) mine.scrollTop += 10;
      const rows = [...mine.querySelectorAll('.tbc-row')];
      at = rows.findIndex((x) => { const b = x.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
      if (at < 0) at = rows.length;
      line.style.top = (rows[at]?.offsetTop ?? (rows.at(-1) ? rows.at(-1).offsetTop + rows.at(-1).offsetHeight : 0)) + 'px';
      mine.append(line);
    };
    const done = (ev) => {
      win.removeEventListener('pointermove', go);
      win.removeEventListener('pointerup', done);
      win.removeEventListener('pointercancel', done);
      ghost?.remove();
      line.remove();
      if (!ghost || ev.type === 'pointercancel') return;
      if (box === all) { if (at >= 0) add(id, at); }
      else if (at < 0) remove(i);
      else move(i, at > i ? at - 1 : at);
    };
    win.addEventListener('pointermove', go);
    win.addEventListener('pointerup', done);
    win.addEventListener('pointercancel', done);
  });
  draw();
  return m;
}
