// Stops a release build when the tag (v1.4.5) and the app's version differ. Without this, a tag
// pushed before the version files are updated publishes files that call themselves the old version,
// and the updater doesn't offer them to anyone already on it.
import { readFileSync } from 'node:fs';

const tag = process.argv[2] || process.env.GITHUB_REF_NAME || '';
const want = tag.replace(/^v/, '');
const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const json = (f) => JSON.parse(read(f));
const found = {
  'package.json': json('package.json').version,
  'package-lock.json': json('package-lock.json').version,
  'package-lock.json (packages)': json('package-lock.json').packages?.['']?.version,
  'src-tauri/tauri.conf.json': json('src-tauri/tauri.conf.json').version,
  'src-tauri/Cargo.toml': /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m.exec(read('src-tauri/Cargo.toml'))?.[1],
  'src-tauri/Cargo.lock': /^name = "forgepad"\r?\nversion = "([^"]+)"/m.exec(read('src-tauri/Cargo.lock'))?.[1]
};
const wrong = Object.entries(found).filter(([, v]) => v !== want);
if (!/^\d+\.\d+\.\d+$/.test(want)) {
  console.log(`::error::The tag "${tag}" isn't a version like v1.4.5.`);
  process.exit(1);
}
if (wrong.length) {
  console.log(`::error::The tag ${tag} doesn't match the version in the files: ${wrong.map(([f, v]) => `${f} says ${v ?? 'nothing'}`).join(', ')}. Update all of them to ${want}, push that, and tag that commit instead.`);
  process.exit(1);
}
console.log(`Version ${want} matches the tag in all ${Object.keys(found).length} places.`);
