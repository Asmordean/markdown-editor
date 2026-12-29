# ForgePad

*Written by Claude (Anthropic's AI model) using Claude Code, at the direction of Asmordean and QuentinWolf.*

A light, fast desktop editor for Markdown and code: Notepad++'s tabs, toolbar and
hot exit, with Typora's outline and in-place rendered editing. Built with
[Tauri 2](https://tauri.app) (Rust) and [CodeMirror 6](https://codemirror.net).
Runs on Windows and Linux.

## Why ForgePad, when Notepad++ and a thousand alternatives exists?

Notepad++ is excellent, and ForgePad borrows its tabs, toolbar, hot exit and column tools.
ForgePad exists for the things it doesn't do, or that are rare in any single editor.

Really, though, I just wanted the text editor that did everything I wanted how I wanted.
Notepad++, Obsidian, and many other programs are great. I still have them installed and use
them for some tasks but my goal is to put every feature I use across all the different text
editors I use into a single application without going too far overboard.

- **Runs on Windows and Linux.** The same app and settings on both. Notepad++ is Windows-only.
- **Markdown you edit as it looks.** Switch any Markdown tab between source and a
  Typora-style rendered view you can type in, with an automatic outline of the headings.
- **Unsaved changes to real files survive a crash.** Edits to existing files (not just
  new notes) are kept in your vault. On the next start you see a git-style diff and
  choose to restore or revert.
- **Version history on every save.** Each save can keep a compressed copy (keep the last
  *X*). Reopen any earlier version from the tab's right-click menu.
- **A vault that remembers where files came from.** *Save to Vault* records the original
  location; *Save to Original…* writes it back after showing the size and date difference.
  Hovering a vault file shows its origin.
- **Block selection you can resize with the mouse.** Kate-style block mode with a border you
  drag on any edge or corner. Short lines are padded so typed text lines up. In overwrite
  mode the block works like a fixed-width field: typing stops at its right edge.
- **Syncs your vault through your own server.** Over SFTP with an SSH key, between any
  number of computers, keeping both copies when a file changed in two places. No cloud account.
- **A read-only hex view for binary files.** Open an executable or an image by mistake and
  you get an XVI32-style dump instead of garbage.
- **Everything else in one small app:** Find in Files with regex, split view, a command
  palette, line tools, image paste into an `assets` folder, a minimap, JSON key outline,
  spell check that skips code, themes and Markdown styling as plain JSON, and signed
  automatic updates.

## Features

- **Notes vault.** On first launch you pick a vault folder. Unsaved and untitled tabs
  are kept in `<vault>/.temp`, so closing the app never loses anything (hot exit).
- **Recovery with a diff.** If you edited an existing file and closed without saving,
  the next launch reopens it with a banner: *Show changes* (your text beside the saved
  file, or in one text, with a button to undo each change), *Keep my changes*, or *Revert to saved file*.
  File › Compare › With Saved File does the same any time. Blank space and empty lines at the end of a
  file don't count as a change, here or for the mark in a tab's corner that shows unsaved changes.
- **Version history** (Preferences): every save also writes
  `<vault>/.versionhistory/<name>_<yyyy-mm-dd-hh-mm-ss>.gz`, keeping the last *X*
  versions of each file. Vault › Version History opens an old version in a new tab.
- **Source / Rendered toggle** for Markdown (`Ctrl+/`, or the icon at the top right of the note). Rendered mode is editable:
  markup hides and styles itself, and reappears just for the bold text, link or code the caret is
  in (or on the whole line, with Preferences › *Stay rendered while editing* off). Tables,
  rules, images and task boxes render in place. Click a table cell to type in it (below);
  click one of the others to edit its source.
- **Syntax highlighting by extension.** `.md` (the default for new tabs), `.txt`,
  `.js`/`.ts`, `.php`, `.sh`, plus CSS, HTML, JSON, Python, Rust, SQL, YAML and many
  more loaded on demand. Override any tab from the Language menu or the status bar.
- **Outline panel** (`Ctrl+Shift+L`): Markdown headings, or functions and classes in
  JS, PHP and shell files. Click to jump; the current section is highlighted.
- **Vault browser** in the side panel lists every file and folder in the vault (hidden ones such as `.temp` are skipped); binary files open in the hex view. Right-click for New Note, New Folder, Rename, Delete (to the Recycle Bin / Trash), Colour, Save to Original and Show in file manager. Hovering a file shows where it came from and that file's date and size.
- **Where vault files came from**: *Save to Vault* remembers the original location in `<vault>/.forgepad/origins.json`. *Save to Original…* (vault or tab right-click menu) writes the file back there after showing the size and date difference. Vault files show a small green vault icon on their tab.
- **Side panel button** at the end of the panel's tab row (`Ctrl+Shift+L`) folds the panel down to just that button and back. The toolbar button with the same icon turned around shows or hides the minimap.
- **JSON outline**: JSON files list their keys in the side panel, nested as in the file.
- **Collapsible outline**: click ▾ beside an entry to fold its sub-sections; right-click the
  outline for Collapse all / Expand all. Folding is remembered per tab while you type.
- **Moving vault files**: drag files and folders onto a folder in the Vault panel, or onto
  the Vault title to move them to the top level. Files dropped from your file manager onto
  the Vault panel are copied into that folder (and remember where they came from).
- **Preferences** (`Ctrl+,`), laid out like KDE's settings windows: a search box and the
  categories (General, Appearance with its Theme page, Markdown, Pictures, Templates, Writing, Printing,
  Vault with a Remote Vault tab, Updates) on the left, the page on the right, and
  OK / Apply / Cancel. Changes wait for Apply or OK. Interface font and size, line spacing and
  left panel spacing in points, default type for new files (Markdown, plain text or any extension),
  recent file limit, Markdown text font, size and maximum width,
  default display mode (Rendered or Source), automatic spell check and dictionary, paper size,
  margins and text size for printing, vault folder and version history.
- **Recent files** and **Open files** lists under the File menu.
- **Your own toolbar**: right-click it (or Settings › Configure Toolbar…) to add, remove and reorder buttons.
- **Spell check** for notes and plain text, with English dictionaries (Canada, UK, US) built in. Right-click a
  marked word for suggestions or to add it to your own dictionary.
- **Colour codes** such as `#1b6ac9` get a small square of their colour beside the line number in Source mode.
  Click it for a larger swatch with sliders to change the colour.
- **Print and PDF** (`Ctrl+P`, `Ctrl+Shift+E`): prints a clean, light-themed render of
  the document, or saves it as a PDF file without the print window. Paper, margins and text size
  are in Preferences › Printing. **Export as HTML** writes a standalone page.
- **Themes as JSON**: Dark (default), Light and Forest, stored as
  `themes/<name>.json` in the settings folder. **Preferences › Appearance › Theme** lists them: click one
  to preview it, then Apply (or Cancel to go back). The same window imports, exports and
  edits themes (saving the JSON applies it) and opens the Markdown appearance file. Themes
  also set the colours of Markdown symbols on the line you're editing
  (`renderedMdBackground`, `renderedMdForeground`) of canvas cards (`canvasNoteBackground`) and
  of the bar shown while editing a template or theme (`alertBackground`), and of the box in the
  minimap that shows which part of the note is on screen (`minimapPosition`), and the six colours for
  files and folders in the Vault list (`vaultColor1` to `vaultColor6`).
- **Markdown appearance as JSON**: `markdown-style.json` in the settings folder sets
  CSS for headings, code, quotes, links, tables and so on in Rendered mode.
- **Column editing like Notepad++**: Alt+drag, Alt+Shift+click or Alt+Shift+arrows for a
  block selection; typing, deleting and pasting then apply to every line. Ctrl+click adds
  carets. Edit › Column Editor (`Alt+C`) inserts text or number sequences (start, step,
  repeat, leading zeros or spaces, decimal/hex/octal/binary).
- **Block selection mode like Kate** (`Ctrl+Shift+B`, the toolbar button, or Edit › Block selection mode):
  plain drags and Shift+arrows make rectangular selections. The block gets a dashed border
  with eight handles; drag an edge or corner to grow or shrink it in that direction.
  `BLOCK` shows in the status bar while the mode is on.
- Blocks can reach past the ends of lines; the empty part counts as spaces. Drag from inside a block to
  move it (Ctrl copies it): spaces fill the place it leaves. A copied block pastes as a block, one row on
  each line from the caret down. A line that word wrap breaks counts as one line: the block covers the
  columns it would have without wrapping.
- Typing or pasting into a block lines the text up in the block's column: lines that are
  too short are padded with spaces first, as in Kate.
- **Overwrite mode**: the Insert key (or the INS/OVR button in the status bar) switches
  between inserting and overwriting. The caret becomes a block while overwriting.
  In a block selection with width, overwrite starts at the block's left edge, types over
  the characters inside the block on every line, and stops at the right edge. Left/Right,
  Home/End and Backspace work inside the block.
- **Minimap scrollbar** like Kate's: a small picture of the whole file beside the editor;
  click or drag it to move around. Turn it off under View › Minimap scrollbar. It stays
  quick however long the note is.
- **Multi-editing like Notepad++**: Ctrl+click adds a caret, Ctrl+drag adds a selection,
  `Ctrl+Alt+D` adds the next occurrence of the selected word, `Ctrl+Alt+A` selects every
  occurrence, and Esc goes back to one caret. Typing edits all of them at once.
- **Binary files** open in a read-only hex view (offset, 16 bytes, ASCII), up to the first
  4 MB. It is a viewer, not a hex editor.
- **Drag ghost**: dragging selected text shows a small, half-size preview of it next to the pointer (drawn by ForgePad, so desktop scaling does not blow it up).
- **Find in Files** (`Ctrl+Shift+F`): search the vault, the current file's folder or any
  folder, with match case, whole word, regex and extended characters (`\n`), optional file types; click a result to
  jump there. *Replace all* edits open tabs in the editor (undoable) and other files on disk.
- **Split view** (`Ctrl+\`): two panes, each with its own tabs. Drag a tab to the right side of the note to
  split the view, or onto the other pane to move it there; files dragged from the Vault list work the same way.
  Commands, the outline and the status bar are for the pane you're using. `Ctrl+\` shows the current file in both
  panes, a Markdown file as source and rendered (Preferences › General: rendered on the right or left), and they
  stay in sync.
- **Several windows**: right-click a tab › Open in New Window, or drag the tab away from the tab bar,
  to give a file a window of its own. Drop it on another window (or use Move to Window) to move it
  there. Unsaved text and undo history go along. Recently Closed Windows in the command palette
  (`Ctrl+Shift+P`) brings back a closed window with its files, and all open windows return at the next start (Preferences › General). A file can
  be edited in one window at a time; others can open a read-only copy that follows what is saved.
  Starting ForgePad again opens a new, empty window; files opened from the file manager go to a window that's already open.
- **Images**: paste an image, or drop image files, into a Markdown file. It's saved to an
  `assets` folder beside the file (the vault's `assets` for unsaved notes) and linked.
  **Pictures from the web** tell their website that the note was opened, so a box where the
  picture would be asks once per note whether to load them, and the answer is kept
  (Preferences: always, ask, or don't load; Manage… and Clear… remove answers, as in a browser).
  **Paste as image** in the right-click menu puts a copied picture, picture file or picture
  address in the note.
  Pictures from outside the vault are asked about the same way, because they break when those
  files move; pictures beside a note outside the vault show as usual.
  **JPEG XL** (`.jxl`) pictures show like any other, on Windows and Linux alike: ForgePad
  decodes them itself. HTML and Word exports get JPEG copies, since many programs can't open
  `.jxl`.
- **Command palette** (`Ctrl+Shift+P`): fuzzy search for every menu action and open tab.
- **Line tools** (Edit › Line operations, Convert case): sort, reverse, remove duplicate
  or empty lines, trim, tabs/spaces, join (`Ctrl+J`), duplicate (`Ctrl+D`), upper/lower
  case (`Ctrl+Shift+U` / `Ctrl+U`), title and sentence case.
- **Beautify** (Format › Beautify, `Shift+Alt+F`): lays the whole file out again, for JavaScript, TypeScript,
  JSON, HTML, CSS, SCSS, Less, Vue, XML, YAML, PHP, SQL and Markdown. It keeps the file's own indentation
  (tabs, 2 or 4 spaces) and works offline. A file with a mistake in it stays as it was: the caret goes to
  the mistake, which gets an orange underline and a note of what's wrong.
- **Watches for outside changes**: if another program edits an open file, ForgePad
  reloads it, or, when you have unsaved edits, offers Show changes / Keep mine / Reload.
- **Multi Filter** (Search menu): keep or remove lines by several filters, plain text or regex. The other lines are faded
  or hidden without changing the file; the result can go to a new tab, and filters can be saved.
- **Search for line breaks and tabs**: with the `\n` button on, find and replace know `\n` or `\r\n` (a line break, whatever
  the file uses), `\t`, `\\`, `\x41` and `\u0041`, as in Notepad++. Regular expressions have them too, and `\R`.
- **Hide comments and empty lines** (View menu): a long config file shrinks to its active settings, code to
  just the code. Only the view changes, and you can keep editing.
- Notepad++-style toolbar, find/replace in a window you can drag off the text (`Ctrl+F`/`Ctrl+H`), go to line (`Ctrl+G`),
  zoom (Ctrl+mouse wheel, `Ctrl+=` / `Ctrl+-`; `Ctrl+0` or a double-click on the percentage for 100%),
  word wrap (`Alt+Z`), show whitespace, CRLF/LF and the encoding (UTF-8, UTF-16, Windows-1252) preserved on save and
  changeable (Format › Line endings, or the status bar), drag-and-drop
  files onto the window, drag tabs to reorder, middle-click to close.

## Notes: links, tags, templates and daily notes

- **[[Wiki links]]**: type `[[` in a Markdown note and pick another note from the list.
  `[[Note|shown text]]` and `[[Note#Heading]]` work too. In Rendered mode a click opens the
  link; anywhere, Ctrl+click does. A link to a note that doesn't exist yet is dashed, and
  opening it creates the note next to the one you're in.
- **Linked from**: under the Outline, the notes that link to the one you're reading.
- **Open note by name** (`Ctrl+Shift+O`): type part of a name; Enter on a new name creates it.
- **#tags**: type `#word` (no space after the `#`) anywhere in a note. The **Tags** side tab
  lists every tag with its notes; clicking a tag in a note opens it there. Tags in code are ignored.
  In Source mode tags are underlined; hovering a tag in either mode lists every place it's used
  (a short snippet and the note's name), and clicking one goes there.
- **Templates**: kept in the vault's hidden `.template` folder (they sync with the vault but stay
  out of the vault list). Preferences › Templates lists them: click one to edit it, or use New,
  Import, Rename and Delete. The first time, it offers ready-made Daily note, Meeting and Client
  note templates. A coloured bar under the tabs shows when you're editing a template. File › New › Template… turns the current tab
  into one. File › New › Note from Template…, or Edit › Insert Template… at the caret. Fill-ins: `{{title}}`, `{{date}}`, `{{time}}`,
  `{{date:dddd, MMMM D, YYYY}}`, `{{yesterday}}`, `{{tomorrow}}` and `{{cursor}}`.
- **Daily notes**: the calendar button on the toolbar (or File › New › Daily Note) opens
  `Journal/2026/12/2026-12-19.md`, creating it and its folders from the *Daily note* template. A
  link to a day without a note, such as tomorrow, makes that day's note the same way. Notes from
  before the year folders are still found. The template is chosen in Preferences › Templates.
- **Where a template's notes go**: start any template with these lines. They take the same
  fill-ins, stay out of the note, and are checked as you edit; a template with a mistake in them
  isn't saved. Notes can only go inside the vault.

  ```
  ---
  folder: Journal/{{date:YYYY}}/{{date:MM}}
  filename: {{date:YYYY-MM-DD}}
  ---
  ```

## Writing and Markdown extras

- **Following links**: in Rendered mode, hovering a link shows a **Navigate** button and where it
  goes; Ctrl+click (either mode) or Ctrl+Enter with the caret in a link follows it. `file.md`,
  `sub/file.md`, `../file.md`, `<My Notes.md>` and `My%20Notes.md` work, relative to the note's
  folder, with a case-insensitive fallback. `file.md#heading` scrolls to the heading (GitHub-style
  ids, duplicates as `#heading-1`) and briefly highlights it (Preferences can turn that off);
  `#heading` alone stays in the note. Web links open in the browser and other files (images,
  PDFs) in their default app; program and script files are never opened. **Alt+← / Alt+→** (or
  the mouse's back/forward buttons, or Search › Back / Forward) return through where links took you.
- **Lists** hang: wrapped lines of a bullet, numbered or task item line up under its text.
- **Word count** in the status bar for Markdown and plain text (and for the selection); hover
  for characters and reading time.
- **Focus mode** (`Ctrl+Alt+F`, View menu) fades every paragraph but the one you're in.
  **Typewriter mode** keeps the line you're typing in the middle of the window.
- **Formatting toolbar**: select text in Rendered mode, also in a table cell, for bold, italic,
  strikethrough, code, link and clear formatting. Link (`Ctrl+K`) asks for the address in a small box.
  Paste a web address over selected text to make it a link, and hover a link to open, edit or remove it.
  `Esc` hides the toolbar. Preferences › *Stay rendered while editing* turns this off.
- **Tables you edit in place**: in Rendered mode, click a cell and type; the table stays drawn.
  Tab / Shift+Tab, the arrows and Enter move between cells, Ctrl+Enter adds a row, and Shift+Enter starts a
  new line in the cell (Markdown writes it as `<br>`). Backspace twice in an empty row deletes it. The handles at
  the table's left and bottom edge belong to the row and column you're in: click one to add or delete,
  drag it to move (or Alt+Up / Down for rows, Alt+Shift+Left / Right for columns). The toolbar above
  the table aligns the column or shows the table's Markdown; Alt+T goes to it, and the arrow keys
  go on from there to the handles. Only what you edit changes in the file.
  Preferences › *Stay rendered while editing* turns this off.
- **Table editor**: in a Markdown table's source, Tab and Shift+Tab move between cells and line the
  columns up; Enter at the end of a row adds a row. Format › Table inserts a table and adds,
  deletes and aligns rows and columns.
- **YAML**: mistakes are underlined while you edit, with the reason and, where it can, a button that puts them right.
  *Tools › Check YAML* and *Fix YAML spacing* do the whole file, and *Tools › Convert* turns YAML into JSON and back.
- **Convert tables, CSV and JSON** (Tools › Convert, or right-click a table or CSV): in a note, the result takes the
  place of the highlighted text, or of the table or code block at the caret: a table, or a code block with the CSV or
  JSON. From other files it opens in a new tab. Commas, semicolons and tabs all work, a line break inside
  a cell is `<br>` in the table, and objects inside JSON objects become columns such as `address.city`.
- **Sort** (Tools › Sort): a window with levels, as in spreadsheets, for the rows of a table or CSV and the lists in
  JSON. The names in JSON objects can be sorted too, and comments move along.
- **JSON tools** (Tools menu): *Minify JSON*, and *Copy JSON path* (also in the right-click menu of JSON files).
- **Math**: `$E = mc^2$` inline, and `$$ … $$` (or a ```` ```math ```` block) on its own lines,
  drawn with KaTeX in Rendered mode, print, PDF and HTML export. While you edit a formula, its preview
  shows under it (or above it, for inline math) and follows your typing.
- **GitHub's extras**: coloured boxes (`> [!NOTE]`), `==highlight==` and `~strikethrough~`, in Rendered mode and every export.
- **Subscript and superscript**: `H~2~O` and `m^2^`. The `~` is subscript right after a letter, number or
  closing bracket, and strikethrough elsewhere.
- **HTML in notes**: simple tags (`<br>`, `<sub>`, `<kbd>`, `<mark>`, `<img width="200">` and so on) and
  blocks such as `<div align="center">` and `<details>` are drawn in Rendered mode. Scripts and styles never run.
- **Diagrams**: a ```` ```mermaid ```` code block is drawn as a flowchart, sequence diagram,
  Gantt chart and so on ([Mermaid](https://mermaid.js.org) syntax). Click it to edit the source; the
  drawing shows under it while you type, and keeps the last good one while the source has a mistake.
- **Paste with formatting**: in a Markdown note, text pasted from a web page, Word or Google Docs
  becomes Markdown (headings, bold, italic, links, lists, quotes, code, tables), and spreadsheet
  cells become a table. `Ctrl+Shift+V` pastes plain text; Preferences › Markdown turns it off.
- **Code blocks** in Rendered mode have a header: click the language to pick another (type to filter),
  and Copy puts the code on the clipboard without the fences.
- **Export as Word (.docx)** (File menu): headings, lists, task boxes, tables, links, code,
  local pictures and Mermaid diagrams (as pictures). Math goes in as its TeX text.

## Notepad++ extras

- **Macros** (Macro menu): Start recording (`Ctrl+Shift+R`), type and use editing keys, stop,
  then Play back (`Ctrl+Shift+Space`) or *Run a macro multiple times…* (a count, or until the
  end of the file). Save a recorded macro by name; saved ones appear in the Macro menu.
- **Compare two files** (File › Compare › With Another File…): pick an open tab or a file on
  disk. The comparison opens in its own tab, with the files side by side or, with **Inline**, in one text. It has
  − (faded) and + (bold) markers, line numbers for both files, and Previous / Next change buttons. File › Open Diff… takes any two files, and so does Diff View
  in the Vault list: `Ctrl+click` two files, then right-click.
- **System files**: when only an administrator may change a file, ForgePad offers to save it that way. Linux asks for
  your password (this needs polkit's `pkexec`), Windows for permission (UAC). On Linux, files only an administrator
  may read can be opened too. ForgePad keeps no drafts or versions of those, so it asks about unsaved changes when you
  close the window.

## Vault sync (SFTP)

**Preferences › Vault › Remote Vault** keeps the vault in step with a folder on your
own server over SSH, so every computer you use sees the same files. Any machine running
OpenSSH works: a Linux box, a NAS, a VPS. No cloud account is involved.

- **Login:** an OpenSSH private key (ed25519, ECDSA or RSA). Put its `.pub` half in
  `~/.ssh/authorized_keys` on the server. If the key has a passphrase, ForgePad asks once per
  session or keeps it in Windows Credential Manager / the Secret Service keyring.
- **Server identity:** the first connection shows the server's key fingerprint to trust.
  If it changes later, ForgePad stops and warns you.
- **When:** a minute after you save, when ForgePad starts or regains focus, every 15 minutes,
  hourly, daily or only by hand (Vault › Sync Now, or the status bar), plus when ForgePad closes.
- **How:** each computer remembers what it last agreed with the server. A file changed only
  here is sent; changed only on the server, it's downloaded (open tabs reload, or show the
  changes banner if you have unsaved edits); changed on both, **both copies are kept**, the
  server's as `name (from LAPTOP, 2026-12-17 21-40).md`. Nothing is overwritten.
- **Deletes** go to the server's trash (`.forgepad-sync/trash`) and to the other computers'
  Recycle Bin / Trash. **Vault › Remote Vault…** shows the server's files and its trash, opens a
  read-only copy, or restores a file.
- **Two computers open at once** is fine: a short lock stops them syncing at the same moment
  (it expires by itself if a computer dies mid-sync), and the status bar says
  "also open on DESKTOP" when another computer has ForgePad open.
- **Restore** in Remote Vault Sync downloads everything into a folder you pick (for a new
  computer, or after a disk failure) and offers to use it as the vault.
- Unsaved drafts (`.temp`) and each computer's `.forgepad/origins.json` never sync. Files over
  the size limit and patterns you leave out (`.git`, `node_modules`…) are skipped.

## Canvas

`.canvas` files are free-form boards in the open [JSON Canvas](https://jsoncanvas.org) format,
so they also open in Obsidian. Right-click in the Vault › **New Canvas…** (or File › New › Canvas…).

- Cards hold Markdown text, a vault file (Markdown shows rendered, images show the picture)
  or a web link. Groups are labelled boxes; moving a group moves the cards inside it.
- **+ Card** then drag on the board to draw a card at the size you want (a click gives the
  usual size; **+ Group** works the same when no cards are selected). Double-click a
  card to edit it (Esc to finish). Cards edit like Rendered mode: formatting stays, and the Markdown symbols show only on the line you're on.
- Drag a card's side dot onto another card for an arrow; it attaches to the side of the target
  nearest where you let go. Drag an arrowhead to move it to another card or side; click an arrow
  to select it, and its other end can be dragged too. Double-click an arrow to label it.
- Card and arrow colours use the six standard canvas colours, listed by name, or any hex colour.
- Drag the board or use the wheel to move around, Ctrl+wheel to zoom, **Fit** to see everything.
- Source mode shows the JSON. Undo, saving, version history, sync and secure folders work
  as for any file. The Outline lists the cards; click one to jump to it.

## Secure folders

Right-click in the Vault › **New Secure Folder…** (or **Make Folder Secure…** on an existing
folder). Everything in a secure folder is encrypted with [age](https://age-encryption.org),
on this computer and on the backup server: the files themselves, their unsaved copies in
`.temp` and their version history. A padlock marks secure folders, files and tabs, and the Vault lists secure items below a divider.

- The first secure folder asks for a passphrase. ForgePad makes a random key for the vault
  and stores it in `.forgepad/secure-key.age`, locked with that passphrase. Optionally the
  passphrase is remembered in Windows Credential Manager / the system keyring.
- Files keep their names; only the contents are encrypted. Moving a file into a secure
  folder encrypts it, moving it out decrypts it.
- Vault › Lock Secure Folders closes secure tabs and forgets the key until you unlock again.
- Without ForgePad, the standard `age` tool opens them:
  `age -d -o key.txt .forgepad/secure-key.age` (asks for the passphrase), then
  `age -d -i key.txt "Private/notes.md"`.
- **If the passphrase is lost, the files can't be recovered.**

## Getting a build

Every push to `main` builds ForgePad in GitHub Actions (Actions tab → latest run → Artifacts):
`forgepad.exe` for Windows, to test without installing and with its own settings, and an `.AppImage` for
Linux. Push a `v*` tag (for example `v0.12.0`) to publish a Release with the Windows installer
(`.msi`) and the `.AppImage`.

## Updates

ForgePad checks for a newer version at startup (turn it off in Preferences) and from
Help › Check for Updates. It reads `latest.json` from the latest GitHub Release, then
downloads, verifies the signature and installs the update.

- **Where updates come from:** `plugins.updater.endpoints` in `src-tauri/tauri.conf.json`.
  Change that URL to publish releases somewhere else (it must be publicly readable).
- **Signing:** releases are signed in CI with these repository secrets (Settings › Secrets
  and variables › Actions): `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
  and `TAURI_UPDATER_PUBKEY`. Make the key pair with
  `npx @tauri-apps/cli signer generate -w ~/.tauri/forgepad.key`. Without the secrets,
  builds still work but can't be offered as updates. Keep the private key safe: installed
  copies only accept updates signed with it.
- **Releasing:** bump the version in `package.json`, `src-tauri/Cargo.toml` and
  `src-tauri/tauri.conf.json` (0.12, 0.13, …), push, then push a tag such as `v0.13.0`.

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

The tests start a real debug build and use it like a person would (Linux, see
`tests/README.md`): `npm run test:app`. To send a change, see `CONTRIBUTING.md`.

## Where things live

| Path | What |
|---|---|
| `src/main.js` | Tabs, split view, files, menus, toolbar, shortcuts, outline, vault, hot exit, recovery |
| `src/storage.js` | Temp notes, each window's session file, and version history in the vault |
| `src/windows.js`, `src-tauri/src/multiwindow.rs` | Several windows: moving tabs, closed windows, which window has which file |
| `src/sidebyside.js`, `src/diffgutter.js` | Comparisons, side by side and inline |
| `src-tauri/src/encoding.rs` | Files that aren't UTF-8 |
| `src-tauri/src/elevated.rs` | Reading and saving files as administrator (polkit, UAC) |
| `src-tauri/src/tabdrag.rs` | The picture of a tab dragged out of its window (Linux) |
| `src/prefs.js` | Preferences and first-run dialogs |
| `src/help.md`, `src/help.js` | The text of Help › ForgePad Help, and its window and search |
| `src/spell.js` | Spell check (prose only) and the user's dictionary |
| `src/toolbar.js`, `src/icons.js` | The toolbar and Configure Toolbar; the icons of the toolbar and menus |
| `src/beautify.js` | Beautify: which formatter each language uses, and changing only what differs |
| `src/mistake.js` | The orange underline where a file has a mistake (from Beautify or the YAML check) |
| `src/yaml.js` | YAML: mistakes in plain words, fixing the spacing, and to and from JSON |
| `src/yamlcheck.js`, `src/yamlworker.js` | Checking a YAML file while it's edited, away from the window |
| `src/sametext.js` | When two texts count as the same: unsaved changes and comparisons |
| `src/brackets.js` | Closing brackets and quotes automatically |
| `src/colourcodes.js` | The squares beside colour codes in Source mode |
| `src/vaultcolours.js` | Colours of files and folders in the Vault list |
| `src/editor.js` | CodeMirror setup and the editor's colours |
| `src/search.js` | What searches look for: `\n`, `\t` and other codes |
| `src/searchwindow.js` | The window with Find, Replace and Filter |
| `src/filter.js` | Multi Filter: its rules, and fading or hiding lines in the editor |
| `src/livepreview.js` | Rendered (Typora-style) mode, and which pictures a note may show |
| `src/extended.js` | Highlight, one-tilde strikethrough, sub/superscript and `> [!NOTE]` boxes |
| `src/html.js` | HTML tags inside notes: which are drawn, and made safe |
| `src/footnotes.js` | Footnotes, for the editor's Markdown parser |
| `src/references.js` | Addresses kept apart from the text (`[label]: address`) for links and pictures |
| `src/minimap.js` | The minimap scrollbar |
| `src/languages.js` | File extension → language |
| `src/outline.js` | Headings and code symbols for the side panel |
| `src/print.js` | Print, PDF and HTML export |
| `src-tauri/src/jxl.rs` | JPEG XL pictures, decoded for the page (the `fpimg` address) |
| `src/frontmatter.js` | Properties at the top of a Markdown file |
| `src/float.js` | Dialogs in windows of their own, filled from the page that opened them |
| `src/dialog.js` | The frame of every dialog: title bar, dragging, close button, Help |
| `src/themes.js` | Theme and Markdown-style JSON loading |
| `src/canvas.js` | Canvas board (JSON Canvas) |
| `src/themepicker.js` | Theme list (Preferences › Theme): preview, apply, import, export |
| `src/notes.js`, `src/notesui.js`, `src/wiki.js` | Wiki links, backlinks, tags, templates, daily notes, quick switcher |
| `src/links.js` | Following Markdown links to files and headings, Back / Forward |
| `src/mathdiag.js` | KaTeX math and Mermaid diagrams (loaded on first use) |
| `src/tableedit.js` | Editing tables in place in Rendered mode |
| `src/lists.js` | Tab, Shift+Tab and Backspace in lists |
| `src/format.js`, `src/formatbar.js` | Bold, italic, links and so on for selected text; the toolbar and link box in Rendered mode |
| `src/hidelines.js` | Hiding comments and empty lines |
| `src/csv.js`, `src/json.js` | Markdown tables, CSV and JSON to each other; minify, sort keys and path of JSON |
| `src/sortrows.js`, `src/sortwindow.js` | Sorting the rows of a table or CSV; the sort window |
| `src/table.js`, `src/focus.js` | Table editor; focus and typewriter modes |
| `src/docx.js` | Word export |
| `src/macro.js` | Macro recording and playback |
| `src/cardeditor.js` | The live-preview editor inside canvas cards |
| `src/backup.js` | Sync settings, schedule, status, Server files, Restore |
| `src-tauri/src/lib.rs` | Rust side: file I/O, gzip versions, print, vault listing |
| `src-tauri/src/backup.rs`, `sync.rs` | SFTP connection (russh), two-way sync, keychain passphrase |
| `src-tauri/src/secure.rs`, `src/secure.js` | Secure folders (age encryption) |
| `tests/app`, `tests/run.mjs` | App tests on a debug build (`npm run test:app`) |

Settings, themes and `markdown-style.json` live in the settings folder:
`%APPDATA%\ca.forgepad.app\` on Windows, `~/.config/ca.forgepad.app/` on Linux (settings from the ForgeNotes days are copied over on first start).
Temp notes and a session file for each window are in `<vault>/.temp`; versions in `<vault>/.versionhistory`.

Spell check has its own dictionaries for English (Canada, UK and US). Pick one in Preferences › Writing.
Other languages use the system's checker: on Linux install the language's Hunspell dictionary; on
Windows add the language under Settings › Time & language › Language & region.

## License

The anvil in the app icon is Asmordean's own forge logo; the "FP" lettering was added for ForgePad.

MIT, see [LICENSE](LICENSE). Third-party packages and their licenses are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) (regenerate with
`python3 tools/third_party_notices.py`).
