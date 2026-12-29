// The window of Tools › Sort, like the one of spreadsheets: levels, of which each has a column, what to sort on
// and the order. For JSON it first asks what to sort: a list in the file, or the names in its objects.
import { modal } from './prefs.js';
import { areNumbers, orderOf } from './sortrows.js';

const ON = [['value', 'Values'], ['text', 'Text'], ['number', 'Numbers'], ['length', 'Length']];
const ORDERS = { text: ['A to Z', 'Z to A'], number: ['Smallest first', 'Largest first'], length: ['Shortest first', 'Longest first'] };
const short = (s) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 40 ? t.slice(0, 39) + '…' : t; };

function choice(label, options, value, change) {
  const s = document.createElement('select');
  s.setAttribute('aria-label', label);
  options.forEach(([v, text]) => s.add(new Option(text, v, false, String(v) === String(value))));
  s.onchange = () => change(s.value);
  return s;
}

/**
 * `targets`: what can be sorted. Either rows, { label, rows (cells; the first are the names), col (to start with),
 * header (true: always has names; false: people choose) }, or { label, keys: true }. `sort(target, how)` runs for
 * Sort, with { order (indexes of the rows after the names), header } or { descending, all }.
 */
export function openSortWindow(title, targets, first, sort) {
  const m = modal(`
    <h2></h2>
    <label class="fld" id="so-what"><span>Sort</span></label>
    <div id="so-rows">
      <div class="row so-tools" role="toolbar" aria-label="Levels">
        <button class="bt sm" id="so-new" title="Sort rows that are the same so far by another column">New</button>
        <button class="bt sm" id="so-copy">Copy</button>
        <button class="bt sm" id="so-up" title="Move up" aria-label="Move up">↑</button>
        <button class="bt sm" id="so-down" title="Move down" aria-label="Move down">↓</button>
        <span class="so-gap"></span>
        <button class="bt sm" id="so-delete">Delete</button>
      </div>
      <div class="so-list">
        <div class="so-level so-head"><span></span><span>Column</span><span>Sort on</span><span>Order</span></div>
        <div id="so-levels"></div>
      </div>
      <label class="chk" id="so-header"><input type="checkbox" checked> First row has the column names</label>
    </div>
    <div class="so-keys" id="so-keys"></div>
    <p class="hint help" data-about="Levels">The first level decides. Each one after it is for the rows that are still the same.</p>
    <p class="hint help" data-about="Sort on">Values is by size for a column of numbers or prices, and alphabetical for any other. Numbers puts cells that aren’t one after the rest. Empty cells always go last.</p>
    <div class="modal-actions"><button class="bt" data-help>Help</button><span class="pm-gap"></span>
      <button class="bt" id="so-cancel">Cancel</button><button class="bt primary" id="so-ok">Sort</button></div>`, { key: 'sort' });
  const $ = (id) => m.el.querySelector('#so-' + id);
  m.el.querySelector('h2').textContent = title;
  m.el.querySelector('.modal').classList.add('so-modal');

  let target, header, levels, on, keys = { descending: false, all: true };
  const names = () => {
    const n = target.rows.reduce((most, r) => Math.max(most, r.length), 0), [top] = target.rows;
    return Array.from({ length: n }, (_, c) => {
      const text = short(top[c] ?? '');
      return [c, header ? text || `Column ${c + 1}` : `Column ${c + 1}${text ? ` (${text})` : ''}`];
    });
  };
  const cells = (col) => target.rows.slice(header ? 1 : 0).map((r) => r[col] ?? '');
  const kindOf = (l) => (l.on === 'value' ? (l.numeric ??= areNumbers(cells(l.col))) ? 'number' : 'text' : l.on);

  function pick(k) {
    target = targets[k];
    header = true;
    on = 0;
    levels = target.keys ? [] : [{ col: target.col, on: 'value', descending: false }];
    $('rows').hidden = !!target.keys;
    $('keys').hidden = !target.keys;
    $('header').hidden = target.header !== false;
    $('header').firstChild.checked = true;
    draw();
  }

  function draw(focus) {
    if (target.keys) {
      const field = (label, options, value, change) => {
        const f = Object.assign(document.createElement('label'), { className: 'fld' });
        f.append(Object.assign(document.createElement('span'), { textContent: label }), choice(label, options, value, change));
        return f;
      };
      $('keys').replaceChildren(field('In', [['all', 'Every object'], ['top', 'The outermost object only']], keys.all ? 'all' : 'top', (v) => { keys.all = v === 'all'; }),
        field('Order', ORDERS.text.map((t, i) => [i, t]), +keys.descending, (v) => { keys.descending = v === '1'; }));
      return;
    }
    const cols = names();
    $('levels').replaceChildren(...levels.map((l, i) => {
      const row = Object.assign(document.createElement('div'), { className: 'so-level' + (i === on ? ' on' : '') });
      const choose = () => { if (on !== i) { on = i; mark(); } };
      row.addEventListener('pointerdown', choose);
      row.addEventListener('focusin', choose);
      row.append(Object.assign(document.createElement('span'), { textContent: i ? 'Then by' : 'Sort by' }),
        choice('Column', cols, l.col, (v) => { l.col = +v; l.numeric = undefined; draw(0); }),
        choice('Sort on', ON, l.on, (v) => { l.on = v; draw(1); }),
        choice('Order', ORDERS[kindOf(l)].map((t, d) => [d, t]), +l.descending, (v) => { l.descending = v === '1'; }));
      return row;
    }));
    mark();
    if (focus !== undefined) $('levels').children[on].querySelectorAll('select')[focus].focus();
  }
  function mark() {
    [...$('levels').children].forEach((r, i) => r.classList.toggle('on', i === on));
    $('up').disabled = on === 0;
    $('down').disabled = on === levels.length - 1;
    $('delete').disabled = levels.length < 2;
  }
  const add = (level) => { levels.splice(++on, 0, level); draw(0); $('levels').children[on].scrollIntoView({ block: 'nearest' }); };
  const move = (by) => { const [l] = levels.splice(on, 1); levels.splice(on += by, 0, l); draw(); };

  $('new').onclick = () => {
    const used = new Set(levels.map((l) => l.col)), free = names().find(([c]) => !used.has(c));
    on = levels.length - 1;
    add({ col: free ? free[0] : 0, on: 'value', descending: false });
  };
  $('copy').onclick = () => add({ ...levels[on] });
  $('up').onclick = () => move(-1);
  $('down').onclick = () => move(1);
  $('delete').onclick = () => { levels.splice(on, 1); on = Math.min(on, levels.length - 1); draw(); };
  $('header').firstChild.onchange = (e) => { header = e.target.checked; levels.forEach((l) => { l.numeric = undefined; }); draw(); };
  $('cancel').onclick = m.close;
  const ok = () => {
    m.close();
    if (target.keys) { sort(target, keys); return; }
    sort(target, { header, order: orderOf(target.rows.length - (header ? 1 : 0), levels.map((l) => ({ ...l, cells: cells(l.col) }))) });
  };
  $('ok').onclick = ok;
  m.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.target.matches('button, select')) { e.preventDefault(); ok(); } });

  $('what').hidden = targets.length < 2;
  $('what').append(choice('Sort', targets.map((t, i) => [i, t.label]), first, (v) => pick(+v)));
  pick(first);
  setTimeout(() => (targets.length > 1 ? $('what') : $(target.keys ? 'keys' : 'levels')).querySelector('select')?.focus(), 0);
  return m;
}
