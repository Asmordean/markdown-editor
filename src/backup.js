// Vault backup to the user's own server over SFTP (SSH key login).
// The Rust side (src-tauri/src/backup.rs) does the transfer and keeps a manifest
// so only changed files are sent. This file holds the settings dialog, the
// schedule, the status-bar indicator and the passphrase / host key prompts.
import * as P from './platform.js';
import { modal } from './prefs.js';

export const BACKUP_DEFAULTS = {
  enabled: false,
  host: '', port: 22, user: '', keyPath: '', remoteDir: 'ForgePad-vault',
  hostKey: '',            // trusted server fingerprint (SHA256:...), set on first connect
  schedule: 'save',       // 'save' | '15' | '60' | '1440' | 'manual'
  onExit: true,
  maxFileMb: 50,          // 0 = no limit
  includeTemp: true, includeHistory: true,
  exclude: ['.git', 'node_modules', '*.tmp', '~$*'],
  mirrorDeletes: false,
  savePass: false,        // passphrase kept in the OS keychain
  last: null              // { time, ok, msg }
};

const SCHEDULES = [
  ['save', 'A minute after you save a file in the vault'],
  ['15', 'Every 15 minutes'],
  ['60', 'Every hour'],
  ['1440', 'Once a day'],
  ['manual', 'Only when I choose File › Back up vault now']
];

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let ctx;               // { settings, configDir(), saveSettings(), flash(msg) }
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
  includeTemp: b.includeTemp, includeHistory: b.includeHistory,
  exclude: b.exclude.map((s) => s.trim()).filter(Boolean), mirrorDeletes: b.mirrorDeletes
});

export function initBackup(c) {
  ctx = c;
  ctx.settings.backup = { ...BACKUP_DEFAULTS, ...(ctx.settings.backup || {}) };
  P.onBackupProgress((p) => {
    progressText = p.total && p.done < p.total ? `Backing up ${p.done + 1}/${p.total}` : '';
    renderStatus();
  });
  setInterval(tick, 60 * 1000);
  renderStatus();
}

function tick() {
  const b = cfg();
  if (!b.enabled || !configured() || running) return;
  const mins = Number(b.schedule);
  if (!mins) return;
  const last = Math.max(lastRunAt, b.last?.time || 0);
  if (Date.now() - last >= mins * 60 * 1000) backupNow({ quiet: true });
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
    vb.title = b.enabled && configured() ? `Vault (backed up to ${b.host})` : 'Vault';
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
  if (!l) { el.textContent = 'Not backed up yet'; el.title = 'Click to back up now'; return; }
  const when = new Date(l.time);
  const today = new Date().toDateString() === when.toDateString();
  const t = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const d = today ? t : when.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + t;
  el.classList.add(l.ok ? 'ok' : 'bad');
  el.textContent = l.ok ? `Backed up ${d}` : 'Backup failed';
  el.title = (l.ok ? `Last backup ${when.toLocaleString()} to ${b.host}` : `Backup failed ${when.toLocaleString()}`) +
    (l.msg ? '\n' + l.msg : '') + '\n\nClick for backup settings.';
}

function record(ok, msg) {
  cfg().last = { time: Date.now(), ok, msg };
  ctx.saveSettings();
  renderStatus();
}

// ---------------------------------------------------------------- running

function summary(r) {
  const parts = [];
  if (r.uploaded) parts.push(`${r.uploaded} file${r.uploaded === 1 ? '' : 's'} sent (${fmtBytes(r.bytes)})`);
  else parts.push('No changes to send');
  if (r.deleted) parts.push(`${r.deleted} removed from the server`);
  if (r.tooBig.length) parts.push(`${r.tooBig.length} skipped for size: ${r.tooBig.slice(0, 5).join(', ')}${r.tooBig.length > 5 ? '…' : ''}`);
  if (r.errors.length) parts.push(`${r.errors.length} failed: ${r.errors.slice(0, 3).join('; ')}`);
  return parts.join('. ') + '.';
}
const fmtBytes = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

