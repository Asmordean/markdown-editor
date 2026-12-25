// Vault sync with the user's own server over SFTP (SSH key login).
// The Rust side (src-tauri/src/sync.rs) compares this computer, the server and
// what they last agreed on, then uploads, downloads or keeps both copies of a
// file changed in two places. This file holds the settings dialog, the schedule,
// the status bar, Browse server / Restore, and the passphrase / host key prompts.
import { frameDialog } from './dialog.js';
import * as P from './platform.js';
import { modal } from './prefs.js';

export const BACKUP_DEFAULTS = {
  enabled: false,
  host: '', port: 22, user: '', keyPath: '', remoteDir: 'ForgePad-vault',
  hostKey: '',            // trusted server fingerprint (SHA256:...), set on first connect
  schedule: 'save',       // 'save' | '15' | '60' | '1440' | 'manual'
  onExit: true,
  maxFileMb: 50,          // 0 = no limit
  includeHistory: true,
  exclude: ['.git', 'node_modules', '*.tmp', '~$*'],
  savePass: false,        // passphrase kept in the OS keychain
  last: null,             // { time, ok, msg }
  deviceId: '',           // random id for this computer
  others: []              // other computers seen on the server: { name, lastSync, open }
};

const SCHEDULES = [
  ['save', 'A minute after you save, and when ForgePad gets focus'],
  ['15', 'Every 15 minutes'],
  ['60', 'Every hour'],
  ['1440', 'Once a day'],
  ['manual', 'Only when I choose File › Back up vault now']
];

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let ctx;               // { settings, configDir(), saveSettings(), flash(msg), afterSync(paths), setVault(dir), firstWindow() }
let deviceName = 'this computer';
let sessionPass = '';  // passphrase typed this session (not saved unless asked)
let running = null;    // promise of the backup in progress
let saveTimer = null;
let lastRunAt = 0;
let progressText = '';

