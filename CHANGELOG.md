# Changelog

Changes to ForgePad, newest first. Work in progress is listed under **Unreleased**.

## Unreleased

## 1.7.0 (2026-12-29)

### Added

- **Dialogs are windows of their own**: Search, Help, Preferences and the others can be dragged off the text and to
  another screen. Search, Sort, Help and Preferences come back where you left them, except on Wayland, where the desktop
  decides. Preferences › General can put them back inside ForgePad's window.
- **Multi Filter** (Search menu): filters that keep (+) or remove (−) lines, each with plain text or a regular expression.
  The other lines are faded and crossed out, or hidden, and the file itself doesn't change. The lines that stay
  can go to a new tab, or Apply Filters deletes the rest. Filters can be saved under a name to use them again.
  Hidden lines can't be edited, replaced or copied by accident, and a bar says how many lines are showing.
- The search window says how many matches there are and which one you're at.
- **Hide comments and empty lines** (View menu): shows only the settings of a config file, or only the code of a
  script, in any file type with comments. The file isn't changed: what's hidden stays in it, also when you edit or
  delete the lines around it. Copying leaves the hidden lines out.
- **Tools menu**, between Format and Language. Tools › Convert has the table and CSV conversions, which are also
  still in Format › Table.
- **Mistakes in YAML files are marked while you edit**, with what's wrong in plain words and, where there's a way to
  put it right, a button that does it: lines that aren't lined up, tabs, a missing space after `:` or `-`, text that
  needs quotes, and names used twice. The status bar counts them; click it to go to the next one. Tools › Check YAML
  checks the file, and **Tools › Fix YAML spacing** corrects the spacing in all of it.
- **Tools › Convert turns YAML into JSON and JSON into YAML**: a file in a new tab, and the
  highlighted text or code block of a note where it is.
- **JSON to a table or CSV, and back** (Tools › Convert). A list of objects gives a row for each, and objects inside
  them become columns such as `address.city`. Tables and CSV also convert to JSON, from the right-click menu too.
- **Sort** (Tools › Sort): a window as in spreadsheets, with levels, for the rows of a Markdown table or CSV and for
  the lists in JSON. It can also put the names in JSON objects in order. Numbers and prices sort by size, and
  comments in a settings file move with what they're about.
- **Minify JSON** (Tools menu) takes the blank space and comments out of JSON.
- **Copy JSON path** (Tools menu, or a right-click in a JSON file) copies where a value is, such as
  `$.servers[0].name`.
- **Convert line endings.** Format › Line endings, or a click on CRLF or LF in the status bar, switches a file
  between Windows (CRLF) and Linux and macOS (LF). A script edited on Windows often won't run on Linux until
  it has LF. The file changes when you save it. A file that has both kinds shows **Mixed**.

### Changed

- **Find and Replace are in a window**, with a tab each, instead of a panel at the bottom. It moves off a match it
  would cover, and keeps what you typed when you go to another file. *Extended* is its `\n` button, as in Find in Files.
- Converting in a Markdown note now happens in the note: a table becomes a code block with the CSV or JSON, where it
  used to open in a new tab. Undo brings the table back.
- Converting CSV with the caret in a code block converts the whole block, also when it has empty lines.
- When there's nothing to convert at the caret, a message says what to highlight. It was easy to miss in the status bar.

### Fixed

- If only a file's line endings were changed by another program, ForgePad put the old ones back at the next save.

## 1.6.4 (2026-12-28)

### Added

- **Tables and CSV.** Format › Table, or a right-click on a table or CSV, converts the Markdown table at the caret
  to CSV in a new tab, and CSV to a Markdown table: selected lines in a note are replaced by the table, and a
  `.csv` file gives one in a new tab. Commas, semicolons and tabs are recognized.
- **ForgePad Help** (Help menu, `F1`): what's special about ForgePad and how to use it, with a search. It works
  offline, and you can keep working in your note while it's open.
- **Comparisons side by side.** Diff View, File › Open Diff… and both kinds of Compare show the two texts beside
  each other, with the lines level and scrolling together. The arrow at a change puts the text on the left back.
  **Inline** in the bar above goes back to one text with the changes in it, and your choice is remembered.
- **The status bar shows a file's encoding.** Click it to save the file in another one: UTF-8, UTF-8 with a BOM,
  UTF-16 or Windows-1252.
