// Files that take an administrator: a stand-in for pkexec does what polkit would, without a password.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dir } from './env.mjs';

const bin = dir + '/bin', log = dir + '/pkexec.log', etc = dir + '/etc';
for (const d of [bin, etc]) mkdirSync(d, { recursive: true });
// Gives rights to the file for a moment, as root has them. "refuse" is what closing the question gives.
writeFileSync(bin + '/pkexec', `#!/bin/sh
for f; do :; done
printf '%s\\n' "$*" >> '${log}'
[ -e '${dir}/refuse' ] && exit 126
[ "$1" = --disable-internal-agent ] && shift
m=$(stat -c %a "$f"); chmod 600 "$f"; "$@"; r=$?; chmod "$m" "$f"; exit $r
`, { mode: 0o755 });
const conf = etc + '/app.conf', secret = etc + '/secret.conf';
writeFileSync(conf, 'a = 1\n'); writeFileSync(secret, 'key = 1\n'); chmodSync(conf, 0o444); chmodSync(secret, 0o000); chmodSync(etc, 0o555);
process.on('exit', () => chmodSync(etc, 0o755)); // or the folder can't be deleted
process.env.PATH = bin + ':' + process.env.PATH;
const { test, until, wait } = await import('./app.mjs');

await test({ files: { 'note.md': 'x\n' }, settings: { historyEnabled: true } }, async (t) => {
  const { ev, ok, same, run, text, vault } = t;
  const asked = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  const box = () => ev(`return document.querySelector('.msgbox')?.innerText||''`);
  const press = (label) => ev(`[...document.querySelectorAll('.msgbox .bt')].find((b)=>b.textContent===arguments[0]).click()`, label);
  const type = (s) => ev(`const v=window.forgePad.view;v.dispatch({changes:{from:0,insert:arguments[0]},userEvent:'input.type'})`, s);
  const dirty = () => ev(`return document.querySelector('.tab.active').classList.contains('dirty')`);
  const open = (p) => ev(`void window.forgePad.openPaths([arguments[0]])`, p);
  const temp = () => readdirSync(vault + '/.temp').map((f) => readFileSync(vault + '/.temp/' + f, 'utf8')).join('\n');

  await open(conf); await until(async () => (await text()) === 'a = 1\n', 'open'); same('a file anyone may read opens as usual', asked(), []);
  await type('# mine\n'); await run('file.save'); const q = await until(box, 'question'); ok('saving it asks first, with the whole path', q.includes(conf) && /administrator/.test(q), q);
  await press('Cancel'); await wait(200); ok('Cancel saves nothing', asked().length === 0 && await dirty());
  writeFileSync(dir + '/refuse', ''); await run('file.save'); await until(box, 'question'); await press('Continue'); await until(() => asked().length === 1, 'polkit'); await wait(200);
  ok('nor does closing the password question, and the text stays', await dirty() && !(await box()) && readFileSync(conf, 'utf8') === 'a = 1\n', await box());
  rmSync(dir + '/refuse');
  await run('file.save'); await until(box, 'question'); await press('Continue'); await until(async () => !(await dirty()), 'saved');
  same('with the password it’s saved', readFileSync(conf, 'utf8'), '# mine\na = 1\n'); same('and its permissions are kept', (statSync(conf).mode & 0o777).toString(8), '444');
  ok('only tee ran, for that file', /^--disable-internal-agent \/(usr\/)?bin\/tee -- /.test(asked().at(-1)) && asked().at(-1).endsWith(conf), asked().at(-1));
  await type('# more\n'); await run('file.save'); await until(async () => !(await dirty()), 'saved again'); same('the next save goes straight to the password', [await box(), asked().length], ['', 3]);

  // A file that can't even be read.
  await open(secret); await until(box, 'question to read'); await press('Continue'); await until(async () => (await text()) === 'key = 1\n', 'read'); ok('a file only an administrator may read opens too', / \/(usr\/)?bin\/cat -- /.test(asked().at(-1)), asked().at(-1));
  ok('its bar says that no copy is kept', /keeps no copy/.test(await ev(`return document.querySelector('#banner .msg').textContent`)));
  await type('changed '); await wait(1500); await run('file.new'); await wait(1200); ok('its text isn’t written to the vault', !/key = 1|secret\.conf/.test(temp()), temp());
  await run('file.closeWindow'); const c = await until(box, 'question at closing'); ok('so closing the window asks about it', /secret\.conf/.test(c), c);
  await press('Cancel'); await wait(300); ok('and Cancel keeps it open', (await text()) === 'changed key = 1\n');
  await run('file.save'); await until(async () => !(await dirty()), 'secret saved'); chmodSync(secret, 0o600); same('it saves as administrator', readFileSync(secret, 'utf8'), 'changed key = 1\n');
  const versions = existsSync(vault + '/.versionhistory') ? readdirSync(vault + '/.versionhistory', { recursive: true }).join() : ''; ok('and has no version in the vault', !versions.includes('secret'), versions);
});
