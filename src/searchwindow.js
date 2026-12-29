// The search window, with the tabs Find, Replace and Filter, as in Notepad++. There is one, and it works
// on the file being used: followSearch() is called when that changes. What to look for is search.js, and the
// filter's rules and how the editor shows them are filter.js.
import { closeSearchPanel, findNext, findPrevious, getSearchQuery, openSearchPanel, replaceAll, replaceNext, searchPanelOpen, SearchQuery, selectMatches, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { makeDraggable } from './dialog.js';
import { isFloating, keepOff, showDialog } from './float.js';
import { icon } from './icons.js';
import * as P from './platform.js';
import { EXTENDED_HELP, extendedOn, initSearchHooks, searchText, searchTyped, setExtended } from './search.js';
import { applyFilter, clearFilter, deleteOthers, evaluate, filterOf, initFilter, isHidden, keptText } from './filter.js';

let app; // see initSearchWindow in main.js
let win = null, shown = null, moveTo, open = false, tab = 'find';
const what = { find: '', replace: '', caseSensitive: false, wholeWord: false, regexp: false, extended: false };
/** Three at the start, to show that there can be several. */
const startRules = (...first) => [...first, newRule(), newRule(), newRule()].slice(0, Math.max(3, first.length));
let rules = [], all = false, hide = false, naming = false;

const OPTIONS = [
  ['caseSensitive', 'case', 'Aa', 'Match case'], ['wholeWord', 'word', 'word', 'Whole word: “cat” isn’t found in “category”'],
  ['regexp', 're', 'RegEx', 'Regular expression'], ['extended', 'extended', '\\n', EXTENDED_HELP]
];
const newRule = (kind = '') => ({ kind, find: '', caseSensitive: false, wholeWord: false, regexp: false, extended: false });

function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k in e && typeof v !== 'string') e[k] = v; else e.setAttribute(k, v);
  e.append(...children);
  return e;
}
const row = (...children) => el('div', { class: 'sw-row' }, ...children);
const field = (name, label, value, oninput) => el('input', { class: 'sw-field', name, placeholder: label, 'aria-label': label, spellcheck: 'false', autocomplete: 'off', value: String(value), oninput });
const button = (name, label, onclick, title = '', cls = '') => el('button', { class: 'bt sm ' + cls, type: 'button', name, ...(title && { title }), onclick }, label);

/** The four buttons for how text is looked for. `on` is what they change: `what`, or a rule. */
function options(on, changed) {
  const buttons = OPTIONS.map(([key, name, label, title]) => {
    const b = el('button', { class: 'ff-opt', type: 'button', name, title, 'aria-label': title, 'aria-pressed': String(on[key]) }, label);
    b.onclick = () => {
      on[key] = !on[key];
      // One or the other: a regular expression has its own \n and \t.
      if (on[key] && key === 'regexp') on.extended = false;
      if (on[key] && key === 'extended') on.regexp = false;
      OPTIONS.forEach(([k], i) => buttons[i].setAttribute('aria-pressed', String(on[k])));
      changed(key);
    };
    return b;
  });
  return buttons;
}

// ---------------------------------------------------------------- find and replace

/** Gives an editor what's typed as its search. Returns why it can't be done, or ''. */
function setQuery(view) {
  const t = searchText(what);
  // An empty search does nothing, which is what a problem should do.
  const query = new SearchQuery({ search: t.problem ? '' : t.find, replace: t.replace, literal: true, regexp: what.regexp, caseSensitive: what.caseSensitive, wholeWord: what.wholeWord, test: onScreen });
  if (!query.eq(getSearchQuery(view.state))) view.dispatch({ effects: setSearchQuery.of(query) });
  return t.problem || (what.regexp && what.find && !query.valid ? 'This regular expression doesn’t work' : '');
}
// Lines the filter hides aren't found, so they aren't replaced either.
const onScreen = (_, state, from, to) => !isHidden(state, from, to);