- **Search and replace line breaks, tabs and other control characters**, like Notepad++'s Extended mode. Turn on
  *extended* in the search panel (`Ctrl+F`, `Ctrl+H`), or the `\n` button in Find in Files, and use `\n` or `\r\n`
  for a line break, `\t` for a tab, `\\` for a backslash, and `\x41` or `\u0041` for any character. `\n` and `\r\n`
  find every line break, whatever the file uses, and the file keeps its own.
- Regular expressions know `\R` (any line break) and `\r\n`, and a replacement in Find in Files can have `\n` and `\t`.

### Changed

- When two files are compared, the first one is now the original: its lines are marked − and the second one's +.
  Before, it was the other way round.
- Without *extended*, the search panel looks for exactly what you type. It used to turn `\n`, `\t` and `\\` into
  other characters without saying so, so a path such as `C:\new` wasn't found.

### Fixed

- **Files that aren't UTF-8 are no longer damaged.** In older Windows files, letters such as é and curly quotes
  were shown as � and saved that way, also by Replace all in Find in Files. They now show as they should, and
  the file keeps its encoding when it's saved. If you add a character that the encoding doesn't have, ForgePad
  offers to save the file as UTF-8.
- UTF-16 text files open as text instead of in the hex view, and Find in Files searches them.
- Regular expressions in Find in Files can match across lines. The list left those matches out, though Replace all
  changed them.

## 1.6.3 (2026-12-28)

### Added

- **Saving system files.** When you may not change a file, such as one in `/etc`, ForgePad offers to save it as
  administrator: Linux asks for your password, Windows for permission. On Linux, files you may not even read can be
  opened that way too; no copy of their text is kept in the vault.
- **Diff View**: pick two files in the Vault list with `Ctrl+click` (or a row of them with `Shift+click`), then
  right-click them.
- **File › Open Diff…** compares any two files.
- **Open in Split View** in the right-click menu of files in the Vault list.

### Changed

- **Split view has tabs in both panes.** Drag a tab to the other pane to move it there, or to the right side of
  the note to split the view. Files dragged from the Vault list open in the pane you drop them on. Menus,
  shortcuts, the outline and the status bar are for the pane you're using, and the split comes back at the
  next start.
- In split view, dragging a tab onto a pane no longer opens a new window. Drag it out of the window for that.
- **Markdown in split view** (Preferences › General): the rendered side is on the right or on the left. This replaces
  “Split view shows the other display mode”.
- The app icon has some depth: shadows, and highlights on the hammer.

### Fixed

- Comparisons of Markdown files are shown as source, so the buttons beside a change are no longer cut off.
- A file you may change in a folder you may not can be saved.

### Security

- Linux: another program on your computer could cut ForgePad off from D-Bus, which it uses to read saved passphrases
  and to open files in the window that's already open (RUSTSEC-2026-0724, fixed by updating `zbus`).
- A comparison with a file from a secure folder no longer leaves its text unencrypted among the vault's drafts.

## 1.6.2 (2026-12-26)

### Added

- **Beautify** (Format menu, `Shift+Alt+F`) lays a file out again: JavaScript, TypeScript, JSON, HTML, CSS, SCSS,
  Less, Vue, XML, YAML, PHP, SQL and Markdown. The file keeps its own indentation, and one Undo takes it back. A
  file with a mistake in it isn't changed: the caret goes to the mistake, which is underlined in orange with what's
  wrong beside it. It can be a toolbar button too.

### Changed

- **A new app icon**: a page and a hammer.

## 1.6.1 (2026-12-25)

### Added

- **A Vault menu**, between Macro and Settings: Change Vault Folder, Refresh, Remote Vault, Sync Now, Version
  History and Lock Secure Folders.
- **A mark for unsaved changes** in the bottom left corner of a tab. It's dim until the file has some, then takes
  the colour of the tab's highlight.

### Changed

- **A shorter File menu.** New canvases, notes from a template, the daily note and templates are under **New…**,
  the export formats under **Export…**, and the two comparisons under **Compare…**.
- **Blank space and empty lines at the end of a file no longer count as a change**: they don't mark a file as
  unsaved, and comparisons leave them out. Save still writes them.