/**
 * Runs a backup. quiet: started by the schedule, so it never pops a dialog; if it
 * needs the passphrase or a host key decision it says so in the status bar.
 */
export function backupNow({ full = false, quiet = false, exiting = false } = {}) {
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
      const r = await withPrompts(quiet, (pass) => P.backupRun(wire(), ctx.settings.vault, ctx.configDir(), pass, full));
      if (!r) return false;
      if (r.hostKey && !b.hostKey) b.hostKey = r.hostKey;
      record(!r.errors.length, summary(r));
      if (!quiet) P.showInfo('Backup finished.\n\n' + summary(r));
      else if (!exiting && (r.uploaded || r.errors.length)) ctx.flash(r.errors.length ? 'Backup finished with errors' : `Backed up ${r.uploaded} file${r.uploaded === 1 ? '' : 's'}`);
      return true;
    } catch (e) {
      record(false, String(e));
      if (!quiet) P.showError('The backup did not finish.\n\n' + friendly(String(e)));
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
  if (e === 'PASSPHRASE_NEEDED') return 'The key needs its passphrase. Back up from File › Back up vault now to type it.';
  if (e.startsWith('PASSPHRASE_WRONG')) return 'The passphrase for the key was not accepted.';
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
  veil.innerHTML = '<div class="modal backup-exit"><h2>Backing up your vault…</h2><p class="bx-msg">Sending changes to the server before ForgePad closes.</p><div class="modal-actions"><button class="bt">Skip</button></div></div>';
  let skip;
  const skipped = new Promise((r) => { skip = r; });
  veil.querySelector('button').onclick = () => skip();
  const show = setTimeout(() => document.body.appendChild(veil), 400);
  const timeout = new Promise((r) => setTimeout(r, seconds * 1000));
  await Promise.race([backupNow({ quiet: true, exiting: true }), skipped, timeout]);
  clearTimeout(show);
  veil.remove();
}

// ---------------------------------------------------------------- settings dialog