const MOST = 5000; // matches counted
let countTimer = 0;
function count() {
  clearTimeout(countTimer);
  const note = win?.querySelector('[data-count]');
  if (!open || !note) return;
  const problem = setQuery(app.view());
  if (problem || !what.find || note.classList.contains('bad')) note.textContent = problem;
  note.classList.toggle('bad', !!problem);
  if (problem || !what.find) return;
  countTimer = setTimeout(() => {
    const { state } = app.view(), query = getSearchQuery(state);
    if (!query.valid) return;
    const { from, to } = state.selection.main, end = Date.now() + 100;
    let n = 0, at = 0;
    const it = query.getCursor(state);
    for (let m = it.next(); !m.done; m = it.next()) {
      n++;
      if (m.value.from === from && m.value.to === to) at = n;
      if (n >= MOST || Date.now() > end) { note.textContent = `Over ${n - 1} matches`; return; }
    }
    note.textContent = !n ? 'No matches' : at ? `${at} of ${n}` : `${n} match${n === 1 ? '' : 'es'}`;
  }, 80);
}

/** Runs one of CodeMirror's search commands with what's typed. */
function command(run) {
  const { noSearch } = app.file(), view = app.view();
  if (noSearch) { app.flash(noSearch); return; }
  if (setQuery(view)) { count(); return; }
  if (!what.find) return;
  run(view);
  uncover(view);
  count();
}

/** Moves the window off the match that was just found. */
function uncover(view) {
  if (!open) return;
  const { head } = view.state.selection.main;
  view.requestMeasure({
    read: () => ({ at: view.coordsAtPos(head), box: win.getBoundingClientRect() }), // from another window, the box means nothing here
    write: ({ at, box }) => {
      if (at && isFloating(win)) { keepOff(win, at); return; }
      if (!at || at.bottom < box.top || at.top > box.bottom || at.right < box.left || at.left > box.right) return;
      const below = at.bottom + 24;
      moveTo(box.left, below + box.height <= innerHeight ? below : Math.max(0, at.top - 24 - box.height));
    }
  });
}

function drawFind() {
  const changed = (key) => { if (key === 'extended' || key === 'regexp') setExtended(what.extended); setQuery(app.view()); count(); };
  const find = field('search', 'Find', what.find, () => { what.find = find.value; changed(); });
  const note = el('span', { class: 'sw-note', role: 'status', 'data-count': '' });
  const fixed = app.view().state.readOnly, parts = [row(find, ...options(what, changed))];
  if (tab === 'replace') {
    const replace = field('replace', 'Replace with', what.replace, () => { what.replace = replace.value; changed(); });
    parts.push(row(replace));
  }
  const buttons = [button('next', 'Next', () => command(findNext), 'Enter', 'primary'), button('prev', 'Previous', () => command(findPrevious), 'Shift+Enter')];
  if (tab === 'replace') buttons.push(Object.assign(button('replaceOne', 'Replace', () => command(replaceNext)), { disabled: fixed }), Object.assign(button('replaceAll', 'Replace all', () => command(replaceAll)), { disabled: fixed }));
  else buttons.push(button('select', 'Select all', () => { command(selectMatches); }, 'Select every match, to edit them together'), button('toFilter', 'Filter lines', () => { rules = startRules({ ...newRule('keep'), ...what, replace: undefined }); all = false; show('filter'); }, 'Show only the lines with this'));
  parts.push(row(...buttons, note));
  return parts;
}

// ---------------------------------------------------------------- filter

const saved = () => (Array.isArray(app.settings.filters) ? app.settings.filters.filter((f) => f && typeof f.name === 'string' && Array.isArray(f.rules)) : []);
const typed = (list) => list.filter((r) => r.find);
const same = (f) => JSON.stringify([typed(f.rules), !!f.all]) === JSON.stringify([typed(rules), all]);