- The less common languages are under **Other…** in the Language menu.
- Open Note by Name (`Ctrl+Shift+O`), Close Tab (`Ctrl+W`), Close Other Tabs, Close Window (`Ctrl+Shift+W`) and
  Recently Closed Windows are no longer in the File menu. They are in the command palette (`Ctrl+Shift+P`) and can
  be toolbar buttons. The list of open files is gone from the menu; the command palette has it too.
- **Starting ForgePad again opens a new, empty window.** Before, it only brought the open one to the front. Files
  opened from the file manager still go to a window that's already open.

### Fixed

- The icons at the top right of a note no longer cover the first line of its source.

## 1.6.0 (2026-12-25)

### Added

- **More than one window** (#45). **Open in New Window** in a tab's right-click menu moves the file to a
  window of its own, with its unsaved text and undo history. So does dragging the tab away from the tab
  bar; dropped on another ForgePad window, it moves there. On Linux, a small picture of the file follows
  the pointer while you drag. **Move to Window** in the same menu does it without dragging. File › New Window
  (`Ctrl+Shift+N`) opens an empty one, and `Ctrl+Shift+W` closes one.
- **File › Recently closed windows** brings back a closed window with all its files. Windows closed with
  unsaved text stay in the list until you reopen them or clear it.
- **Every window comes back at the next start** with its files. Preferences › General › *Restore previous
  windows on launch* turns that off.
- **Read-only copies.** Opening a file that another window has open asks whether to go to that window or
  to open a read-only copy, which follows what is saved there and can be saved under another name.
- **A toolbar you can arrange.** Right-click it, or use Settings › Configure Toolbar…, to add, remove and
  reorder buttons. Nearly every menu command can be on it, and the menus show the same icons.
- **Spell check with English dictionaries of its own** (Canada, UK and US), so nothing has to be installed.
  Misspelled words get a wavy line, and a right-click on one gives suggestions.
- **Your own dictionary**: *Add to Dictionary* in that menu, or Edit › Add Word to Dictionary. Preferences ›
  Writing › *Edit words…* shows the list.
- **Subscript and superscript**: `H~2~O` and `m^2^`, in Rendered mode, print, PDF, HTML and Word, with
  buttons on the toolbar over selected text. `~text~` after a space is still strikethrough, as on GitHub.
- **Colours in the Vault list**: right-click a file or folder › Colour. The six colours are the theme's
  (`vaultColor1` to `vaultColor6` in its JSON). Remote Sync takes your choices along.
- **Colour codes show their colour** in Source mode: a small square beside the line number for codes such as
  `#1b6ac9`. Click it for a larger swatch, with red, green and blue sliders that change the code.
- **Preferences › General › *Close brackets and quotes automatically***, to turn that off.

### Changed

- **The Source / Rendered switch is an icon inside the note**, at its top right, and only Markdown files
  have it. In split view each side has its own, and the extra bar above the second side is gone.
- **Split view shows the other display mode**: a note you see rendered opens as source beside it, and the
  other way round. Preferences › General turns that off.
- **Large vaults are faster.** Opening or typing in a note that thousands of others link to no longer
  stops ForgePad for a moment, and neither does folding folders in the Vault panel.
- **A file too big for the minimap opens without it**, instead of keeping you waiting. Turning the minimap on
  for that file asks first.
- Settings changed in one window apply in the others straight away. The zoom and the side panel are each
  window's own.
- A file opened from the file manager goes to the window that has it open, or to the one used last.
- File › Exit closes every window.

### Fixed

- Files with one very long line, such as an SVG with a picture inside, no longer freeze ForgePad when the
  minimap and word wrap are on.
- A picture dropped from the file manager becomes a link only on the text of a Markdown note. Dropped on the
  tabs, the toolbar or anywhere else, it opens.
- Files dropped on a screen with scaling (Linux) land where you drop them.
- Tab on a numbered list item starts the new level at 1.
- In a list, Backspace on an empty item leaves the caret where the number or bullet was, so a new bullet
  typed there stays on the same level.
- Changing the vault takes the unsaved text of open tabs along to the new vault. Before, a restart could
  leave those tabs out, with their text still in the old vault's `.temp` folder.

## 1.5.7 (2026-12-23)

### Added

- **Ctrl+mouse wheel zooms**, as in a browser. A double-click on the percentage in the status bar goes
  back to 100%.
- **Preferences › General**, with the **default text file type**: new files start as, and are saved as,
  Markdown, plain text or an extension of your own. The recent file limit has moved there.

### Changed

- The status bar shows what's selected as `(Selected: 29)` characters, or for a block selection
  `(Selected: 10:12:120)`: lines, columns and characters.
- The status bar's texts keep their places as their values change. “Source mode” is gone from it (the
  toolbar shows the mode), and “unsaved kept between sessions” is now just “unsaved”.

