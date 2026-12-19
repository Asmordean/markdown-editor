// Notepad++-style macros: record what you type and the editing keys you press,
// then play it back once, many times, or to the end of the file. Saved macros
// live in settings.json.
import { runScopeHandlers, EditorView } from '@codemirror/view';

let recording = null; // steps while recording
let last = null;      // the last recorded macro
let ctx;              // { view(), isGlobalShortcut(e), onChange(), flash(msg) }

const keyName = (e) => (e.ctrlKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '') + (e.shiftKey && e.key.length > 1 ? 'Shift+' : '') + e.key;

function onKey(e) {
  if (!recording) return;
  const v = ctx.view();
  if (!v || !v.dom.contains(e.target) || e.isComposing) return;
  if (['Control', 'Shift', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
  if (ctx.isGlobalShortcut(e)) return; // Save, Open... aren't part of a macro
  if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const lastStep = recording[recording.length - 1];
    if (lastStep?.typed) lastStep.text += e.key; else recording.push({ text: e.key, typed: true });
    return;
  }
  if ((e.ctrlKey || e.metaKey) && /^[vV]$/.test(e.key)) return; // recorded by the paste event
  recording.push({ key: e.key, code: e.code, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey });
}
function onPaste(e) {
  if (!recording) return;
  const v = ctx.view();
  if (!v || !v.dom.contains(e.target)) return;
  const text = e.clipboardData?.getData('text/plain');
  if (text) recording.push({ text });
}

export function initMacros(c) {
  ctx = c;
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('paste', onPaste, true);
}

export const isRecording = () => !!recording;
export const lastMacro = () => last;

export function startRecording() {
  recording = [];
  ctx.onChange();
  ctx.flash('Recording a macro: type and edit, then Macro › Stop recording (Ctrl+Shift+R)');
}
export function stopRecording() {
  if (!recording) return null;
  last = recording.length ? recording : last;
  const n = recording.length;
  recording = null;
  ctx.onChange();
  ctx.flash(n ? 'Macro recorded. Play it with Ctrl+Shift+Space.' : 'Nothing was recorded.');
  return last;
}
export const toggleRecording = () => (recording ? stopRecording() : startRecording());

/** Plays the steps once in the active editor. */
function playOnce(view, steps) {
  for (const s of steps) {
    if (s.typed) {
      // Typed characters go through the same input handlers as the keyboard
      // (so auto-closed brackets and quotes come out the same).
      for (const ch of s.text) {
        const r = view.state.selection.main;
        const handled = view.state.facet(EditorView.inputHandler).some((h) => h(view, r.from, r.to, ch, () => view.state.update(view.state.replaceSelection(ch), { userEvent: 'input.type' })));
        if (!handled) view.dispatch(view.state.replaceSelection(ch), { userEvent: 'input.type', scrollIntoView: true });
      }
    } else if (s.text != null) {
      view.dispatch(view.state.replaceSelection(s.text), { userEvent: 'input.paste', scrollIntoView: true });
    } else {
      const ev = new KeyboardEvent('keydown', { key: s.key, code: s.code, ctrlKey: s.ctrl, altKey: s.alt, shiftKey: s.shift, bubbles: true, cancelable: true });
      if (!runScopeHandlers(view, ev, 'editor')) {
        // A key with no editor command (say Tab in plain text): type it.
        if (s.key === 'Tab' && !s.ctrl && !s.alt) view.dispatch(view.state.replaceSelection('\t'));
      }
    }
  }
}

/**
 * Plays `steps` `times` times, or (times = 'end') until the caret reaches the end of
 * the file or stops moving. One undo step undoes the lot.
 */
export function play(steps = last, times = 1) {
  const view = ctx.view();
  if (!view || !steps?.length) { ctx.flash('No macro recorded yet: Macro › Start recording (Ctrl+Shift+R)'); return 0; }
  if (recording) stopRecording();
  let n = 0;
  const max = times === 'end' ? 100000 : Math.max(1, Math.min(100000, times | 0));
  const t0 = Date.now();
  while (n < max) {
    const before = view.state.selection.main.head, len = view.state.doc.length;
    playOnce(view, steps);
    n++;
    if (times === 'end') {
      const head = view.state.selection.main.head;
      if (head >= view.state.doc.length || (head === before && view.state.doc.length === len)) break;
    }
    if (Date.now() - t0 > 20000) { ctx.flash('Stopped after 20 seconds'); break; }
  }
  view.focus();
  return n;
}

/** A short description of a macro, for menus. */
export function describe(steps) {
  const parts = steps.slice(0, 6).map((s) => (s.text != null ? '“' + (s.text.length > 12 ? s.text.slice(0, 12) + '…' : s.text) + '”' : keyName({ ...s, ctrlKey: s.ctrl, altKey: s.alt, shiftKey: s.shift })));
  return parts.join(' ') + (steps.length > 6 ? ' …' : '');
}
