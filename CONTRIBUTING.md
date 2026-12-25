# Contributing to ForgePad

Thanks for helping. This page is the short version of how the project works; `README.md` has
the features, the build requirements and where things live in the code.

## Before you open a pull request

- **Changelog.** Add a line to `CHANGELOG.md` under **Unreleased**, in the Added, Changed, Fixed
  or Security group. Say what people using ForgePad will notice, not how the code changed, and
  add the issue number if there is one.
- **Tests.** Build the debug app and run the tests (see `tests/README.md`):

  ```sh
  npm run tauri -- build --debug --no-bundle --config '{"identifier":"ca.forgepad.dev"}'
  npm run test:app
  cd src-tauri && cargo test --lib
  ```

  A new feature or a fixed bug should come with a test in `tests/app` that would have caught
  it. The same checks run on every pull request (`.github/workflows/checks.yml`).
- **Keep `--config '{"identifier":"ca.forgepad.dev"}'`** in the build command. Without it, the
  debug build shares settings and open tabs with an installed ForgePad.
- **Don't change the version.** Releases and version numbers are done by the maintainer.

## Code

- Plain JavaScript (ES modules) and CodeMirror 6 in `src/`, Rust (Tauri 2) in `src-tauri/`.
  No frameworks and no build steps beyond Vite.
- Comments say why something is done, not what the next line does.
- Keep work per keystroke small: a long note (tens of thousands of lines) should still type
  at one frame per key. `tests/perf/typing-speed.mjs` measures it.

## Security

ForgePad opens notes other people wrote, so treat a note's contents as untrusted.

- HTML from a note or the clipboard goes through DOMPurify (as printing and diagrams do), or
  is built with `textContent`. The editor's Markdown renderer keeps `html: false`.
- Links open in the browser only for `http` and `https` (checked in JavaScript and again in Rust).
  Files never run: executables aren't opened.
- Notes stay inside the vault: templates and daily notes can't name a folder outside it, and
  pictures from outside the vault or the web are shown only after the user says so.
- Keep new Tauri permissions as narrow as the feature needs.

## Text and look

- Canadian English in anything people read: colour, centre, behaviour, cancelled.
- Curly apostrophes and quotes in interface text (’ “ ”).
- Button names are 12 characters or fewer.
- Menus have at most 16 to 18 items; more go in submenus.
- Dialogs use the shared frame (`frameDialog` in `src/dialog.js`): a title bar to drag them by,
  an X, and a Help panel for longer explanations. Popup menus look like `.popup` in
  `src/styles.css`. Use the theme's colours (CSS variables such as `--bg`, `--tx`, `--ac`), not
  fixed ones, so every theme works.

## Licences

ForgePad is MIT licensed. New packages need a licence that allows that (MIT, Apache-2.0, BSD,
ISC and similar). After adding or updating one, run `python3 tools/third_party_notices.py` to
update `THIRD-PARTY-NOTICES.md`. Code adapted from another project keeps its licence notice there.
