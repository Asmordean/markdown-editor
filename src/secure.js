// Secure folders: unlock / set-up prompts and the passphrase in the keychain.
// The encryption itself is in Rust (src-tauri/src/secure.rs): files in a secure
// folder are written encrypted and read back decrypted while unlocked.
import * as P from './platform.js';
import { modal } from './prefs.js';

export const LOCK_ICON = '<svg class="lock-i" viewBox="0 0 24 24" aria-label="Encrypted"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';

let vault = '';
let state = { configured: false, unlocked: false };
let onChange = () => {};
const store = () => (P.isWindows ? 'Windows Credential Manager' : 'the system keyring');

export const isUnlocked = () => state.unlocked;
export const isConfigured = () => state.configured;
const isLocked = (e) => String(e).includes('SECURE_LOCKED');

/** At startup (and after changing vault): unlock with a saved passphrase if there is one. */
export async function initSecure(v, changed) {
  vault = v;
  onChange = changed || onChange;
  await refresh();
  if (state.configured && !state.unlocked) {
    try { if (await P.secureUnlockSaved(vault)) await refresh(); } catch (e) { console.warn('secure unlock', e); }
  }
}

/** Asks again whether secure folders are unlocked: another window may have changed it. */
export async function refresh() {
  try { state = await P.secureStatus(vault); } catch { state = { configured: false, unlocked: false }; }
  onChange(state);
}

/** Makes sure secure folders are unlocked, asking for the passphrase (or setting one up). */
export async function ensureUnlocked(why = '') {
  if (state.unlocked) return true;
  await refresh();
  if (state.unlocked) return true;
  const ok = state.configured ? await askUnlock(why) : await askSetup();
  await refresh();
  return ok && state.unlocked;
}

/** Runs fn; if it hits a locked secure file, asks to unlock and tries once more. */
export async function withUnlock(fn, why) {
  try { return await fn(); } catch (e) {
    if (!isLocked(e)) throw e;
    if (!(await ensureUnlocked(why))) throw new Error('Secure folders are locked.');
    return fn();
  }
}

export async function lock() {
  await P.secureLock();
  await refresh();
}

function askSetup() {
  return new Promise((resolve) => {
    const m = modal(`
      <h2>Set up secure folders</h2>
      <p>Files in a secure folder are encrypted on this computer and on your backup server.
      They open in ForgePad after you unlock with a passphrase.</p>
      <label class="fld"><span>Passphrase</span><input type="password" id="sp1" autocomplete="new-password"></label>
      <label class="fld"><span>Type it again</span><input type="password" id="sp2" autocomplete="new-password"></label>
      <label class="chk"><input type="checkbox" id="sp-rem"> <span>Remember it in ${store()}, so secure folders unlock when ForgePad starts</span></label>
      <p class="hint">At least 12 characters. A few unrelated words (like “copper kettle river lamp”) are strong and easy to type. The locked key is also copied to your sync server, so a short passphrase could be guessed there.</p>
      <p class="hint"><b>Keep the passphrase somewhere safe.</b> Without it the files can’t be recovered, by ForgePad or anyone else.</p>
      <p class="hint" id="sp-err"></p>
      <div class="modal-actions"><button class="bt" id="sp-cancel">Cancel</button><button class="bt primary" id="sp-ok">Set up</button></div>`);
    const $ = (s) => m.el.querySelector(s);
    let done = false;
    const finish = (v) => { if (!done) { done = true; m.close(); resolve(v); } };
    $('#sp-cancel').onclick = () => finish(false);
    $('#sp-ok').onclick = async () => {
      const a = $('#sp1').value, b = $('#sp2').value;
      if (a.length < 12) { $('#sp-err').textContent = 'Use at least 12 characters. Four or five unrelated words make a strong passphrase that’s easy to remember.'; return; }
      if (a !== b) { $('#sp-err').textContent = 'The two passphrases don’t match.'; return; }
      $('#sp-ok').disabled = true;
      $('#sp-err').textContent = 'Setting up…';
      try {
        await P.secureSetup(vault, a);
        if ($('#sp-rem').checked) await P.secureRemember(vault, a).catch((e) => P.showError(String(e)));
        finish(true);
      } catch (e) { $('#sp-ok').disabled = false; $('#sp-err').textContent = String(e); }
    };
    $('#sp2').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#sp-ok').click(); });
    const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); finish(false); } });
    obs.observe(document.body, { childList: true });
  });
}

function askUnlock(why) {
  return new Promise((resolve) => {
    const m = modal(`
      <h2>Unlock secure folders</h2>
      <p>${why ? why + ' ' : ''}Enter the passphrase for this vault’s secure folders.</p>
      <label class="fld"><span>Passphrase</span><input type="password" id="su-pass" autocomplete="current-password"></label>
      <label class="chk"><input type="checkbox" id="su-rem"> <span>Remember it in ${store()}</span></label>
      <p class="hint" id="su-err"></p>
      <div class="modal-actions"><button class="bt" id="su-cancel">Cancel</button><button class="bt primary" id="su-ok">Unlock</button></div>`);
    const $ = (s) => m.el.querySelector(s);
    let done = false;
    const finish = (v) => { if (!done) { done = true; m.close(); resolve(v); } };
    $('#su-cancel').onclick = () => finish(false);
    $('#su-ok').onclick = async () => {
      const p = $('#su-pass').value;
      if (!p) return;
      $('#su-ok').disabled = true;
      $('#su-err').textContent = 'Unlocking…';
      try {
        await P.secureUnlock(vault, p);
        if ($('#su-rem').checked) await P.secureRemember(vault, p).catch((e) => P.showError(String(e)));
        finish(true);
      } catch (e) {
        $('#su-ok').disabled = false;
        $('#su-err').textContent = String(e).includes('SECURE_WRONG') ? 'That passphrase is not right.' : String(e);
        $('#su-pass').select();
      }
    };
    $('#su-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#su-ok').click(); });
    const obs = new MutationObserver(() => { if (!m.el.isConnected) { obs.disconnect(); finish(false); } });
    obs.observe(document.body, { childList: true });
  });
}

/** Forget the saved passphrase (it then has to be typed each session). */
export async function forgetSaved() {
  await P.secureRemember(vault, null);
}
export const hasSaved = () => P.secureHasSaved(vault);
