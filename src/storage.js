// Vault-backed storage: hot-exit temp notes ($vault/.temp) and version
// history ($vault/.versionhistory). App settings live in the config folder.
import * as P from './platform.js';

export const tempDir = (vault) => P.join(vault, '.temp');
export const historyDir = (vault) => P.join(vault, '.versionhistory');
export const SESSION_FILE = 'session.json';

/** Short FNV-1a hash, enough to notice that a file changed. */
export function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0') + ':' + s.length;
}

export const newUid = () => Math.random().toString(36).slice(2, 8);

const safe = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80);

/** File name of a tab's temp copy, readable in a file manager: "k3f9a2-new 1.md". */
export function tempName(tab) {
  const ext = /\.[^.]+$/.test(tab.name) ? '' : tab.lang === 'md' ? '.md' : '.txt';
  return tab.uid + '-' + safe(tab.name) + ext;
}

const two = (n) => String(n).padStart(2, '0');
/** 2026-12-14-14-32-49 (local time). */
export function stamp(d = new Date()) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
}

const stemOf = (path) => safe(P.baseName(path).replace(/\.[^.]+$/, '') || P.baseName(path));

/**
 * Saves a gzip copy of `text` as $vault/.versionhistory/<name>_<timestamp>.gz and
 * deletes the oldest copies of that same file beyond `keep`.
 */
export async function saveVersion(vault, path, text, keep, secure = false) {
  const dir = historyDir(vault);
  const stem = stemOf(path);
  let file = P.join(dir, `${stem}_${stamp()}.gz`);
  for (let i = 2; await P.exists(file); i++) file = P.join(dir, `${stem}_${stamp()}-${i}.gz`);
  await P.gzWrite(file, text, path, secure);
  const all = await P.listVersions(dir, stem, path);
  const extra = all.length - Math.max(1, keep);
  for (let i = 0; i < extra; i++) await P.removeFile(all[i].path);
}

/** Saved versions of `path`, newest first, each with a readable `when`. */
export async function versionsOf(vault, path) {
  const list = await P.listVersions(historyDir(vault), stemOf(path), path);
  return list.reverse().map((v) => {
    const m = /_(\d{4})-(\d\d)-(\d\d)-(\d\d)-(\d\d)-(\d\d)/.exec(v.name);
    return { ...v, when: m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` : v.name, stamp: m ? m.slice(1).join('-') : '' };
  });
}