let filterTimer = 0, took = 0;
/** Shows the rules in the text and counts the lines, a moment later if that takes long. */
function refilter(wait = false) {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(filterNow, wait || took > 30 ? Math.max(wait ? 250 : 0, Math.min(1000, took * 2)) : 0);
}
function filterNow(edited = false) {
  clearTimeout(filterTimer);
  if (!open || tab !== 'filter' || !win.querySelector('.sw-rules')) return;
  const view = app.view(), { noFilter, noSearch } = app.file(), start = performance.now();
  const r = evaluate(view.state.doc, rules, all);
  if (noFilter || noSearch || !r.live) clearFilter(view);
  else if (!edited) applyFilter(view, { rules, all, hide });
  took = performance.now() - start;
  const $ = (s) => win.querySelector(s), others = r.total - r.kept;
  win.querySelectorAll('.sw-rule').forEach((line, i) => {
    line.querySelector('.sw-hits').textContent = rules[i].find && !r.problems[i] ? r.counts[i] : '';
    const problem = line.nextElementSibling;
    problem.textContent = r.problems[i];
    problem.hidden = !r.problems[i];
  });
  $('[data-sum]').textContent = r.live ? `Keeps ${r.kept} of ${r.total} line${r.total === 1 ? '' : 's'}` : typed(rules).length ? 'Click + or − in front of a filter' : 'Type what to look for in a filter';
  $('[name=reset]').disabled = !hide && !all && JSON.stringify(rules) === JSON.stringify(startRules());
  if ($('[name=saveRules]')) $('[name=saveRules]').disabled = !typed(rules).length;
  $('[name=toTab]').disabled = !r.live;
  $('[name=apply]').disabled = !r.live || !others || view.state.readOnly;
  $('[name=fade]').setAttribute('aria-pressed', String(!hide));
  $('[name=hide]').setAttribute('aria-pressed', String(hide));
  $('.sw-mode').hidden = !noFilter;
  $('.sw-mode span').textContent = noFilter;
  $('.sw-mode button').hidden = !/Source/.test(noFilter);
  const list = $('[name=filters]');
  if (list) list.value = String(saved().findIndex(same));
  const forget = $('[name=forget]');
  if (forget) forget.hidden = list.value === '-1';
}

function drawRule(rule, i) {
  const kinds = [['keep', '+', 'Keep the lines with this'], ['remove', '−', 'Remove the lines with this']].map(([kind, sign, label]) => {
    const b = el('button', { class: 'sw-kind ' + kind, type: 'button', name: kind, title: label, 'aria-label': label, 'aria-pressed': String(rule.kind === kind) }, sign);
    // Clicked again, it lets go: the filter does nothing until one is chosen.
    b.onclick = () => { rule.kind = rule.kind === kind ? '' : kind; for (const k of kinds) k.setAttribute('aria-pressed', String(k.name === rule.kind)); showAny(); refilter(); };
    return b;
  });
  const text = field('rule', 'Text in the line', rule.find, () => { rule.find = text.value; refilter(); });
  const x = el('button', { class: 'dlg-x', type: 'button', name: 'removeRule', title: 'Delete this filter', 'aria-label': 'Delete this filter', onclick: () => { rules.splice(i, 1); if (!rules.length) rules.push(newRule()); draw(); win.querySelectorAll('[name=rule]')[Math.min(i, rules.length - 1)]?.focus(); } });
  x.innerHTML = icon('line.deleteLine');
  const line = el('div', { class: 'sw-row sw-rule' }, ...kinds, text, ...options(rule, () => refilter()), el('span', { class: 'sw-hits', title: 'Lines that have this' }), x);
  return [line, el('div', { class: 'sw-problem', role: 'status', hidden: true })];
}

