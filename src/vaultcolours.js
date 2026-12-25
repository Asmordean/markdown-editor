// The colours given to files and folders in the Vault list: { "path in the vault": 1 to 6 } in
// <vault>/.forgepad/colours.json, which Remote Sync takes along. What each number looks like is the theme's business (vaultColor1 to 6).
import * as P from './platform.js';

export const COLOURS = [1, 2, 3, 4, 5, 6];
let vault = null, data = {};

const file = () => P.join(vault, '.forgepad', 'colours.json');
const same = (a, b) => (P.isWindows ? a.toLowerCase() === b.toLowerCase() : a === b);
/** A path as it is in the file: the name that's there already, since on Windows its case may differ. */
const key = (p) => {
  const r = p.slice(vault.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
  return r in data || !P.isWindows ? r : Object.keys(data).find((k) => same(k, r)) || r;
};
const ok = (p) => !!vault && !!p && P.inside(p, vault);

/** Reads the file again each time the list is drawn: another window or a sync may have changed it. */
export async function load(v) {
  let next = {};
  if (v) try { next = JSON.parse(await P.readText(P.join(v, '.forgepad', 'colours.json'))); } catch { /* none yet */ }
  vault = v || null;
  data = next && typeof next === 'object' ? next : {};
}
async function change(fn) {
  if (!vault) return;
  await load(vault);
  if (fn() === false) return;
  try { await P.writeText(file(), JSON.stringify(data, null, 2)); } catch (e) { console.warn('colours save failed', e); }
}

/** 1 to 6, or 0 for the theme's usual colour. */
export const get = (path) => (ok(path) && COLOURS.includes(data[key(path)]) ? data[key(path)] : 0);
export const set = (path, n) => change(() => { if (!ok(path)) return false; if (n) data[key(path)] = n; else delete data[key(path)]; });
/** Follows a file, or a folder with all that's in it, that was renamed or moved; `to` null: deleted. */
export const move = (from, to) => change(() => {
  if (!ok(from)) return false;
  const a = key(from), all = Object.keys(data).filter((k) => same(k, a) || same(k.slice(0, a.length + 1), a + '/'));
  for (const k of all) { if (ok(to)) data[key(to) + k.slice(a.length)] = data[k]; delete data[k]; }
  return all.length > 0;
});
