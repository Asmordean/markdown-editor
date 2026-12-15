// Where vault files came from. "Save to Vault" copies a file into the vault; this
// remembers the original location in <vault>/.forgepad/origins.json so the file can
// be saved back with "Save to Original…".
import * as P from './platform.js';

let vault = null;
let data = {};

const file = () => P.join(vault, '.forgepad', 'origins.json');
const oldFile = () => P.join(vault, '.forgenotes', 'origins.json'); // before the rename
const key = (p) => {
  const r = p.slice(vault.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
  return P.isWindows ? r.toLowerCase() : r;
};
const ok = (p) => !!vault && !!p && P.inside(p, vault);

export async function load(v) {
  vault = v || null;
  data = {};
  if (!vault) return;
  try { data = JSON.parse(await P.readText(file())) || {}; } catch {
    try { data = JSON.parse(await P.readText(oldFile())) || {}; } catch { data = {}; }
  }
}

async function persist() {
  try { await P.writeText(file(), JSON.stringify(data, null, 2)); } catch (e) { console.warn('origins save failed', e); }
}

/** { source, added } for a vault file, or null. */
export function get(path) {
  return ok(path) ? data[key(path)] || null : null;
}

export async function set(path, source) {
  if (!ok(path) || !source || P.inside(source, vault)) return;
  data[key(path)] = { source, added: new Date().toISOString() };
  await persist();
}

/** Forgets a file, or everything under a folder. */
export async function remove(path) {
  if (!ok(path)) return;
  const k = key(path);
  let changed = false;
  for (const kk of Object.keys(data)) if (kk === k || kk.startsWith(k + '/')) { delete data[kk]; changed = true; }
  if (changed) await persist();
}

/** Follows a rename of a file or folder inside the vault. */
export async function move(from, to) {
  if (!ok(from) || !ok(to)) return;
  const a = key(from), b = key(to);
  let changed = false;
  for (const kk of Object.keys(data)) {
    if (kk === a || kk.startsWith(a + '/')) { data[b + kk.slice(a.length)] = data[kk]; delete data[kk]; changed = true; }
  }
  if (changed) await persist();
}