### Fixed

- With word wrap on, a block selection over a wrapped line no longer takes in the whole line. It covers
  the columns the line would have without wrapping.

## 1.5.6 (2026-12-23)

### Added

- **Pictures from the web in Word exports**, when the note shows its web pictures. ForgePad downloads
  them for the export. Otherwise their description goes in, as before.
- **Links pasted from web pages are complete**: a link such as `/wiki/Markdown` gets the address of the
  page it was copied from. Works when the browser puts that address on the clipboard.

### Fixed

- Word exports: code inside a list item or a quote lines up with the text around it, and a list item
  that starts with code keeps its number or bullet.

## 1.5.5 (2026-12-23)

### Added

- **JPEG XL pictures** (`.jxl`) show in Rendered mode, tables, canvas cards, print and PDF, and can
  be pasted or dropped into a note like other pictures. ForgePad decodes them itself, so they look
  the same on Windows and Linux whatever the system's web view supports. HTML exports get a JPEG
  copy in a folder beside the page (`note_files/cat.jpg`), and Word exports put them in as JPEG.
- **Drag a block selection to move it**: press inside the block and drag. Spaces fill the place it
  leaves. On blank space it takes that space, and on text the text moves right to make room. Ctrl
  copies it instead, and Escape cancels.

### Changed

- **Block selections go exactly where the mouse goes**, past the ends of lines too. The empty part is
  copied as spaces, and the whole block is filled in. In block selection mode, a click past the end of
  a line puts the caret there.
- **A copied block pastes as a block** where the caret is, one row on each line from there down. Short
  lines are padded and lines are added at the end of the file if needed. In block selection mode any
  text of several lines pastes this way.

### Fixed

- PDFs exported on Windows no longer have dark margins, whatever the theme.
- Block selections on lines with tabs cover the columns you see.
- Copy and Cut in the Edit menu and toolbar take the whole block, not only one of its lines.
- Backspace and Delete on a block no longer take a character from lines that end before it.

## 1.5.4 (2026-12-21)

### Added

- **Footnotes**: `[^1]` in the text and `[^1]: what it says` anywhere in the note. They are
  numbered in the order they're used. In Rendered mode, hover a number to read its footnote or
  Ctrl+click to go there, and ↩ goes back. Print, PDF and HTML list them at the end, and Word gets
  real footnotes.
- **HTML tags in Rendered mode**, tables and canvas cards: `<br>`, `<sub>`, `<sup>`, `<kbd>`, `<mark>`,
  `<u>`, `<small>`, `<b>`, `<i>`, `<s>`, links, and pictures with a size (`<img src="cat.png" width="200">`).
  Whole blocks such as `<div align="center">` and `<details>` are drawn too; click one to edit its
  source. Scripts, styles, forms and embedded pages are never run and stay as text. Word exports
  have them too, where they were left out before: underlines, centring, pictures at their size.
- **Coloured boxes** as on GitHub: a quote that starts with `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or
  `[!CAUTION]` on a line of its own.
- **Highlight** with `==text==`, and strikethrough with one tilde (`~text~`) as well as two.
- Pictures written in the other standard Markdown ways show in Rendered mode, tables, canvas cards,
  print and exports: with a title (shown on hover), by reference (`![alt][label]`, `![label][]`),
  and inside a link (Ctrl+click follows it).
- `/images/cat.png` finds a picture from the top of the vault, when it isn't a file's full path.

### Changed

- **Export as PDF** asks where to save and writes the file, instead of opening the print window. It uses
  the paper, margins and text size from Preferences › Printing (#49).
- Code blocks have their language above them in print, PDF, HTML and Word, as in Rendered mode.
- Print and PDF leave out any dialog, menu or message that's open over the note.
- Numbered lists count up from their first number in Rendered mode, as they do in print, whatever the
  other items are typed as (1, 1, 1 shows as 1, 2, 3).
- In Rendered mode, a backslash that escapes a character is hidden, `&copy;` and the like show as
  their character, `<https://…>` shows without its brackets, and quotes inside quotes have a bar for
  each level.