/** Deletes the other lines, once that's confirmed. */
async function applyNow() {
  const view = app.view(), { doc } = view.state, { tab: file } = app.file(), { kept, total } = evaluate(doc, rules, all), n = total - kept;
  const lines = (k) => `${k} line${k === 1 ? '' : 's'}`;
  if (!(await P.confirm(`Apply the filters to “${file.name}”?\n\nThis deletes ${lines(n)} and keeps ${lines(kept)}. Undo (Ctrl+Z) brings the lines back.`, 'Apply'))) return;
  // The question was about this text.
  if (app.view() !== view || app.file().tab !== file || !view.state.doc.eq(doc)) { app.flash('The file changed meanwhile, so the filters weren’t applied'); return; }
  if (!deleteOthers(view, rules, all)) return;
  hide = false;
  filterNow();
  app.flash(`Deleted ${lines(n)}. Undo (Ctrl+Z) brings them back`);
}

/** Clears the filters, once that's confirmed. */
async function reset() {
  if (!(await P.confirm('Clear all the filters?\n\nEvery line shows again. Your file and your saved filters don’t change.', 'Reset'))) return;
  rules = [];
  all = hide = false;
  if (!open || tab !== 'filter') return;
  draw();
  focusField();
}

/** "any" or "all" only means something with two filters that keep lines. */
function showAny() { win.querySelector('.sw-any').hidden = rules.filter((r) => r.kind === 'keep').length < 2; }

function drawFilter() {
  if (!rules.length) rules = startRules();
  const add = () => { rules.push(newRule()); draw(); [...win.querySelectorAll('[name=rule]')].at(-1).focus(); };
  const parts = [], sets = saved();

  if (naming) {
    const name = el('input', { class: 'sw-field', name: 'filterName', maxLength: 60, placeholder: 'Name for these filters', 'aria-label': 'Name for these filters', value: sets.find(same)?.name || '' });
    const done = () => { naming = false; draw(); win.querySelector('[name=saveRules]').focus(); };
    const save = () => {
      const n = name.value.trim();
      if (!n) { name.focus(); return; }
      app.setSetting('filters', [...sets.filter((f) => f.name !== n), { name: n, rules: structuredClone(typed(rules)), all }]);
      done();
    };
    name.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); save(); } else if (e.key === 'Escape') { e.stopPropagation(); done(); } };
    parts.push(row(name, button('saveName', 'Save', save, '', 'primary'), button('cancelName', 'Cancel', done)));
  } else {
    const list = el('select', { name: 'filters', 'aria-label': 'Saved filters' }, el('option', { value: '-1' }, 'Saved filters…'), ...sets.map((f, i) => el('option', { value: String(i) }, f.name)));
    list.onchange = () => { const f = sets[list.value]; if (f) { rules = startRules(...f.rules.map((r) => ({ ...newRule('keep'), ...r }))); all = !!f.all; draw(); } };
    const save = button('saveRules', 'Save filters…', () => { naming = true; draw(); win.querySelector('[name=filterName]').select(); }, 'Keep these filters under a name, to use them again');
    parts.push(row(...(sets.length ? [list] : []), save, ...(sets.length ? [button('forget', 'Forget', () => { app.setSetting('filters', sets.filter((_, i) => i !== +list.value)); draw(); }, 'Take these filters out of the list')] : [])));
  }

  const any = el('select', { name: 'all', 'aria-label': 'How many of the keep rules' }, el('option', { value: '' }, 'any'), el('option', { value: 'all' }, 'all'));
  any.value = all ? 'all' : '';
  any.onchange = () => { all = !!any.value; refilter(); };
  parts.push(
    el('div', { class: 'sw-rules' }, ...rules.flatMap(drawRule)),
    row(button('addFilter', 'Add filter', add), el('label', { class: 'sw-any' }, 'Keep lines with ', any, ' of the + filters')),
    el('div', { class: 'sw-row sw-mode', hidden: true }, el('span'), button('toSource', 'Source mode', app.toSource)),
    el('div', { class: 'sw-row sw-end' }, el('span', { class: 'sw-note', role: 'status', 'data-sum': '' }), el('span', { class: 'sw-label' }, 'Other lines:'),
      button('fade', 'Fade', () => { hide = false; filterNow(); }), button('hide', 'Hide', () => { hide = true; filterNow(); }, 'Show only the lines that stay. The file doesn’t change')),
    row(button('toTab', 'Copy to new tab', () => app.openKept(keptText(app.view().state.doc, rules, all)), 'Copy the lines that stay to a new tab', 'primary'),
      button('apply', 'Apply Filters', applyNow, 'Delete the other lines from this file'),
      button('reset', 'Reset', reset, 'Clear all the filters', 'sw-reset'))
  );
  return parts;
}

