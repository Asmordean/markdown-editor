# ForgePad: notes for coding agents

Markdown and code editor: Tauri 2 (Rust in `src-tauri/`), plain JavaScript and CodeMirror 6
in `src/`. GitHub repo: `Asmordean/markdown-editor`.

Read these too; this file doesn't repeat them:

- `CONTRIBUTING.md`: rules for code, security, interface text and licences.
- `README.md`: features, build requirements and a "Where things live" table.
- `tests/README.md`: what the tests need, and how to run and write them.

These notes are shared by everyone who works on ForgePad, and the repo is public. Keep personal
paths, account details and private plans out of them. `CLAUDE.md` only imports this file, so make
changes here. "The maintainer" is Asmordean; "the person you work for" is whoever is running you.

## Workflow for a change

1. Pull the latest `main` before you start, and again before you push: several people work on it.
2. Make the change locally.
3. Add an entry to `CHANGELOG.md` under **Unreleased**, without being asked. Write what users
   will notice, under Added / Changed / Fixed / Security, with the issue or PR number if there is
   one. Update or remove the entry if the change is reworked or dropped.
4. Rebuild the dev binary and run `npm run test:app` and `cargo test --lib` (in `src-tauri/`). Add a
   test for new behaviour. Then the person you work for tries it on their desktop.
5. Commit and push only when the person you work for says so. Use `Closes #N` in the commit for
   an issue.

## Who does what on GitHub

`gh` is usually signed in as the person you work for, so anything posted appears under their name.

- **Freely:** read issues, pull requests and build logs.
- **When asked:** open issues, push fixes, open pull requests, prepare releases. Show the
  wording of replies to other people before posting them.
- **The maintainer decides:** what gets merged and when a release goes out. Never push a `v*` tag
  unless the maintainer explicitly says to: it publishes a Release to users straight away.

## Dev build

```sh
npm run tauri -- build --debug --no-bundle --config '{"identifier":"ca.forgepad.dev"}'
src-tauri/target/debug/forgepad
```

- Always keep the `--config` part. Without it the build shares settings and session with the
  installed ForgePad (`ca.forgepad.app`).
- Never test against anyone's real vault, and don't stop their installed ForgePad. Use a separate
  dev vault, such as `~/ForgePad-dev`.
- Dev settings are in `~/.config/ca.forgepad.dev/` on Linux and `%APPDATA%\ca.forgepad.dev\` on
  Windows. If `settings.json` is missing there, the app imports old `ca.forgenotes.app` settings at
  first start, which can point at a real vault. Create a `settings.json` with `vault` set to the
  dev vault before launching.
- Dev builds have no update key, so Help › Check for Updates only says they can't update.
- On Linux, `WebKitWebDriver` can drive the real app: start it with `TAURI_WEBVIEW_AUTOMATION=true`
  and pass the binary in `webkitgtk:browserOptions`. The files in `tests/app` show how.

## Test builds from GitHub

`build.yml` runs on pushes to `main` and on pull requests:

- **Windows** (artifact `forgepad-Windows`): the plain `forgepad.exe`, with the `ca.forgepad.dev`
  identifier. Only `v*` tags build the `.msi`, so a packaging problem shows first on the tag's build.
- **Linux** (artifact `forgepad-Linux`): an `.AppImage` with the normal identifier, so it shares
  settings and session with an installed ForgePad.

## Before upgrading or changing these

- **`age` (secure folders) stays on 0.11 for now.** 0.12 can't be built beside `russh` 0.66 and brings in
  a `crypto-bigint` that `cargo audit` rejects. 0.13 (December 2026) worked in a scratch project; look at
  it again once it has been out for a while. Upgrading also ends the build warning about
  `proc-macro-error2`. Details are in #52.
- **Never remake `OLD_KEY` and `OLD_NOTE`** in `src-tauri/src/secure.rs` to get a test to pass. They stand
  for the secure folders people already have: if they stop opening, so do people's notes.
- **Linux packages in workflows** are installed with `.github/apt-install.sh`, not `apt-get` directly.
  Downloads sometimes stall for many minutes; the script stops them and tries again.

## Releases

Only when the maintainer asks.

- Versions after 1.5 are 1.5.x. Don't move to 1.6 unless the maintainer says so.
- Bump the version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`,
  plus `package-lock.json` and `src-tauri/Cargo.lock`. The updater compares this version, and tag
  builds stop with an error when the tag and these files differ (`.github/check-version.mjs`).
- Rename **Unreleased** in the changelog to the version and date, and start a new one.
- Once the maintainer says to ship and the `main` build is green, create the release with
  `gh release create vX.Y.Z --latest=false --generate-notes --notes-file <changelog section>`.
  This makes the tag and starts the build.
- When the tag's build finishes, check that the Release has the `.msi`, the `.AppImage`, their
  `.sig` files and `latest.json`. Only then mark it `--latest`, so the updater never sees a release
  with missing files.
- Keep the changelog section at the top of the release notes and GitHub's generated contributor
  credits below it.

## To do

Planned work that isn't started. Don't begin an item until the maintainer says so; remove it when done.

- **Full addresses for pasted links.** Web pages copied on Windows carry the page's address on the
  clipboard (`SourceURL` in the HTML format). Use it to turn partial links like `/wiki/Markdown`
  into full ones instead of plain text.
- **Markdown extensions ForgePad doesn't support.** Left until someone asks: heading IDs
  (`## Title {#id}`), definition lists, emoji codes (`:smile:`), sub/superscript (`H~2~O`, `x^2^`) and
  `[[toc]]`. Inline footnotes (`^[text]`) print but show as typed in Rendered mode, as do HTML
  comments and `<details>` with blank lines inside.
- **Word export: code in lists.** A code block inside a list item starts at the left margin instead
  of lining up under its step. In `blocks()` in `src/docx.js`, the `fence` case doesn't look at `lists`.
- **Word export: web pictures.** They come out as `[image: …]` even when the note allows them,
  because the page can't read their bytes (`imageData` in `src/docx.js`). They'd have to be downloaded
  another way, and only when the note's answer allows web pictures.
- **Word export: real equations.** Math goes in as its TeX source, but Word has its own equation
  format (OMML). KaTeX already gives MathML, which could be converted.
- **A more comprehensive help section.** On hold until the basic features settle, so the help
  doesn't have to be rewritten as they change. Today there is only the Help panel in some dialogs, a
  list of shortcuts, and the README. Cover paste formatting, Tab in lists and the table toolbar too.
