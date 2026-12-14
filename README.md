# Field Notes

A light, fast desktop editor for Markdown and code: Notepad++'s tabs, toolbar and
hot exit, with Typora's outline and in-place rendered editing. Built with
[Tauri 2](https://tauri.app) (Rust) and [CodeMirror 6](https://codemirror.net).
Runs on Windows and Linux.

## Features

- **Tabs with hot exit.** Close the app with unsaved or untitled tabs and they all come
  back next launch, text, cursor and scroll position included. Nothing prompts on exit.
- **Source / Rendered toggle** for Markdown (`Ctrl+/`). Rendered mode is editable:
  markup hides and styles itself, and reappears on the line you're editing. Tables,
  rules, images and task boxes render in place; click one to edit its source.
- **Syntax highlighting by extension.** `.md` (the default for new tabs), `.txt`,
  `.js`/`.ts`, `.php`, `.sh`, plus CSS, HTML, JSON, Python, Rust, SQL, YAML and many
  more loaded on demand. Override any tab from the Language menu or the status bar.
- **Outline panel** (`Ctrl+Shift+L`): Markdown headings, or functions and classes in
  JS, PHP and shell files. Click to jump; the current section is highlighted.
- **Notes vault** (secondary): point the side panel's Vault tab at a folder to browse
  its `.md` and `.txt` notes.
- **Print and PDF** (`Ctrl+P`, `Ctrl+Shift+E`): prints a clean, light-themed render of
  the document. Pick *Microsoft Print to PDF* (Windows) or *Print to File* (Linux) to
  save a PDF. **Export as HTML** writes a standalone page.
- **Themes**: Dark (default), Light and Forest. A theme is a set of CSS variables in
  `src/themes.js`; add your own there.
- Notepad++-style toolbar, find/replace (`Ctrl+F`/`Ctrl+H`), go to line (`Ctrl+G`),
  zoom, word wrap (`Alt+Z`), show whitespace, CRLF/LF preserved on save, drag-and-drop
  files onto the window, drag tabs to reorder, middle-click to close.

## Getting a build

Every push to `main` builds installers in GitHub Actions (Actions tab → latest run →
Artifacts): an `.exe`/`.msi` for Windows and a `.deb`/`.AppImage` for Linux. Push a
`v*` tag to get a draft Release with the same files.

## Building it yourself

You need Node 20+ and Rust (via [rustup](https://rustup.rs)).

**Windows 11:** install the *Desktop development with C++* workload from Visual Studio
Build Tools. WebView2 is already part of Windows 11.

**CachyOS / Arch:**

```sh
sudo pacman -S --needed webkit2gtk-4.1 base-devel curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg
```

**Debian / Ubuntu:**

```sh
sudo apt install libwebkit2gtk-4.1-dev build-essential curl wget file libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

Then:

```sh
npm install
npm run tauri dev      # run with live reload
npm run tauri build    # release build; installers land in src-tauri/target/release/bundle/
```

`npm run dev` alone opens the UI in a browser for quick styling work (no file access;
the session lives in localStorage).

## Where things live

| Path | What |
|---|---|
| `src/main.js` | Tabs, files, menus, toolbar, shortcuts, outline, vault, hot exit |
| `src/editor.js` | CodeMirror setup and the editor's colours |
| `src/livepreview.js` | Rendered (Typora-style) mode |
| `src/languages.js` | File extension → language |
| `src/outline.js` | Headings and code symbols for the side panel |
| `src/print.js` | Print, PDF and HTML export |
| `src/themes.js` | Theme colour sets |
| `src-tauri/src/lib.rs` | Rust side: file I/O, session file, print, vault listing |

The hot-exit session is `session.json` in the app data folder:
`%APPDATA%\ca.fieldnotes.editor\` on Windows, `~/.local/share/ca.fieldnotes.editor/` on Linux.
