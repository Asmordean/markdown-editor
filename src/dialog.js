// The frame every dialog shares: a title bar to drag it by, a close button, an optional
// row of buttons (.dlg-tools) above the content, and a help panel beside it.

import { isFloating } from './float.js';

let count = 0;

/**
 * Puts the frame around a .modal element's content. The first <h2> becomes the title and
 * .dlg-tools stays above the scrolling part. `onClose` runs for the X; without it there's no X.
 * A [data-help] button opens a panel beside the dialog with all its .help texts.
 */
export function frameDialog(modal, onClose) {
  const head = Object.assign(document.createElement('div'), { className: 'dlg-head' });
  const bar = Object.assign(document.createElement('div'), { className: 'dlg-bar' });
  const body = Object.assign(document.createElement('div'), { className: 'dlg-body' });
  const h2 = modal.querySelector('h2');
  const tools = modal.querySelector('.dlg-tools');
  h2.id ||= 'dlg-title-' + ++count;
  modal.setAttribute('aria-labelledby', h2.id);
  bar.append(h2);
  if (onClose) {
    const x = Object.assign(document.createElement('button'), { className: 'dlg-x', type: 'button', title: 'Close' });
    x.setAttribute('aria-label', 'Close');
    x.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    x.onclick = onClose;
    bar.append(x);
  }
  head.append(bar);
  if (tools) head.append(tools);
  body.append(...modal.childNodes);
  modal.replaceChildren(head, body);

  const moveTo = makeDraggable(modal, bar);
  const help = modal.querySelector('[data-help]');
  if (help) addHelp(modal, help, moveTo);
}

/**
 * Moves the .help texts into one panel. Each keeps its section's heading and the name of the
 * setting it followed (or its data-about), so it still makes sense away from that setting.
 */
function helpPanel(modal) {
  const panel = Object.assign(document.createElement('aside'), { className: 'dlg-help', tabIndex: 0 });
  panel.setAttribute('aria-label', 'Help');
  const about = (el) => {
    if (el.dataset.about != null) return el.dataset.about;
    const prev = el.previousElementSibling;
    const label = prev?.matches('.fld') ? prev.querySelector('span') : prev?.matches('.chk') ? prev : null;
    return label ? label.textContent.split(/[:(]/)[0].trim() : '';
  };
  const texts = [...modal.querySelectorAll('.help')].map((el) => ({ el, name: about(el), section: el.closest('section')?.querySelector('h3')?.textContent || '' }));
  let last = '';
  for (const { el, name, section } of texts) {
    if (section && section !== last) panel.append(Object.assign(document.createElement('h3'), { textContent: section }));
    last = section;
    if (name) panel.append(Object.assign(document.createElement('h4'), { textContent: name }));
    panel.append(el);
  }
  return panel;
}

const GAP = 10, HELP_WIDTH = 300; // .dlg-help's width in styles.css

function addHelp(modal, button, moveTo) {
  const panel = helpPanel(modal);
  const body = modal.querySelector('.dlg-body');
  // Right of the dialog, else left of it, else (small window) inside it above the content.
  const place = () => {
    if (!panel.isConnected || isFloating(modal)) return; // there, styles.css puts it on the right
    const r = modal.getBoundingClientRect(), w = HELP_WIDTH; // inside the dialog the panel is wider
    const right = r.right + GAP + w <= innerWidth - GAP, left = r.left - GAP - w >= GAP;
    const inside = !right && !left;
    if (inside !== panel.classList.contains('inside')) {
      panel.classList.toggle('inside', inside);
      if (inside) modal.insertBefore(panel, body); else modal.parentNode.append(panel);
    }
    if (inside) { panel.style.left = panel.style.top = ''; return; }
    panel.style.left = (right ? r.right + GAP : r.left - GAP - w) + 'px';
    panel.style.top = Math.max(GAP, Math.min(r.top, innerHeight - GAP - panel.offsetHeight)) + 'px';
  };
  const watch = new ResizeObserver(place);
  const onResize = () => { if (modal.isConnected) place(); else window.removeEventListener('resize', onResize); };
  button.setAttribute('aria-pressed', 'false');
  button.addEventListener('click', () => {
    const open = !panel.isConnected;
    button.setAttribute('aria-pressed', String(open));
    const { parentNode } = modal;
    if (open) { panel.classList.remove('inside'); parentNode.append(panel); }
    else { panel.remove(); watch.disconnect(); window.removeEventListener('resize', onResize); }
    if (isFloating(modal)) { parentNode.dispatchEvent(new CustomEvent('dlg-help', { bubbles: true, detail: open ? HELP_WIDTH : -HELP_WIDTH })); return; }
    if (!open) return;
    // Make room on the right when the window is wide enough for both.
    const r = modal.getBoundingClientRect(), both = r.width + HELP_WIDTH + 3 * GAP;
    if (r.left + both > innerWidth + GAP && both <= innerWidth) moveTo(innerWidth - both + GAP, r.top);
    place();
    watch.observe(modal);
    window.addEventListener('resize', onResize);
  });
  modal.addEventListener('dlg-move', place);
}

/** Lets `bar` drag the dialog. Returns moveTo(left, top). */
export function makeDraggable(modal, bar) {
  // Part of the title bar always stays inside the window, so it can be dragged back.
  const moveTo = (left, top) => {
    if (!modal.classList.contains('moved')) {
      modal.style.width = modal.getBoundingClientRect().width + 'px';
      modal.classList.add('moved');
      window.addEventListener('resize', onResize);
    }
    modal.style.left = Math.max(120 - modal.offsetWidth, Math.min(innerWidth - 120, left)) + 'px';
    modal.style.top = Math.max(0, Math.min(innerHeight - bar.offsetHeight, top)) + 'px';
    modal.dispatchEvent(new Event('dlg-move'));
  };
  const onResize = () => {
    if (!modal.isConnected) { window.removeEventListener('resize', onResize); return; }
    moveTo(parseFloat(modal.style.left), parseFloat(modal.style.top));
  };
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button') || isFloating(modal)) return;
    e.preventDefault();
    const r = modal.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    moveTo(r.left, r.top);
    bar.setPointerCapture(e.pointerId);
    const move = (ev) => moveTo(ev.clientX - dx, ev.clientY - dy);
    const up = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      bar.removeEventListener('pointercancel', up);
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
  });
  return moveTo;
}
