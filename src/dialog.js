// The frame every dialog shares: a title bar to drag it by, a close button, an optional
// row of buttons (.dlg-tools) above the content, and help text shown by a Help button.

let count = 0;

/**
 * Puts the frame around a .modal element's content. The first <h2> becomes the title and
 * .dlg-tools stays above the scrolling part. `onClose` runs for the X; without it there's no X.
 * A [data-help] button shows or hides the dialog's .help texts.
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

  const help = modal.querySelector('[data-help]');
  if (help) {
    help.setAttribute('aria-pressed', 'false');
    help.addEventListener('click', () => help.setAttribute('aria-pressed', String(modal.classList.toggle('show-help'))));
  }
  makeDraggable(modal, bar);
}

function makeDraggable(modal, bar) {
  // Part of the title bar always stays inside the window, so it can be dragged back.
  const moveTo = (left, top) => {
    modal.style.left = Math.max(120 - modal.offsetWidth, Math.min(innerWidth - 120, left)) + 'px';
    modal.style.top = Math.max(0, Math.min(innerHeight - bar.offsetHeight, top)) + 'px';
  };
  const onResize = () => {
    if (!modal.isConnected) { window.removeEventListener('resize', onResize); return; }
    moveTo(parseFloat(modal.style.left), parseFloat(modal.style.top));
  };
  bar.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    e.preventDefault();
    const r = modal.getBoundingClientRect();
    const dx = e.clientX - r.left, dy = e.clientY - r.top;
    if (!modal.classList.contains('moved')) {
      modal.style.width = r.width + 'px';
      modal.classList.add('moved');
      window.addEventListener('resize', onResize);
    }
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
}
