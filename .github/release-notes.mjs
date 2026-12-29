// Prints the text for a release page: the version's section from CHANGELOG.md, then whatever the
// page already had (such as GitHub's generated contributor credits).
// node .github/release-notes.mjs v1.7.0 [file with the page's current text]
import { readFileSync } from 'node:fs';

const [tag = '', bodyFile] = process.argv.slice(2);
const version = tag.replace(/^v/, '');
const log = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const section = log.split(/^(?=## )/m).find((s) => s.startsWith(`## ${version} `) || s.startsWith(`## ${version}\n`));
if (!section) {
  console.error(`::error::CHANGELOG.md has no section for ${version || 'an empty version'}.`);
  process.exit(1);
}
const notes = section.replace(/^.*\n/, '').trim();
const old = bodyFile ? readFileSync(bodyFile, 'utf8').replace(/\r\n/g, '\n').trim() : '';
// Already there when the build is run again.
console.log(old.includes(notes) ? old : [notes, old].filter(Boolean).join('\n\n'));