// ---------------------------------------------------------------- the window

function draw() {
  if (tab !== 'filter') naming = false;
  for (const b of win.querySelectorAll('[role=tab]')) { b.setAttribute('aria-selected', String(b.dataset.tab === tab)); b.tabIndex = b.dataset.tab === tab ? 0 : -1; }
  const body = win.querySelector('.sw-body');
  body.replaceChildren(...(tab === 'filter' ? drawFilter() : drawFind()));
  if (tab === 'filter') { showAny(); filterNow(); } else count();
}

function build() {
  const bar = el('div', { class: 'sw-bar' }, el('div', { class: 'sw-tabs', role: 'tablist', 'aria-label': 'Search' },
    ...[['find', 'Find'], ['replace', 'Replace'], ['filter', 'Filter']].map(([id, label]) => el('button', { type: 'button', role: 'tab', 'data-tab': id, onclick: () => show(id) }, label))));
  const x = el('button', { class: 'dlg-x', type: 'button', name: 'close', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => close() });
  x.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  bar.append(x);
  win = el('section', { class: 'sw', role: 'dialog', 'aria-label': 'Find, replace and filter' }, bar, el('div', { class: 'sw-body' }));
  moveTo = makeDraggable(win, bar);
  bar.addEventListener('pointerup', () => { if (win.classList.contains('moved')) app.setSetting('searchPlace', [parseFloat(win.style.left), parseFloat(win.style.top)]); });
  win.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (ctrl && !e.shiftKey && !e.altKey && key === 'f') { e.preventDefault(); show('find'); }
    else if (e.key === 'F3') { e.preventDefault(); if (tab !== 'filter') command(e.shiftKey ? findPrevious : findNext); }
    else if (e.key === 'Enter' && e.target.matches('[name=search], [name=replace]')) { e.preventDefault(); command(e.target.name === 'replace' ? replaceNext : e.shiftKey ? findPrevious : findNext); }
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target.matches('[role=tab]')) {
      const tabs = [...win.querySelectorAll('[role=tab]')], next = tabs[(tabs.indexOf(e.target) + (e.key === 'ArrowRight' ? 1 : 2)) % 3];
      show(next.dataset.tab, false);
      next.focus();
    }
  });
  // See-through while the text is used, so that it can be read.
  document.addEventListener('focusin', (e) => { if (open && !isFloating(win)) win.classList.toggle('away', !!e.target.closest?.('.cm-editor')); });
}

function focusField() {
  const f = win.querySelector(tab === 'filter' ? '[name=rule]' : '[name=search]');
  shown?.focus();
  f?.focus();
  f?.select();
}

/** Goes to one of the tabs, in the file being used. */
function show(id, focus = true) {
  tab = id;
  sync(true);
  draw();
  if (focus) focusField();
}