export function openBackupSettings() {
  const b = cfg();
  const sched = SCHEDULES.map(([v, t]) => `<option value="${v}"${b.schedule === v ? ' selected' : ''}>${t}</option>`).join('');
  const keyHint = P.isWindows ? 'C:\\Users\\you\\.ssh\\id_ed25519' : '~/.ssh/id_ed25519';
  const store = P.isWindows ? 'Windows Credential Manager' : 'the system keyring (Secret Service)';
  const m = modal(`
    <h2>Vault backup (SFTP)</h2>
    <p class="hint">Copies your vault to a folder on your own server over SSH. Only files that changed since the last backup are sent.</p>
    <div class="prefs">
      <label class="chk"><input type="checkbox" data-b="enabled"${b.enabled ? ' checked' : ''}> Back up the vault automatically</label>
      <section>
        <h3>Server</h3>
        <div class="row2">
          <label class="fld grow"><span>Server (host name or IP)</span><input data-b="host" value="${esc(b.host)}" placeholder="myserver.example.com" spellcheck="false"></label>
          <label class="fld port"><span>Port</span><input type="number" min="1" max="65535" data-b="port" value="${esc(b.port)}"></label>
        </div>
        <label class="fld"><span>User name</span><input data-b="user" value="${esc(b.user)}" spellcheck="false"></label>
        <label class="fld"><span>Private key file</span><span class="inline"><input data-b="keyPath" class="grow" value="${esc(b.keyPath)}" placeholder="${esc(keyHint)}" spellcheck="false"><button class="bt" id="bk-browse">Browse…</button></span></label>
        <p class="hint">An OpenSSH key (ed25519, ECDSA or RSA). Its public half must be in <code>~/.ssh/authorized_keys</code> on the server.</p>
        <label class="chk"><input type="checkbox" id="bk-savepass"${b.savePass ? ' checked' : ''}> Remember the key’s passphrase in ${store}</label>
        <p class="hint" id="bk-passinfo">Leave this off for a key without a passphrase. If it’s off and the key has one, ForgePad asks once per session.</p>
        <label class="fld"><span>Folder on the server</span><input data-b="remoteDir" value="${esc(b.remoteDir)}" placeholder="ForgePad-vault" spellcheck="false"></label>
        <p class="hint">A path without a leading <code>/</code> is inside your home folder on the server.</p>
        <p class="hint" id="bk-fp">${b.hostKey ? `Trusted server key: <code>${esc(b.hostKey)}</code> <button class="link" id="bk-forget-fp">Forget server</button>` : 'The server’s key is checked and trusted the first time you connect.'}</p>
      </section>
      <section>
        <h3>When</h3>
        <label class="fld"><span>Back up</span><select data-b="schedule">${sched}</select></label>
        <label class="chk"><input type="checkbox" data-b="onExit"${b.onExit ? ' checked' : ''}> Also back up when ForgePad closes (up to 30 seconds)</label>
      </section>
      <section>
        <h3>What</h3>
        <label class="fld"><span>Skip files larger than</span><span class="inline"><input type="number" min="0" step="1" data-b="maxFileMb" value="${esc(b.maxFileMb)}"> MB (0 = no limit)</span></label>
        <label class="chk"><input type="checkbox" data-b="includeTemp"${b.includeTemp ? ' checked' : ''}> <span>Include unsaved notes (<code>.temp</code>)</span></label>
        <label class="chk"><input type="checkbox" data-b="includeHistory"${b.includeHistory ? ' checked' : ''}> <span>Include version history (<code>.versionhistory</code>)</span></label>
        <label class="fld"><span>Leave out (one per line; * and ? work, a name matches files and folders anywhere)</span><textarea data-b="exclude" rows="4" spellcheck="false">${esc(b.exclude.join('\n'))}</textarea></label>
        <label class="chk"><input type="checkbox" data-b="mirrorDeletes"${b.mirrorDeletes ? ' checked' : ''}> When a file is deleted from the vault, delete the server copy too</label>
        <p class="hint">Off keeps everything ever backed up on the server, which is safer if a file is deleted by mistake.</p>
      </section>
      <p class="hint" id="bk-last"></p>
    </div>
    <div class="modal-actions">
      <button class="bt" id="bk-test">Test connection</button>
      <button class="bt" id="bk-full" title="Send every file again, even unchanged ones">Full re-upload</button>
      <button class="bt" id="bk-now">Back up now</button>
      <button class="bt primary" id="bk-done">Done</button>
    </div>`);
  const $ = (s) => m.el.querySelector(s);
  const busy = (on) => m.el.querySelectorAll('.modal-actions .bt').forEach((x) => { x.disabled = on; });
  const showLast = () => {
    const l = cfg().last;
    $('#bk-last').textContent = l ? `Last backup ${new Date(l.time).toLocaleString()}: ${l.ok ? '' : 'failed. '}${friendly(l.msg || '')}` : '';
  };
  showLast();
  const showFp = () => {
    $('#bk-fp').innerHTML = cfg().hostKey
      ? `Trusted server key: <code>${esc(cfg().hostKey)}</code> <button class="link" id="bk-forget-fp">Forget server</button>`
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

  m.el.querySelectorAll('[data-b]').forEach((inp) => {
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
      if (fp) { showFp(); P.showInfo(`Connected to ${b.host} and the folder “${b.remoteDir || 'ForgePad-vault'}” is ready.`); }
    } catch (err) { P.showError('Could not connect.\n\n' + friendly(String(err))); }
    $('#bk-test').textContent = 'Test connection';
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
  $('#bk-full').onclick = () => go(true);
  $('#bk-done').onclick = m.close;
  if (configured()) P.hasPassphrase(wire()).then((has) => { b.savePass = has; $('#bk-savepass').checked = has; ctx.saveSettings(); }).catch(() => {});
}