### Fixed

- Typing in a very long numbered list is no longer slow in Rendered mode.
- The minimap no longer disappears on Windows after pasting more than about 120,000 lines at once.
- Text in square brackets that isn't a link keeps its brackets in Rendered mode: `list[0]` was shown
  as "list0".
- Pictures in a folder above the note (`../images/cat.png`), and those with spaces or brackets in
  their name, are found.
- Pictures from your files show when printing, in PDFs, in Word exports and on canvas cards. HTML
  exports saved in another folder still find them.
- Column alignment in tables is kept in print, PDF and HTML export.
- Links to headings with accented or non-Latin letters work in exported HTML.
- Code blocks inside a quote show their language and no longer show the quote's `>` marks.
- Bold and code inside a link's text show without their symbols in Rendered mode.
- Numbered lists that don't start at 1 keep their first number in Word exports.
- Ctrl+click on an address without `https://`, such as www.example.com, opens it in the browser.

## 1.5.3 (2026-12-21)

### Added

- **Open containing folder** in a tab's right-click menu shows the file in Explorer or the file
  manager (#40).

### Fixed

- The dot marking a tab as changed goes away when undo (or any other edit) brings the text back
  to what was saved (#39).
- On Windows, tabs can be dragged to reorder them, as on Linux. The tab follows the
  mouse while the others make room, with a marked gap where it will land. The strip scrolls when
  you reach its end, and Esc puts the tab back (#41).
- Selected text is highlighted where the text is. Across a wrapped line, each row is covered from
  its first selected character to its last, instead of running out to the edges: in a code block
  the highlight no longer spills into the block's padding, and in Rendered mode it no longer
  reaches past the note's column. A selection that goes on to the next line shows a small block
  at the line's end, and a table in a selection is highlighted, not the whole width (#42).

## 1.5.2 (2026-12-21)

Everything below was built on main as 1.6.0 to 1.9.0 and is released together as 1.5.2.

### Part 1.9 (built as 1.9.0 during development)

#### Changed

- The side panel button shows which way it goes: a ‹ on its left while the panel is open,
  a › on its right when it's folded.

#### Fixed

- Opening a file from Explorer or a file manager while ForgePad is running opens it as a tab in
  the window that's already open and brings it to the front, instead of starting another
  window with the last session. A file that's already open just becomes the current tab (#38).
- New tabs are named with the lowest free number: closing "new 2" and "new 3" makes the next
  ones "new 2" and "new 3" again, and closing the only "new 1" gives a fresh "new 1" (#44).

### Part 1.8 (built as 1.8.0 during development)

#### Changed

- The Settings menu no longer lists Theme…, Templates… and Remote Vault Sync…: they are in
  Preferences. "Remote Sync: on/off" opens Preferences › Vault › Remote Vault.
- The side panel button moved from the toolbar to the end of the panel's own tab row. It folds
  the panel down to the width of the button with a short animation, and opens it again.
- In its old toolbar place, the same icon turned around shows or hides the minimap.

### Part 1.7 (built as 1.7.0 during development)

#### Changed

- **Preferences, second round.** Categories are now Appearance (with a **Theme** page under
  it), Markdown, Pictures, Templates, Writing, Printing, Vault and Updates.
  - Appearance: interface **Size** (pt; scales the menus, toolbar, side panel, tabs and status
    bar), **Spacing** (pt between lines, replaces Text line spacing), **Left panel spacing**
    (pt, replaces Outline and Vault spacing), **Recent file limit** (default 10), plus the
    Stay rendered and Highlight-after-link check boxes. Old spacing settings are converted.
  - Theme: the theme list and its New / Edit / Import / Export / Folder / Markdown buttons.
    Picking one previews it; Cancel, Esc or the X put the old one back.
  - Markdown (was Rendered Markdown, no tabs): **Default Markdown display mode** (Rendered or
    Source; new notes now open Rendered by default), text size in pt, maximum line width as a
    number box, full width, and pasting as Markdown.
  - Pictures: "Answers kept" is now **Permission cache**, without the count message.
  - Templates (was Notes): the template list and buttons, with the daily note template below.
  - Writing: **Automatic spell check** and **Dictionary**.
  - Printing (new): paper size, margins and text size, used by Print and Export as PDF.
  - Vault: the folder and version history together, and a **Remote Vault** tab with all the
    sync settings. The Remote Vault Sync category is gone.
  - Updates shows the current version first.
- The server's files moved from the sync settings' Server files button to **File › Remote Vault…**.

### Part 1.6 (built as 1.6.0 during development)

#### Changed

- **Preferences** is laid out like KDE's (Kate's) settings window: a search box and a list of
  categories on the left, the chosen page on the right with tabs where it has several parts
  (Appearance: General / Spacing; Rendered Markdown: Text / Behaviour; Writing: Spelling /
  Pasting; Vault: Folder / Version history), labels on the left of their settings, and Help,
  OK, Apply and Cancel at the bottom. Changes now wait for Apply or OK; Cancel, Esc or the X
  drop them. Searching shows only the categories with a matching setting (help texts count),
  opens the tab it's on and marks it. Preferences reopens on the last page you used. Notes has
  a Templates… button.

## 1.5.1 (2026-12-20)

### Fixed

- The minimap no longer changes while scrolling, its position box keeps one height, and dragging
  it no longer jumps. Like VS Code's, the minimap now draws each line as the rows it wraps to,
  worked out from its text as it shows on screen (in Rendered mode a link's text without its
  address, no # or ** symbols, headings and tables at their own height), so it only changes when
  the text or the window's width does. The box is the screen's height and starts on the first
  line on screen. (#37)
- In Rendered mode, the note no longer jumps when a table scrolls into view: off screen, a table
  counted as one line until it was drawn. (#37)

## 1.5.0 (2026-12-20)

### Added

- Themes set the colour of the minimap's box showing which part of the note is on screen
  (`minimapPosition`). Theme files without it get one worked out from their own colours.
- **Paste as image** in the right-click menu of a Markdown note, when the clipboard holds a
  picture, a picture file or the web address of a picture (only the types ForgePad shows: PNG,
  JPEG, GIF, WebP, SVG, BMP and AVIF). A picture is saved in the note's assets folder, a picture
  file is copied there, and a web address is linked; pasting a web picture counts as an answer to
  load it.
- Pictures from the web: until a note has an answer, a box where each picture would be says
  where it comes from and asks whether to load the note's web pictures, and the answer is kept
  for that note. Preferences › Pictures from the web chooses Always load them, Ask for each note
  or Don’t load them. Preferences › Pictures shows how many notes have an answer, like a
  browser's site data: Manage… lists them to remove some, and Clear… (after asking) removes
  them all so every note asks again. Pictures not loaded show as a small placeholder that loads when clicked. Printing
  follows the same answer; an HTML export keeps the addresses without loading them.
- Pictures from outside the vault (such as `../Pictures/cat.png`) are asked about the same way,
  because files outside the vault aren’t tracked and the picture breaks if they move. Pictures
  beside a note that is itself outside the vault show as before. This covers canvas cards too.

### Changed

- Typing in a long note is much quicker with the minimap on: it now works out only the part it
  shows, so how long the note is no longer matters to it. On a 27,000-line note a key took about
  55 ms in Source mode and 60 ms in Rendered mode; now both take about 17 ms, the same as with the
  minimap off.
- Rendered mode does less work for each key on long notes.
- The minimap's position box is a little easier to see in the built-in themes.
- The list of languages for a code block looks like the app's other menus.
- “Load images from the internet automatically” in Preferences is now the Pictures from the web
  choice. If it was on, notes now ask; if it was off, web pictures still wait for a click.

### Fixed

- On Windows, Ctrl+Shift+V and Edit › Paste no longer ask whether ForgePad may see the clipboard. (#34)
- The window's title bar follows the theme: dark with a dark theme, light with a light one,
  whatever the system theme is. (#35)
- A link pasted from a web page with only part of an address (such as `/wiki/Markdown`) keeps its
  text but not the link, which would have pointed at a file on this computer.
- A few messages used straight apostrophes among curly ones.
- Turning the minimap off left some of its mouse listeners behind.
- The minimap's position box drifted away from the lines on screen the further down a note you
  went, when lines wrapped or were taller than others (headings, tables, pictures). It now
  covers exactly the lines on screen, and clicking or dragging in the minimap goes to the lines
  under the pointer.

### Development

- The app tests are in the repository (`tests/`, `npm run test:app`), with a guide for
  contributors (`CONTRIBUTING.md`). Every pull request is checked for known security problems in
  the packages, and runs the Rust and app tests.
- The minimap is ForgePad's own code now, adapted from `@replit/codemirror-minimap` (credited in
  `THIRD-PARTY-NOTICES.md`), which is no longer a dependency.

### Security

- Opening a note no longer shows pictures from outside the vault, or tells a website the note
  was opened, without asking first (see Added).
- The HTML cleaner used for printing, export and diagrams (DOMPurify) is updated to 3.5.2, and
  markdown-it to 15.1.1.

## 1.4.7 (2026-12-20)

### Added

- Pasting into a Markdown note keeps the formatting: text from a web page, Word or Google Docs
  becomes Markdown headings, bold and italic, links, lists, quotes, code and tables, and cells
  copied from a spreadsheet become a table. Text from code editors and terminals, and anything
  without formatting, goes in as it is, and so does any paste into code. Ctrl+Shift+V
  (Edit › Paste as plain text) always pastes plain text, and Preferences › Writing turns the
  conversion off. (#25)

### Fixed

- Pasting from Word or Excel no longer saves a picture of the copied text instead of the text.

## 1.4.6 (2026-12-20)

### Added

- Code blocks in Rendered mode have a header with their language and a Copy button. Click the
  language to pick another from a list you can type to filter. (#25)
- While you edit math or a Mermaid diagram in Rendered mode, a preview shows under the source and
  follows your typing. A diagram keeps its last good drawing while the source has a mistake. Inline
  `$…$` math shows a small preview above it. (#25)

## 1.4.5 (2026-12-20)

### Added

- Selecting text in Rendered mode shows a small toolbar: bold, italic, strikethrough, code, link and
  clear formatting. It works in table cells too. (#25)
- A box to make or edit a link, from the toolbar or with Ctrl+K. Hovering a link also offers Edit and
  Remove. Pasting a web address over selected text makes it a link. (#25)
- Ctrl+Shift+X for strikethrough.

### Changed

- In Rendered mode, Ctrl+B, Ctrl+I and Ctrl+` follow the formatting already there: part of a bold text
  can be made normal, and bold next to bold becomes one. Symbols no longer pile up.
- In Rendered mode, Markdown symbols show only for the bold text, link, code or other markup the
  caret is in, not for the whole line. Bullets, task boxes and quotes stay drawn while you type in
  them, and pictures stay visible while you edit their link. Text no longer moves while you click or
  drag to select. Preferences › *Stay rendered while editing* turns this off. (#25)
- In Rendered mode, Tab puts a list item under the one above it and Shift+Tab moves it back out, one
  level at a time. Its sub-items go along and numbers stay in order. Tab no longer adds spaces that
  change nothing or turn the item into plain text.
- A picture that can't be found shows the address from the note, such as `[image not found: cat.png]`,
  instead of a long internal one. Hover it to see where ForgePad looked.
- Shift+Enter in a table cell starts a new line in that cell, where it used to go up a row. Markdown
  keeps a row on one line, so the file gets a `<br>`; in Rendered mode, tables now show that as a line
  break.
- Up and Down keep the caret's place across the line when they go to another table cell, or in or out of
  a table. It used to jump to the start or end of the cell.
- Backspace in an empty table row offers to delete the row, and a second press does it. Holding Backspace
  to clear text never deletes a row.
- Alt+T in a table cell goes to the table's toolbar and handles. Alt+F10 still works, unless another
  program uses it.

### Fixed

- On Windows, F5, Ctrl+R, Ctrl+P, F12 and the browser's other keys no longer reload the window, print
  the page or open the browser's own tools. ForgePad's own shortcuts, such as Ctrl+F, still work.
- On Windows, the right-click menu no longer starts with Emoji. Preferences › Writing › *Show Emoji in
  the right-click menu* brings it back, and Win+. opens the emoji picker either way.
- Up and Down from inline code in a table cell no longer go to the start or end of that cell first.
- Pictures in tables are found from the note's folder, also when you're not editing their cell.
- Web pictures in tables wait for a click when *Load images from the internet automatically* is off.
- On Windows, pictures on your own computer no longer wait for a click when that is off.
- The *Navigate* button on a link in a table cell no longer breaks over two lines.

## 1.4.4 (2026-12-20)

### Added

- Tables are edited in place in Rendered mode: click a cell and type, and the table stays drawn.
  Tab, the arrows and Enter move between cells, and Ctrl+Enter adds a row. A small toolbar above the
  table aligns the column and has a button to edit the table's Markdown. Preferences › *Stay rendered
  while editing* turns this off. (#25)
- Handles at the left and bottom edge of the table belong to the row and column you're in. Click one
  to add or delete a row or column, or drag it to move that row or column. Alt+Up / Alt+Down also
  moves the row and Alt+Shift+Left / Right the column. (#25)

### Changed

- Links and code in rendered tables have the same colours as in the rest of the note.

## 1.4.3 (2026-12-20)

### Added

- Templates can say where their notes go, with `folder:` and `filename:` lines at the top. Missing
  folders are made. The bar shows where new notes will be saved, or what's wrong, and a template
  with a mistake in those lines isn't saved.

### Changed

- Daily notes go into year and month folders, such as `Journal/2026/12/2026-12-20.md`. The folder
  and name are now set at the top of the daily note template instead of in Preferences. Notes
  you already have stay where they are and are still found.
- The ready-made Meeting and Client note templates also set where their notes go. If you already
  have the ready-made templates, ForgePad asks once whether to update them or keep your version.
- New vaults use `Journal` for daily notes instead of `Daily`.

### Fixed

- A picture that can't be found no longer has its link in the note overwritten with the text
  “[image: …]” in Rendered mode. Clicking a web picture to load it no longer deletes its link. (#27)
- Properties at the top of a note (`key: value` lines between `---` lines) no longer show as a
  heading, in the editor or the Outline, and are left out when printing and exporting.
- A link to a day without a note, such as tomorrow, makes a proper daily note instead of a blank one.

### Security

- Notes made from templates and links can't be written outside the vault, even through a link
  (symlink) inside it.

## 1.4.2 (2026-12-20)

### Added

- Canvas: drag an arrowhead to move it to another card or another side. The other end of a selected
  arrow can be dragged too.

### Changed

- The Help button in dialogs opens a panel to the right of the dialog, which moves with it, instead
  of adding text between the settings.
- Canvas arrows look cleaner: heads have one size and no pale border, and a selected arrow glows
  instead of turning into thick dashes.

### Fixed

- Copies built from source, which can't install updates, say so instead of offering one that fails
  with “Invalid encoding in minisign data”. Released versions were not affected.
- The tab strip's scroll bar also shows while a canvas is open. The canvas buttons sit slightly
  lower to leave room for it.
- Double-clicking an empty part of a canvas no longer adds a card. Use **+ Card**.

## 1.4.1 (2026-12-20)

### Added

- Dialogs can be moved by their title bar and have a close button (X) in the upper right.
- A coloured bar under the tabs tells you when you're editing a template, a theme or the Markdown
  appearance file. Themes set its colour with the new `alertBackground`, which is added to
  existing theme files automatically.
- Templates can be imported from Markdown, text and canvas files.

### Changed

- Settings › Templates… is simpler. The first time, it offers the ready-made templates or an
  empty start. After that, clicking a template opens it; New, Import, Rename, Delete and Help
  are above the list.
- The Theme and Remote Vault Sync windows also have their buttons at the top, and their help
  text, like the one in Preferences, is behind a Help button.
- Shorter button names in dialogs.

### Fixed

- On Linux, the help text for buttons and other controls appears when the pointer rests on them,
  without having to move it again.

## 1.4.0 (2026-12-20)

### Added

- Links in rendered tables can be followed: hover for Navigate, or Ctrl+click. A plain
  click still edits the table. (#22)
- The mouse wheel scrolls the tab strip. (#21)

### Fixed

- Selected text is now visible in code blocks, quotes and inline code in Rendered mode. (#23)
- Following a link, search hit or template to a tab that is already open scrolls to the
  right place instead of jumping back to the old position. (#24)
- A newly opened file starts at the top instead of where the last tab was scrolled, and
  Back returns to the latest scroll position when the caret hasn't moved. (#24)
- On Linux, the tab strip's scroll bar sits below the tabs instead of covering them. (#21)