const cfg = () => ctx.settings.backup;
const configured = () => { const b = cfg(); return !!(b.host && b.user && b.keyPath); };
/** What the Rust side needs (the rest is front-end only). */
const wire = (b = cfg()) => ({
  host: b.host.trim(), port: Number(b.port) || 22, user: b.user.trim(), keyPath: b.keyPath.trim(),
  remoteDir: b.remoteDir.trim(), hostKey: b.hostKey, maxFileMb: Number(b.maxFileMb) || 0,
  includeHistory: b.includeHistory,
  exclude: b.exclude.map((s) => s.trim()).filter(Boolean)
});
const two = (n) => String(n).padStart(2, '0');
const stampNow = (d = new Date()) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}`;
const device = () => ({ id: cfg().deviceId, name: deviceName, stamp: stampNow() });

export function initBackup(c) {
  ctx = c;
  ctx.settings.backup = { ...BACKUP_DEFAULTS, ...(ctx.settings.backup || {}) };
  if (!cfg().deviceId) { cfg().deviceId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36); ctx.saveSettings(); }
  P.deviceName().then((n) => { deviceName = n; }).catch(() => {});
  // Pick up changes made on another computer: shortly after start, and when the window
  // comes back into focus after a while away.
  setTimeout(async () => { if (cfg().enabled && configured() && await ctx.firstWindow()) backupNow({ quiet: true }); }, 8000);
  window.addEventListener('focus', () => {
    const b = cfg();
    if (b.enabled && configured() && b.schedule !== 'manual' && Date.now() - lastSync() > 2 * 60 * 1000) backupNow({ quiet: true });
  });
  P.onBackupProgress((p) => {
    progressText = p.total && p.done < p.total ? `Backing up ${p.done + 1}/${p.total}` : '';
    renderStatus();
  });
  setInterval(tick, 60 * 1000);
  renderStatus();
}

/** Called when the settings changed in another window. */
export const backupSettingsChanged = () => renderStatus();

/** When the last sync ran, in any window (they share the settings, where it's noted). */
const lastSync = () => Math.max(lastRunAt, cfg().last?.time || 0);

async function tick() {
  const b = cfg();
  if (!b.enabled || !configured() || running) return;
  const mins = Number(b.schedule);
  if (!mins) return;
  // One window does it for all of them.
  if (Date.now() - lastSync() >= mins * 60 * 1000 && await ctx.firstWindow()) backupNow({ quiet: true });
}

/** Called after any save; a save inside the vault schedules a backup a minute later. */
export function noteSaved(path) {
  const b = cfg();
  if (!b?.enabled || b.schedule !== 'save' || !configured()) return;
  if (!path || !P.inside(path, ctx.settings.vault)) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => backupNow({ quiet: true }), 60 * 1000);
}

// ---------------------------------------------------------------- status bar

function renderStatus() {
  const el = document.getElementById('st-backup');
  if (!el || !ctx) return;
  const b = cfg();
  const vb = document.getElementById('side-vault-btn');
  if (vb) {
    vb.classList.toggle('remote-on', b.enabled && configured());
    vb.title = b.enabled && configured() ? `Vault (synced with ${b.host})` : 'Vault';
  }
  el.hidden = !b.enabled;
  el.classList.remove('ok', 'bad', 'busy');
  if (!b.enabled) return;
  if (running) {
    el.classList.add('busy');
    el.textContent = progressText || 'Backing up…';
    el.title = 'Backing up the vault to ' + b.host;
    return;
  }
  const l = b.last;
  const other = (b.others || []).find((o) => o.open && Date.now() / 1000 - o.lastSync < 30 * 60);
  if (!l) { el.textContent = 'Not synced yet'; el.title = 'Click for sync settings'; return; }
  const when = new Date(l.time);
  const today = new Date().toDateString() === when.toDateString();
  const t = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const d = today ? t : when.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + t;
  el.classList.add(l.ok ? 'ok' : 'bad');
  el.textContent = (l.ok ? `Synced ${d}` : 'Sync failed') + (other ? ` · also open on ${other.name}` : '');
  el.title = (l.ok ? `Last sync ${when.toLocaleString()} with ${b.host}` : `Sync failed ${when.toLocaleString()}`) +
    (l.msg ? '\n' + l.msg : '') +
    (other ? `\n\nForgePad is also open on ${other.name} (synced ${new Date(other.lastSync * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}). Both stay in step; a file changed on both gets a second copy instead of being overwritten.` : '') +
    '\n\nClick for sync settings.';
}

function record(ok, msg) {
  cfg().last = { time: Date.now(), ok, msg };
  ctx.saveSettings();
  renderStatus();
}

// ---------------------------------------------------------------- running

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function summary(r) {
  const parts = [];
  if (r.uploaded) parts.push(`${plural(r.uploaded, 'file')} sent`);
  if (r.downloaded) parts.push(`${plural(r.downloaded, 'file')} received`);
  if (!r.uploaded && !r.downloaded && !r.deletedHere && !r.deletedThere) parts.push('Everything was already in step');
  if (r.deletedThere) parts.push(`${r.deletedThere} moved to the server’s trash`);
  if (r.deletedHere) parts.push(`${r.deletedHere} deleted on another computer (moved to this computer’s ${P.isWindows ? 'Recycle Bin' : 'Trash'})`);
  if (r.conflicts.length) parts.push(`${plural(r.conflicts.length, 'file')} changed on two computers, so both copies were kept: ${r.conflicts.slice(0, 3).join(', ')}`);
  if (r.tooBig.length) parts.push(`${r.tooBig.length} skipped for size: ${r.tooBig.slice(0, 5).join(', ')}${r.tooBig.length > 5 ? '…' : ''}`);
  if (r.errors.length) parts.push(`${r.errors.length} failed: ${r.errors.slice(0, 3).join('; ')}`);
  return parts.join('. ') + '.';
}
const fmtBytes = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

/**
 * Runs a backup. quiet: started by the schedule, so it never pops a dialog; if it
 * needs the passphrase or a host key decision it says so in the status bar.
 */
export function backupNow({ full = false, quiet = false, exiting = false, allowDeletes = false } = {}) {
  if (running) return running;
  const b = cfg();
  if (!configured()) {
    if (!quiet) openBackupSettings();
    return Promise.resolve(false);
  }
  clearTimeout(saveTimer);
  lastRunAt = Date.now();
  running = (async () => {
    renderStatus();
    try {
      const r = await withPrompts(quiet, (pass) => P.backupRun(wire(), ctx.settings.vault, ctx.configDir(), pass, full, device(), exiting, allowDeletes));
      if (!r) return false;
      if (r.hostKey && !b.hostKey) b.hostKey = r.hostKey;
      b.others = r.others || [];
      record(!r.errors.length, summary(r));
      if (r.changedHere.length) ctx.afterSync?.(r.changedHere);
      if (!quiet) P.showInfo('Sync finished.\n\n' + summary(r));
      else if (r.conflicts.length && !exiting) P.showInfo(summary(r));
      else if (!exiting && (r.uploaded || r.downloaded || r.errors.length)) {
        ctx.flash(r.errors.length ? 'Sync finished with errors' : [r.uploaded && `sent ${r.uploaded}`, r.downloaded && `received ${r.downloaded}`].filter(Boolean).join(', ').replace(/^./, (c) => 'Synced: ' + c));
      }
      return true;
    } catch (e) {
      const msg = String(e);
      if (msg.startsWith('MANY_DELETES:')) {
        // Safety brake: the server says many files here were deleted elsewhere. Nothing
        // has been changed yet; ask before moving them to this computer's trash.
        const n = Number(msg.slice(13));
        record(false, `Paused: the sync would delete ${n} files on this computer`);
        if (exiting) return false;
        const bin = P.isWindows ? 'Recycle Bin' : 'Trash';
        const ok = await P.confirm(`The server says ${n} files in your vault were deleted on another computer.\n\n` +
          `If that’s what you did, continue and they’ll be moved to this computer’s ${bin}. ` +
          `If not (for example the server folder was changed or emptied), cancel and nothing here is touched.`, `Delete ${n} files`);
        if (ok) setTimeout(() => backupNow({ full, quiet, allowDeletes: true }), 0);
        return false;
      }
      if (msg.startsWith('BUSY:')) {
        // Another computer is syncing right now; try again shortly.
        if (!exiting) setTimeout(() => backupNow({ quiet: true }), 45 * 1000);
        if (!quiet) P.showInfo(`${msg.slice(5)} is syncing with the server right now. ForgePad will try again in a minute.`);
        return false;
      }
      record(false, msg);
      if (!quiet) P.showError('The sync did not finish.\n\n' + friendly(msg));
      return false;
    } finally {
      running = null;
      progressText = '';
      renderStatus();
    }
  })();
  renderStatus();
  return running;
}

function friendly(e) {
  if (e.startsWith('HOSTKEY_CHANGED:')) return 'The server’s identity has changed (' + e.slice(16) + '). See Backup settings.';
  if (e.startsWith('HOSTKEY_UNKNOWN:')) return 'The server has not been trusted yet. Open Backup settings and press Test connection.';
  if (e === 'PASSPHRASE_NEEDED') return 'The key needs its passphrase. Choose File › Sync vault now to type it.';
  if (e.startsWith('PASSPHRASE_WRONG')) return 'The passphrase for the key was not accepted.';
  if (e.startsWith('MANY_DELETES:')) return `Paused: the sync would delete ${e.slice(13)} files on this computer.`;
  return e;
}

/**
 * Calls fn(passphrase) and deals with the replies that need the user: an unknown
 * or changed server key, or a key passphrase. Returns fn's result, or null when
 * the user cancelled. Quiet calls throw instead of asking.
 */
async function withPrompts(quiet, fn) {
  for (let tries = 0; tries < 5; tries++) {
    try {
      return await fn(sessionPass);
    } catch (err) {
      const e = String(err);
      if (quiet) throw e;
      if (e.startsWith('HOSTKEY_UNKNOWN:')) {
        const fp = e.slice(16);
        const ok = await P.confirm(`First connection to ${cfg().host}.\n\nThe server’s key fingerprint is:\n${fp}\n\n` +
          'If you set up this server yourself, you can check it there with:\nssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub\n\nTrust this server?', 'Trust');
        if (!ok) return null;
        cfg().hostKey = fp;
        ctx.saveSettings();
        continue;
      }
      if (e.startsWith('HOSTKEY_CHANGED:')) {
        await P.showError(`Warning: the server’s identity has changed.\n\nExpected ${cfg().hostKey}\nbut ${cfg().host} sent ${e.slice(16)}.\n\n` +
          'This happens after reinstalling the server, but it can also mean someone is intercepting the connection. ' +
          'Nothing was sent. If you know why it changed, open Backup settings and press Forget server, then test again.');
        return null;
      }
      if (e === 'PASSPHRASE_NEEDED' || e.startsWith('PASSPHRASE_WRONG')) {
        const r = await askPassphrase(e !== 'PASSPHRASE_NEEDED');
        if (!r) return null;
        sessionPass = r.pass;
        if (r.save) {
          try { await P.savePassphrase(wire(), r.pass); cfg().savePass = true; ctx.saveSettings(); }
          catch (se) { P.showError(String(se)); }
        }
        continue;
      }
      throw e;
    }
  }
  return null;
}

function askPassphrase(wrong) {
  return new Promise((resolve) => {
    const m = modal(`
      <h2>Key passphrase</h2>
      <p>${wrong ? '<b>That passphrase was not accepted.</b> ' : ''}The key <code>${esc(cfg().keyPath)}</code> is protected by a passphrase.</p>
      <label class="fld"><span>Passphrase</span><input type="password" id="bk-pass" autocomplete="off"></label>
      <label class="chk"><input type="checkbox" id="bk-save"${cfg().savePass ? ' checked' : ''}> Remember it in ${P.isWindows ? 'Windows Credential Manager' : 'the system keyring'}</label>
      <p class="hint">Otherwise ForgePad keeps it in memory until you close the app.</p>
      <div class="modal-actions"><button class="bt" id="bk-cancel">Cancel</button><button class="bt primary" id="bk-ok">OK</button></div>`);
    const inp = m.el.querySelector('#bk-pass');
    let done = false;
    const finish = (v) => { if (done) return; done = true; obs.disconnect(); m.close(); resolve(v); };
    m.el.querySelector('#bk-cancel').onclick = () => finish(null);
    m.el.querySelector('#bk-ok').onclick = () => finish(inp.value ? { pass: inp.value, save: m.el.querySelector('#bk-save').checked } : null);
    inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') m.el.querySelector('#bk-ok').click(); });
    const obs = new MutationObserver(() => { if (!m.el.isConnected) finish(null); });
    obs.observe(document.body, { childList: true });
    setTimeout(() => inp.focus(), 0);
  });
}

/** Back up on exit: limited to `seconds`, with a Skip button. */
export async function backupOnExit(seconds = 30) {
  const b = cfg();
  if (!b?.enabled || !b.onExit || !configured()) return;
  const veil = document.createElement('div');
  veil.className = 'modal-wrap';
  veil.innerHTML = '<div class="modal backup-exit"><h2>Syncing your vault…</h2><p class="bx-msg">Sending changes to the server before ForgePad closes.</p><div class="modal-actions"><button class="bt">Skip</button></div></div>';
  let skip;
  const skipped = new Promise((r) => { skip = r; });
  veil.querySelector('.modal-actions button').onclick = () => skip();
  frameDialog(veil.firstChild, () => skip());
  const show = setTimeout(() => document.body.appendChild(veil), 400);
  const timeout = new Promise((r) => setTimeout(r, seconds * 1000));
  await Promise.race([backupNow({ quiet: true, exiting: true }), skipped, timeout]);
  clearTimeout(show);
  veil.remove();
}

// ---------------------------------------------------------------- settings dialog

/** The Remote Vault Sync settings: { tools, help, body } HTML, for its window or Preferences › Vault. */
export function backupSettingsHtml() {
  const b = cfg();
  const sched = SCHEDULES.map(([v, t]) => `<option value="${v}"${b.schedule === v ? ' selected' : ''}>${t}</option>`).join('');
  const keyHint = P.isWindows ? 'C:\\Users\\you\\.ssh\\id_ed25519' : '~/.ssh/id_ed25519';
  const store = P.isWindows ? 'Windows Credential Manager' : 'the system keyring (Secret Service)';
  return {
    tools: `
      <button class="bt" id="bk-now">Sync now</button>
      <button class="bt" id="bk-test" title="Check that ForgePad can reach the server">Test</button>
      <button class="bt" id="bk-restore" title="Download the whole vault into a folder">Restore</button>
      <button class="bt" id="bk-full" title="Compare every file by content, not just the ones that look changed">Check all</button>
    `,
    help: `<p class="hint help">Keeps your vault in step with a folder on your own server over SSH, so every computer you use sees the same files. Only changes are sent. A file changed on two computers is kept twice, never overwritten.</p>`,
    body: `<div class="prefs">
      <label class="chk"><input type="checkbox" data-b="enabled"${b.enabled ? ' checked' : ''}> Sync the vault automatically</label>
      <section>
        <h3>Server</h3>
        <div class="row2">
          <label class="fld grow"><span>Server (host name or IP)</span><input data-b="host" value="${esc(b.host)}" placeholder="myserver.example.com" spellcheck="false"></label>
          <label class="fld port"><span>Port</span><input type="number" min="1" max="65535" data-b="port" value="${esc(b.port)}"></label>
        </div>
        <label class="fld"><span>User name</span><input data-b="user" value="${esc(b.user)}" spellcheck="false"></label>
        <label class="fld"><span>Private key file</span><span class="inline"><input data-b="keyPath" class="grow" value="${esc(b.keyPath)}" placeholder="${esc(keyHint)}" spellcheck="false"><button class="bt" id="bk-browse">Browse…</button></span></label>
        <p class="hint help">An OpenSSH key (ed25519, ECDSA or RSA). Its public half must be in <code>~/.ssh/authorized_keys</code> on the server.</p>
        <label class="chk"><input type="checkbox" id="bk-savepass"${b.savePass ? ' checked' : ''}> Remember the key’s passphrase in ${store}</label>
        <p class="hint help" data-about="Key passphrase" id="bk-passinfo">Leave this off for a key without a passphrase. If it’s off and the key has one, ForgePad asks once per session.</p>
        <label class="fld"><span>Folder on the server</span><input data-b="remoteDir" value="${esc(b.remoteDir)}" placeholder="ForgePad-vault" spellcheck="false"></label>
        <p class="hint help">A path without a leading <code>/</code> is inside your home folder on the server.</p>
        <p class="hint" id="bk-fp">${b.hostKey ? `Trusted server key: <code>${esc(b.hostKey)}</code> <button class="link" id="bk-forget-fp">Forget</button>` : 'The server’s key is checked and trusted the first time you connect.'}</p>
      </section>
      <section>
        <h3>When</h3>
        <label class="fld"><span>Back up</span><select data-b="schedule">${sched}</select></label>
        <label class="chk"><input type="checkbox" data-b="onExit"${b.onExit ? ' checked' : ''}> Also sync when ForgePad closes (up to 30 seconds)</label>
      </section>
      <section>
        <h3>What</h3>
        <label class="fld"><span>Skip files larger than</span><span class="inline"><input type="number" min="0" step="1" data-b="maxFileMb" value="${esc(b.maxFileMb)}"> MB (0 = no limit)</span></label>
        <label class="chk"><input type="checkbox" data-b="includeHistory"${b.includeHistory ? ' checked' : ''}> <span>Include version history (<code>.versionhistory</code>)</span></label>
        <p class="hint help" data-about="Unsaved drafts">Unsaved drafts (<code>.temp</code>) stay on each computer and are never synced.</p>
        <label class="fld"><span>Leave out (one per line; * and ? work, a name matches files and folders anywhere)</span><textarea data-b="exclude" rows="4" spellcheck="false">${esc(b.exclude.join('\n'))}</textarea></label>
        <p class="hint help" data-about="Deleted files">A file you delete is moved to the server’s trash (<code>.forgepad-sync/trash</code>) and to the other computers’ ${P.isWindows ? 'Recycle Bin' : 'Trash'}. Get it back with File › Remote Vault….</p>
      </section>
      <p class="hint" id="bk-last"></p>
    </div>`
  };
}

export function openBackupSettings() {
  const h = backupSettingsHtml();
  const m = modal(`
    <h2>Remote Vault Sync</h2>
    <div class="dlg-tools bk-tools">${h.tools}
      <button class="bt" data-help>Help</button>
    </div>
    ${h.help}
    ${h.body}
    <div class="modal-actions">
      <button class="bt primary" id="bk-done">Done</button>
    </div>`);
  wireBackupSettings(m.el);
  m.el.querySelector('#bk-done').onclick = m.close;
}

/** Makes the Remote Vault Sync settings inside `root` work. Changes are saved as they're made. */
export function wireBackupSettings(root) {
  const b = cfg();

  const $ = (s) => root.querySelector(s);
  const busy = (on) => root.querySelectorAll('.bk-tools .bt, #bk-done').forEach((x) => { x.disabled = on; });
  const showLast = () => {
    const l = cfg().last;
    $('#bk-last').textContent = l ? `Last sync ${new Date(l.time).toLocaleString()}: ${l.ok ? '' : 'failed. '}${friendly(l.msg || '')}` : '';
  };
  showLast();
  const showFp = () => {
    $('#bk-fp').innerHTML = cfg().hostKey
      ? `Trusted server key: <code>${esc(cfg().hostKey)}</code> <button class="link" id="bk-forget-fp">Forget</button>`
      : 'The server’s key is checked and trusted the first time you connect.';
    const f = $('#bk-forget-fp');
    if (f) f.onclick = () => { cfg().hostKey = ''; ctx.saveSettings(); showFp(); };
  };
  showFp();

  // A different server, user or key means a different keychain entry and server key.
  const ident = () => `${b.user}@${b.host}:${b.port} ${b.keyPath}`;
  let before = ident(), server = `${b.host}:${b.port}`;
  const identChanged = () => {
    const now = ident();
    if (now === before) return;
    if (`${b.host}:${b.port}` !== server) { b.hostKey = ''; server = `${b.host}:${b.port}`; showFp(); }
    before = now;
    sessionPass = '';
    P.hasPassphrase(wire()).then((has) => { b.savePass = has; $('#bk-savepass').checked = has; }).catch(() => {});
  };

  root.querySelectorAll('[data-b]').forEach((inp) => {
    const k = inp.dataset.b;
    const ev = inp.type === 'checkbox' || inp.tagName === 'SELECT' ? 'change' : 'input';
    inp.addEventListener(ev, () => {
      let v = inp.type === 'checkbox' ? inp.checked : inp.value;
      if (inp.type === 'number') { v = Number(v); if (!isFinite(v) || v < 0) return; }
      if (k === 'exclude') v = inp.value.split('\n').map((s) => s.trim()).filter(Boolean);
      b[k] = v;
      ctx.saveSettings();
      renderStatus();
    });
    if (['host', 'port', 'user', 'keyPath'].includes(k)) inp.addEventListener('change', identChanged);
  });
  $('#bk-browse').onclick = async () => {
    const f = await P.pickKeyFile(b.keyPath || (P.isWindows ? '' : '~/.ssh'));
    if (f) { b.keyPath = f; $('[data-b=keyPath]').value = f; ctx.saveSettings(); identChanged(); }
  };
  $('#bk-savepass').onchange = async (e) => {
    const box = e.target;
    if (box.checked) {
      if (!configured()) { box.checked = false; P.showInfo('Fill in the server, user name and key file first.'); return; }
      const r = await askPassphrase(false);
      if (!r) { box.checked = false; return; }
      try { await P.savePassphrase(wire(), r.pass); sessionPass = r.pass; b.savePass = true; }
      catch (err) { box.checked = false; P.showError(String(err)); }
    } else {
      try { await P.forgetPassphrase(wire()); } catch (err) { P.showError(String(err)); }
      b.savePass = false;
    }
    ctx.saveSettings();
  };
  $('#bk-test').onclick = async () => {
    if (!configured()) { P.showInfo('Fill in the server, user name and key file first.'); return; }
    busy(true);
    $('#bk-test').textContent = 'Connecting…';
    try {
      const fp = await withPrompts(false, (pass) => P.backupTest(wire(), pass));
      if (fp) { showFp(); P.showInfo(`Connected to ${b.host} and the folder “${b.remoteDir || 'ForgePad-vault'}” is ready.\n\nThis computer is “${deviceName}”.`); }
    } catch (err) { P.showError('Could not connect.\n\n' + friendly(String(err))); }
    $('#bk-test').textContent = 'Test';
    busy(false);
  };
  const go = async (full) => {
    busy(true);
    await backupNow({ full });
    showFp();
    showLast();
    busy(false);
  };
  $('#bk-now').onclick = () => go(false);
  $('#bk-restore').onclick = () => { if (configured()) restoreAll(); else P.showInfo('Fill in the server, user name and key file first.'); };
  $('#bk-full').onclick = () => go(true);
  if (configured()) P.hasPassphrase(wire()).then((has) => { b.savePass = has; $('#bk-savepass').checked = has; ctx.saveSettings(); }).catch(() => {});
}

// ---------------------------------------------------------------- browse server / restore

/** Lists what's on the server (and in its trash); open a read-only copy or restore files. */
export async function browseServer() {
  let list;
  try { list = await withPrompts(false, (pass) => P.backupListRemote(wire(), pass)); }
  catch (e) { P.showError('Could not read the server.\n\n' + friendly(String(e))); return; }
  if (!list) return;
  const m = modal(`
    <h2>Files on ${esc(cfg().host)}</h2>
    <div class="srv-bar"><input id="srv-q" placeholder="Filter…" spellcheck="false">
      <label class="chk"><input type="checkbox" id="srv-trash"> <span>Show deleted files (server trash)</span></label></div>
    <div class="srv-list" id="srv-list"></div>
    <div class="modal-actions"><span class="hint" id="srv-count"></span><button class="bt" id="srv-done">Close</button></div>`);
  m.el.querySelector('.modal').classList.add('wide');
  const $ = (q) => m.el.querySelector(q);
  const fmtWhen = (t) => (t ? new Date(t * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const render = () => {
    const q = $('#srv-q').value.toLowerCase();
    const trash = $('#srv-trash').checked;
    const rows = list.filter((f) => f.trashed === trash && f.rel.toLowerCase().includes(q)).sort((a, b) => a.rel.localeCompare(b.rel));
    $('#srv-count').textContent = `${rows.length} file${rows.length === 1 ? '' : 's'}`;
    const box = $('#srv-list');
    box.innerHTML = '';
    for (const f of rows.slice(0, 2000)) {
      const row = box.appendChild(document.createElement('div'));
      row.className = 'srv-row';
      row.innerHTML = '<span class="srv-name"></span><span class="srv-meta"></span><button class="bt sm" data-a="open">Open copy</button><button class="bt sm" data-a="restore">Restore</button>';
      row.querySelector('.srv-name').textContent = f.rel;
      row.querySelector('.srv-meta').textContent = [fmtBytes(f.size), fmtWhen(f.time), f.by].filter(Boolean).join(' · ');
      row.querySelector('[data-a=open]').onclick = async () => {
        try {
          const text = await withPrompts(false, (pass) => P.backupFetch(wire(), pass, f.rel, f.trashed));
          if (text != null) ctx.openText(f.rel.split('/').pop() + ' (server copy)', text);
        } catch (e) {
          if (String(e).includes('SECURE_LOCKED')) P.showInfo('That file is in a secure folder. Unlock secure folders first (open any file in one), then try again.');
          else P.showError(String(e));
        }
      };
      row.querySelector('[data-a=restore]').onclick = async () => {
        const where = f.rel;
        if (!(await P.confirm(`Restore “${where}” from the server into your vault?\n\nIf the vault has a file by that name, it goes to the ${P.isWindows ? 'Recycle Bin' : 'Trash'} first.`, 'Restore'))) return;
        try {
          const done = await withPrompts(false, (pass) => P.backupRestore(wire(), pass, ctx.settings.vault, [f.rel], f.trashed));
          if (done) { ctx.afterSync?.(done); ctx.flash(`Restored ${where}`); }
        } catch (e) { P.showError('Could not restore.\n\n' + e); }
      };
    }
  };
  $('#srv-q').addEventListener('input', render);
  $('#srv-trash').addEventListener('change', render);
  $('#srv-done').onclick = m.close;
  render();
}

/** Downloads the whole vault from the server into a folder, then offers to use it. */
export async function restoreAll() {
  const dir = await P.pickFolder();
  if (!dir) return;
  if (!(await P.confirm(`Download every file from ${cfg().host} into\n${dir}?\n\nFiles already in that folder with the same names are replaced.`, 'Restore'))) return;
  ctx.flash('Restoring from the server…');
  let done;
  try { done = await withPrompts(false, (pass) => P.backupRestore(wire(), pass, dir, [], false, true)); }
  catch (e) { P.showError('The restore did not finish.\n\n' + friendly(String(e))); return; }
  if (!done) return;
  if (P.samePath(dir, ctx.settings.vault)) { ctx.afterSync?.(done); P.showInfo(`Restored ${plural(done.length, 'file')} into the vault.`); return; }
  if (await P.confirm(`Restored ${plural(done.length, 'file')}.\n\nUse ${dir} as your vault now?`, 'Use as vault')) ctx.setVault(dir);
}