/** Opens the window at a tab ('find', 'replace' or 'filter'), looking for the selected text if there is any. */
export function openSearch(id) {
  const { noSearch } = app.file(), { state } = app.view();
  if (noSearch) { app.flash(noSearch); return; }
  if (!win) build();
  const sel = state.selection.main, text = sel.empty || sel.to > sel.from + 100 ? '' : state.sliceDoc(sel.from, sel.to);
  if (id !== 'filter') {
    if (!what.regexp) what.extended = extendedOn();
    if (text) {
      // Several lines only fit in the box as \n.
      what.extended = !what.regexp && (what.extended || text.includes('\n'));
      what.find = what.regexp ? text.replace(/\n/g, '\\n') : searchTyped(text, what.extended);
    }
  }
  if (!open) {
    open = true;
    win.classList.remove('away');
    shown = showDialog(win, { onClose: close, modeless: true, beside: true, key: 'search', title: 'Find, Replace and Filter' });
    const place = app.settings.searchPlace;
    if (!isFloating(win) && Array.isArray(place) && place.every(Number.isFinite)) moveTo(...place);
  }
  show(id);
  if (id === 'replace' && what.find) { const r = win.querySelector('[name=replace]'); r.focus(); r.select(); }
}

function close() {
  if (!open) return false;
  open = false;
  shown.close();
  for (const v of app.views()) rest(v);
  app.view().focus();
  return true;
}

/** Takes the filter off an editor, and closes its window, for View › Hide Comments and Empty Lines. */
export function leaveFilter(view) {
  if (open && tab === 'filter') close();
  clearFilter(view);
}

/** Takes the matches and faded lines off an editor. Hidden lines stay hidden, with the bar over the text. */
function rest(view) {
  if (searchPanelOpen(view.state)) closeSearchPanel(view);
  if (filterOf(view.state)?.hide === false) clearFilter(view);
}

let last = {};
function sync(force = false) {
  const { tab: file, side, noSearch, noFilter } = app.file(), target = app.view();
  for (const v of app.views()) {
    if (v !== target || !open) rest(v);
    // Where lines can't be left out (Rendered mode, a comparison), they come back.
    if (v === target && (noFilter || noSearch)) clearFilter(v);
  }
  if (!open || !file) { last = {}; return; }
  if (tab === 'filter') { if (searchPanelOpen(target.state)) closeSearchPanel(target); }
  else {
    if (filterOf(target.state)?.hide === false) clearFilter(target);
    if (!searchPanelOpen(target.state)) openSearchPanel(target);
    setQuery(target);
  }
  const now = { file, side, noFilter, fixed: target.state.readOnly }, other = now.file !== last.file || now.side !== last.side;
  const changed = other || now.noFilter !== last.noFilter || now.fixed !== last.fixed;
  last = now;
  if (other) {
    // A file with hidden lines brings its own rules. In any other, nothing is hidden before it's asked for.
    const f = filterOf(target.state);
    hide = !!f?.hide;
    if (f?.hide) { rules = structuredClone(f.rules); all = f.all; }
  }
  if (changed && !force) draw();
}

let followTimer = 0;
/** Called when another file, pane or mode is shown. */
export function followSearch() { clearTimeout(followTimer); followTimer = setTimeout(sync, 0); }

export function initSearchWindow(deps) {
  app = deps;
  initSearchHooks({
    open: openSearch,
    step(view, by) {
      if (!what.find) { openSearch('find'); return true; }
      command(by > 0 ? findNext : findPrevious);
      return true;
    },
    // Esc in the text closes CodeMirror's side of the search.
    closed: (view) => { if (open && tab !== 'filter' && view === app.view()) close(); },
    escape: close,
    changed: (view, edited) => {
      if (!open || view !== app.view()) return;
      if (tab !== 'filter') count();
      else if (edited) { clearTimeout(filterTimer); filterTimer = setTimeout(() => filterNow(true), Math.max(300, took * 2)); }
    }
  });
  initFilter({
    blocked: () => app.flash('That would change hidden lines. Click Show all first'),
    edit(view) { app.usePaneOf(view); const f = filterOf(view.state); if (f) { rules = structuredClone(f.rules); all = f.all; hide = f.hide; last = { ...app.file(), file: app.file().tab }; } openSearch('filter'); },
    shown(view) { if (open && view === app.view()) { hide = false; if (tab === 'filter') filterNow(); } }
  });
}
