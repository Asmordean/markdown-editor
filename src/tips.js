// Draws the hover text of `title` attributes. WebKitGTK's own tooltips often don't appear
// until the pointer moves again, so here one timer starts when the pointer enters.
const DELAY = 450;

/** For the elements of a page: this one's, or a floating window's (float.js). */
export function initTips(doc = document) {
  const win = doc.defaultView, tip = Object.assign(document.createElement('div'), { className: 'ftip title-tip', hidden: true });
  doc.body.appendChild(tip);
  let cur = null, text = '', timer = 0, x = 0, y = 0;

  // While the pointer is on an element its title is held here, so the browser doesn't show it too.
  const take = () => {
    text = cur.getAttribute('title');
    cur.removeAttribute('title');
  };
  const watch = new MutationObserver(() => {
    if (!cur || !cur.hasAttribute('title')) return;
    take();
    if (!tip.hidden) show();
  });

  function hide() { clearTimeout(timer); tip.hidden = true; }
  function release() {
    hide();
    if (!cur) return;
    watch.disconnect();
    if (!cur.hasAttribute('title')) cur.setAttribute('title', text);
    cur = null;
  }
  function show() {
    if (!cur || !cur.isConnected || !text) { hide(); return; }
    tip.textContent = text;
    tip.style.left = tip.style.top = '0';
    tip.hidden = false;
    let r = cur.getBoundingClientRect();
    if (r.height > 60) r = { left: x, top: y, bottom: y + 16 }; // large element: next to the pointer
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(win.innerWidth - w - 4, r.left)) + 'px';
    tip.style.top = (r.bottom + h + 6 > win.innerHeight ? Math.max(4, r.top - h - 4) : r.bottom + 4) + 'px';
  }

  doc.addEventListener('pointermove', (e) => { x = e.clientX; y = e.clientY; }, { capture: true, passive: true });
  doc.addEventListener('pointerover', (e) => {
    const t = e.target;
    if (!t.closest) return; // the page itself
    const el = t.closest('[title]');
    if (cur && cur.contains(t) && (!el || el.contains(cur))) return; // still on the same element
    release();
    // Changing attributes inside the editor's text would make CodeMirror redraw it.
    if (!el || e.buttons || el.closest('.cm-content')) return;
    cur = el;
    x = e.clientX; y = e.clientY;
    take();
    watch.observe(cur, { attributes: true, attributeFilter: ['title'] });
    timer = setTimeout(show, DELAY);
  }, true);
  doc.addEventListener('pointerout', (e) => { if (!e.relatedTarget) release(); }, true);
  for (const type of ['pointerdown', 'keydown', 'wheel', 'dragstart']) {
    doc.addEventListener(type, hide, { capture: true, passive: true });
  }
  win.addEventListener('blur', release);
}
