# Tests

The app tests start a real debug build of ForgePad and use it the way a person would: they
open notes, type, click and paste, then check the note, the files on disk and what's on screen.
Each test makes its own settings folder and vault in a temporary folder, so your own settings
and vault are never touched.

They run on Linux and need `WebKitWebDriver` (Arch: `webkit2gtk-4.1`; Debian and Ubuntu:
`webkit2gtk-driver`). The dialogs and minimap paste tests also need Chromium or Chrome, and the PDF test needs
poppler's tools (Arch: `poppler`; Debian and Ubuntu: `poppler-utils`).

```sh
npm run tauri -- build --debug --no-bundle --config '{"identifier":"ca.forgepad.dev"}'
npm run test:app                  # all of them
npm run test:app -- paste tables  # only those whose names contain "paste" or "tables"
node tests/app/paste.test.mjs     # one, with all of its output
```

Several run at once (`FORGEPAD_TEST_JOBS` sets how many). Each test gets a D-Bus session of
its own (`dbus-daemon`, set up by `tests/session-bus.conf`), because ForgePad lets only one
copy run per session. With `xvfb-run` (Arch: `xorg-server-xvfb`; Debian and Ubuntu: `xvfb`)
each also gets a virtual screen, so the windows can't take the focus from each other and none
open on your desktop; `FORGEPAD_TEST_SCREEN=1` shows them on your screen instead. A file that
fails gets one more run by itself before it counts.

The Rust tests: `cd src-tauri && cargo test --lib`.

`tests/perf/typing-speed.mjs` measures how long a key takes in a 27,000-line note, in Source
and Rendered mode. `tests/perf/large-vault.mjs` measures how long the window stops responding in a
vault of 3,000 notes. They report numbers rather than passing or failing.

## Writing a test

Copy one of the files in `tests/app`. The shortest start is `tests/app/app.mjs`, which starts the app with
your settings and files and has helpers for keys, menus and checks (`lists.test.mjs` shows how). A test prints a `PASS` or `FAIL` line for each check and
exits with 1 if any failed. `tests/app/env.mjs` gives it the debug build (`bin`), a folder of
its own (`dir`) and a free port (`port`). Before checking anything, make sure the app is using
the test's vault (the existing tests stop if `settings.vault` isn't theirs).

If it takes about 8 seconds or more in CI, add its name to `SLOWEST` in `tests/run.mjs`, so it starts
early instead of running by itself at the end.
