// Command palette (Ctrl+Shift+P): fuzzy search over every menu action, open
// tabs and recent files.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Score `q` against `text` as a subsequence; null if it doesn't match. Returns { score, marks }. */
export function fuzzy(q, text) {
  if (!q) return { score: 0, marks: [] };
  const t = text.toLowerCase(), s = q.toLowerCase();
  let ti = 0, score = 0, prev = -2;
  const marks = [];
  for (const ch of s) {
    if (ch === ' ') continue;
    const i = t.indexOf(ch, ti);
    if (i < 0) return null;
    score += i === prev + 1 ? 6 : 1;                       // consecutive letters
    if (i === 0 || /[\s:›/\\._-]/.test(t[i - 1])) score += 8; // word starts
    score -= Math.min(3, (i - ti) * 0.05);
    marks.push(i);
    prev = i;
    ti = i + 1;
  }
  return { score: score - text.length * 0.01, marks };
}

function highlight(text, marks) {
  let out = '', set = new Set(marks);
  for (let i = 0; i < text.length; i++) out += set.has(i) ? `<b>${esc(text[i])}</b>` : esc(text[i]);
  return out;
}

/** items: [{ label, keys, run }] */
export function openPalette(items, { placeholder = 'Type a command, a tab or a recent file…', onClose = null, create = null } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'palette-wrap';
  wrap.innerHTML = `<div class="palette" role="dialog" aria-label="Command palette">
    <input class="palette-in" placeholder="${esc(placeholder)}" spellcheck="false" aria-label="Search commands">
    <div class="palette-list" role="listbox"></div></div>`;
  document.body.appendChild(wrap);
  const input = wrap.querySelector('input');
  const list = wrap.querySelector('.palette-list');
  let shown = [], sel = 0;
  const close = () => { if (!wrap.isConnected) return; wrap.remove(); onClose?.(); };
  const draw = () => {
    const q = input.value.trim();
    shown = items.map((it) => ({ it, m: fuzzy(q, it.label) })).filter((x) => x.m)
      .sort((a, b) => b.m.score - a.m.score).slice(0, 60);
    // Quick switcher: offer to create what was typed when no entry has that exact name.
    if (create && q && !items.some((it) => it.label.toLowerCase() === q.toLowerCase())) {
      const c = create(q);
      shown.push({ it: c, m: { score: -1e9, marks: [] } });
    }
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.innerHTML = shown.map((x, i) => `<div class="pi${i === sel ? ' on' : ''}" role="option" data-i="${i}"><span>${highlight(x.it.label, x.m.marks)}</span><span class="k">${esc(x.it.keys || '')}</span></div>`).join('')
      || '<div class="pi empty">No matches</div>';
    list.querySelector('.pi.on')?.scrollIntoView({ block: 'nearest' });
  };
  const go = (i) => { const x = shown[i]; if (!x) return; wrap.remove(); x.it.run(); };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, shown.length - 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); go(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  list.addEventListener('mousedown', (e) => { const p = e.target.closest('.pi[data-i]'); if (p) { e.preventDefault(); go(+p.dataset.i); } });
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
  draw();
  input.focus();
}
