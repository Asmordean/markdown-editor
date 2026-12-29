<!--
The text of Help › ForgePad Help (F1), shown and searched by help.js.

"# " starts a group in the list on the left, "## " a page. Link to a page with [its title](#its-title).
An "also:" comment under a page's title has words people may search for that the page doesn't use.
For people who know their way around editors: leave out what works as it does everywhere.
-->

# Basics

## Unsaved work

<!-- also: hot exit, autosave, auto save, draft, crash, lost, temporary notes, backup, session -->

Close ForgePad whenever you like. Unsaved and untitled tabs are kept in the vault's `.temp` folder and come back at the next start.

If you closed with unsaved edits to an existing file, it reopens with a bar offering:

- **Show changes**: a [comparison](#compare-files), where you can undo each change
- **Keep my changes**
- **Revert to saved file**

The small mark in a tab's bottom left corner lights up when the file has unsaved changes. Blank space and empty lines at the end of a file don't count as a change.

The exceptions are [system files](#system-files): no drafts are kept of those, so ForgePad asks before closing.

## Command palette

<!-- also: search commands, menu, fuzzy, quick open -->

`Ctrl+Shift+P` finds any menu command, open tab or theme by part of its name.

A few commands are only here, on the toolbar or on a tab's right-click menu: Open Note by Name, Close Other Tabs and Recently Closed Windows.

## Split view

<!-- also: side by side, panes, two files, columns, preview, twin -->

`Ctrl+\` shows the current file in both panes. A Markdown file shows its source on one side and rendered on the other, and they stay in sync. Preferences › General sets which side is rendered.

- Drag a tab to the right side of the note to split the view, or onto the other pane to move it there. Files from the Vault list can be dragged the same way.
- Each pane has its own tabs. Menus, shortcuts, the outline and the status bar act on the pane you're using.

## Several windows

<!-- also: multiple windows, detach, tear off, monitor, second screen, dialogs, floating, read-only copy, restore -->

Drag a tab out of the window, or right-click it › **Open in New Window**. Drop it on another ForgePad window to move it there. Unsaved text and undo history go along.

- All open windows return at the next start (Preferences › General turns that off).
- **Recently Closed Windows** in the command palette brings a closed window back with its files.
- A file can be edited in one window at a time. Another window can open a read-only copy, which follows what is saved.

Search, Help, Preferences and the other dialogs are windows too, so you can drag them off the text or to another screen. Search, Sort, Help and Preferences remember where you put them, except on Wayland, where the desktop decides. To have dialogs inside ForgePad's window instead, turn off Preferences › General › **Open dialogs in windows of their own**.

## Side panel and outline

<!-- also: table of contents, toc, headings, functions, symbols, json keys, sidebar, fold, collapse -->

`Ctrl+Shift+L` folds the panel away. It has four tabs: Outline, Vault, Search and Tags.

The outline lists the headings of a Markdown file, the functions and classes of JavaScript, PHP and shell files, the keys of a JSON file, or the cards of a canvas. Click ▾ to fold a section, or right-click for **Collapse all** and **Expand all**.

**Linked from**, under the outline, lists the notes that link to this one.

## Changes made by other programs

<!-- also: reload, external, disk, modified outside, watch -->

When another program changes an open file, ForgePad reloads it. If you have unsaved edits it asks first: **Show changes**, **Keep my changes** or **Reload from disk**.

# Editing

## Block selection

<!-- also: column mode, column select, rectangular, vertical, kate, box -->

`Alt+drag`, `Alt+Shift+click` or `Alt+Shift+arrows` selects a rectangle. Typing, deleting and pasting then apply to every line.

`Ctrl+Shift+B` turns on **block selection mode**, where plain drags and `Shift+arrows` select blocks. `BLOCK` shows in the status bar. It works in Source mode and in code files.

- **Resize:** drag an edge or corner of the dashed border.
- **Move:** drag from inside the block. Hold `Ctrl` to copy it. Spaces fill the place it leaves.
- **Past the ends of lines:** blocks can start or reach there. Short lines are padded with spaces when you type or paste.
- **Paste:** a copied block pastes as a block, one row per line from the caret down.
- **Overwrite** (`Insert`): the block acts as a fixed-width field. Typing replaces what's in it and stops at its right edge.

## Column Editor

<!-- also: number lines, sequence, increment, fill, line numbers, hex, binary, leading zeros -->

`Alt+C` inserts the same text, or a series of numbers, on every line of a block selection. Without a selection it fills from the caret's line to the end of the file.

Numbers have a start and a step, can repeat each value, and can be padded with zeros or spaces. Formats: decimal, hex, octal and binary.

## Several carets

<!-- also: multi-edit, multiple cursors, multi cursor, next occurrence, rename -->

| Keys | |
|---|---|
| `Ctrl+click` | Add a caret (on a link, it follows the link) |
| `Ctrl+drag` | Add a selection |
| `Ctrl+Alt+D` | Select the next occurrence of the word or selection |
| `Ctrl+Alt+A` | Select every occurrence |
| `Esc` | Back to one caret |

## Line tools

<!-- also: sort, dedupe, duplicates, trim, whitespace, tabs, spaces, uppercase, lowercase, title case, join -->

Edit › Line operations sorts, reverses, trims, joins and removes duplicate or empty lines, and converts between tabs and spaces. These work on the selected lines, or on the whole file when nothing is selected.

Edit › Convert case changes the selection, or the word at the caret.

## Beautify

<!-- also: format, formatter, prettier, indent, tidy, pretty print, minified, lint -->

`Shift+Alt+F` lays the whole file out again. It works offline and keeps the file's own indentation. One Undo takes it back.

For JavaScript, TypeScript, JSON, HTML, CSS, SCSS, Less, Vue, XML, YAML, PHP, SQL and Markdown.

A file with a mistake in it isn't changed. The caret goes to the mistake, which is underlined with the reason beside it.

## Convert tables, CSV and JSON

<!-- also: tools, spreadsheet, export, import, comma, semicolon, json to csv, csv to json, objects, array -->

Tools › Convert, or a right-click on a table or CSV:

In a note, the result takes the place of what you converted: a table, or a code block with the CSV or JSON. From other files it opens in a new tab.

Highlight what to convert, or put the caret in the table or code block.

The first row of a table or CSV holds the names. Commas, semicolons and tabs all work in CSV.

From JSON, each object in a list becomes a row, and an object inside it becomes columns such as `address.city`. To JSON, a column becomes numbers only if every cell is one, so `007` and phone numbers stay text.

## Sort

<!-- also: tools, order, alphabetical, ascending, descending, column, rows, keys, json, csv, table -->

Tools › Sort opens a window with levels, as in a spreadsheet. The first level decides. **New** adds one for the rows that are still the same.

- **Table or CSV rows** starts with the column the caret is in. Turn off **First row has the column names** if your CSV has none.
- **JSON** sorts a list, by what its objects have, or the names in the objects. It starts with the list the caret is in. A comment moves with its item, unless an empty line separates them.

**Values** sorts numbers and prices by size and the rest alphabetically. Empty cells always go last.

To sort plain lines, use Edit › Line operations.

## JSON tools

<!-- also: tools, minify, compress, compact, jsonpath, path, comments, jsonc, settings -->

- **Minify JSON** (Tools menu) takes out blank space and comments. [Beautify](#beautify) spreads it out again.
- **Copy JSON path** (Tools menu, or a right-click in a JSON file) copies where the value is, such as `$.servers[0].name`.

Minify and Sort work on the selection, or the whole file when nothing is selected. In a note, they work on the code block the caret is in. Files with comments, such as VS Code's settings, work too. A mistake is underlined with the reason beside it, and nothing is changed.

## YAML

<!-- also: yml, validate, validation, check, lint, indentation, spacing, tabs, config, docker compose, json, convert -->

Mistakes in a YAML file are underlined while you edit it. Put the caret or the pointer on one to read what's wrong. If there's a way to put it right, there's a button for it. The status bar shows how many there are: click it to go to the next one.

It finds lines that aren't lined up, tabs, a missing space after `:` or `-`, text that needs quotes, quotes and brackets that aren't closed, and names used twice. It doesn't know which settings a program accepts.

- **Tools › Check YAML** checks the file and goes to the first mistake.
- **Tools › Fix YAML spacing** corrects the spacing in the whole file. Where a line could belong in two places, it leaves the choice to you. One Undo takes it all back.
- **Tools › Convert** turns YAML into JSON and JSON into YAML. From a file, the result opens in a new tab. In a note, it takes the place of the highlighted text or the code block at the caret. JSON can't hold comments, so they are left out there. A YAML file with several documents becomes one JSON list.

> `yes`, `no`, `on` and `off` are read as text, as YAML 1.2 says, but some programs take them for true and false. JSON to YAML puts quotes around them, so that they stay text everywhere.

Helm and Jinja templates that can't be read as YAML aren't checked.

## Macros

<!-- also: record, playback, repeat, automate -->

1. `Ctrl+Shift+R` starts recording. Type and use editing keys, then press it again to stop.
2. `Ctrl+Shift+Space` plays it back.

The Macro menu can run a macro a number of times or until the end of the file, and save it under a name. One Undo takes back a whole run.

## Find in Files

<!-- also: search, replace, regex, regular expression, grep, folder -->

`Ctrl+Shift+F` searches the vault, the current file's folder or any other folder. **Aa** matches case, **ab** matches whole words and **.\*** uses a regular expression. The `\n` button is for [line breaks and tabs](#line-breaks-and-tabs-in-searches). List extensions such as `md, txt` to search only those files.

> **Replace all** can be undone in open tabs only. Other files are changed on disk straight away.

## Multi Filter

<!-- also: filter lines, search, multiple, several rules, regex, grep, log, keep, remove, delete lines, hide lines, bookmark, notepad++ -->

**Search › Multi Filter…** shows only the lines you want, by as many filters as you like. It's the third tab of the search window.

- Type what to look for, then click **+** to keep the lines that have it, or **−** to remove them. A filter does nothing until one of them is lit, and a second click turns it off again.
- **−** wins over **+**. With only **−** filters, everything else stays.
- **Add filter** adds more than the three you start with. Empty ones don't count.
- For each filter, **Aa** matches case, **word** finds only whole words (“cat”, not “category”), **RegEx** uses a regular expression and `\n` is for [line breaks and tabs](#line-breaks-and-tabs-in-searches). The number is how many lines have it.
- **Fade** crosses the other lines out. **Hide** leaves them out, also after you close the window. A bar over the text brings them back.
- **Copy to new tab** copies the lines that stay. Your file doesn't change.
- **Apply Filters** deletes the other lines from your file, after asking. `Ctrl+Z` brings them back.
- **Reset** clears all the filters, after asking.
- **Save filters…** keeps them under a name.

A filter and View › Hide Comments and Empty Lines take turns: starting one ends the other.

While lines are hidden, edits that would change them are refused, Find and Replace skip them, and copied text leaves them out. Going to one, from the outline for example, shows it again.

> Markdown notes are filtered in Source mode (`Ctrl+/`).

## Line breaks and tabs in searches

<!-- also: extended, find, replace, special characters, control characters, newline, crlf, escape, unicode, notepad++, regex -->

Turn on the `\n` button in the search window (`Ctrl+F`, `Ctrl+H`) or in Find in Files. Without it, the search is for exactly what you type.

| Type | For |
|---|---|
| `\n` or `\r\n` | A line break |
| `\t` | A tab |
| `\\` | A backslash |
| `\x41`, `\u0041` | Any character, by its code |

Both line break codes find every line break, whatever the file uses, and the file keeps its own kind.

Regular expressions have `\n`, `\r\n`, `\t` and `\R` (any line break) without that button, and can match across lines. Their replacements can have `\n` and `\t`.

## Hide comments

<!-- also: active settings, config, conf, ini, collapse, comment lines, blank lines, empty lines, strip comments -->

View › **Hide comments and empty lines** shows only the active settings of a config file, or only the code of a script. A bar at the top says how many lines are hidden, and **Show all** brings them back. The line numbers stay those of the file.

- Only lines that are nothing but a comment are hidden. A comment after a setting stays.
- The file isn't changed. You can edit the lines you see, and typing, pasting or deleting leaves the hidden ones as they are, even inside a selection.
- Copying leaves the hidden lines out. To get a copy with only the settings, select all, copy, and paste in a new tab.
- A search or Go to Line that lands on a hidden line shows it. Tools that rewrite lines, such as Sort or Replace All, change hidden lines too, and show the ones they change.

It works in every language ForgePad knows. In other files, such as `.conf`, lines starting with `#`, `;` or `//` count as comments. Markdown notes don't have it.

## Compare files

<!-- also: diff, inline, difference, merge, git, changes, side by side -->

- **With the saved version:** File › Compare › With Saved File shows your unsaved changes.
- **With another file:** File › Compare › With Another File picks an open tab or a file on disk.
- **Any two files:** File › Open Diff. In the Vault list, `Ctrl+click` two files, then right-click › **Diff View**.

The two texts are shown side by side, with the original on the left. Between two files, the first one is the original. **Inline** in the bar above shows one text with the changes in it, and your choice is remembered.

Lines only in the original are marked − and faded, the other text's + and bold. The arrow at a change puts the original's text back. In the inline view, each change has buttons to keep or undo it.

## Colour codes

<!-- also: color, picker, hex, rgb, swatch, css -->

In Source mode, a code such as `#1b6ac9` has a small square of its colour beside the line number. Click it for red, green and blue sliders that change the code.

## Minimap

<!-- also: scrollbar, overview, scroll -->

The small picture of the file beside the editor works as a scrollbar: click or drag it. Turn it off with View › Minimap scrollbar. Very large files open without it.

## Binary files

<!-- also: hex view, hex editor, exe, dump -->

Binary files open in a read-only hex view of the first 4 MB.

## System files

<!-- also: administrator, admin, root, sudo, permission denied, elevated, uac, polkit, pkexec, etc, hosts -->

When only an administrator may change a file, such as one in `/etc`, ForgePad offers to save it that way. Linux asks for your password (this needs polkit's `pkexec`) and Windows for permission. On Linux, files you may not read can be opened too.

No drafts or versions are kept of these files.

# Markdown

## Source and Rendered mode

<!-- also: preview, wysiwyg, typora, live preview, toggle, view -->

`Ctrl+/`, or the icon at the top right of the note, switches between them. You can edit in both.

In Rendered mode the Markdown symbols show only around the caret. Select text for a formatting toolbar (`Esc` hides it). Click a diagram, formula or picture to edit its source.

- Preferences › Appearance › **Stay rendered while editing**: turn it off to see the symbols of the whole line you're on.
- Preferences › Markdown sets the mode notes open in, their font and the line width.

## Tables

<!-- also: rows, columns, cells, align, grid, csv, spreadsheet -->

In Rendered mode, click a cell and type.

| Keys | |
|---|---|
| `Tab`, `Shift+Tab`, arrows, `Enter` | Move between cells |
| `Shift+Enter` | New line in the cell |
| `Ctrl+Enter` | Add a row |
| `Backspace` twice in an empty row | Delete the row |
| `Alt+Up` / `Alt+Down` | Move the row |
| `Alt+Shift+Left` / `Alt+Shift+Right` | Move the column |
| `Alt+T` | Go to the table's toolbar; the arrows go on to the handles |

The handles at the left and bottom edges belong to the row and column you're in. Click one to add or delete, or drag it to move.

In Source mode, `Tab` moves between cells and lines the columns up. `Enter` at the end of a row adds a row. Format › Table has the rest.

To turn a table into CSV or JSON, or sort its rows, see [Convert tables, CSV and JSON](#convert-tables-csv-and-json) and [Sort](#sort).

## Lists

<!-- also: bullets, numbered, indent, outdent, nested, task, checkbox, todo -->

`Tab` puts an item, with everything under it, one level in. `Shift+Tab` moves it back out. Numbers are kept in order. `Backspace` in an empty item removes its bullet or number.

In Rendered mode, click a task's box to tick it.

## Markdown beyond the basics

<!-- also: syntax, highlight, subscript, superscript, footnote, callout, admonition, alert, html, strikethrough, math, latex, katex, equation, formula, extensions -->

| Type | For |
|---|---|
| `==text==` | Highlight |
| `~~text~~` or `~text~` | Strikethrough |
| `H~2~O` | Subscript (right after a letter, number or closing bracket) |
| `m^2^` | Superscript |
| `[^1]` and `[^1]: the note` | Footnote. Hover the number to read it |
| `$E = mc^2$` | Math in a line (KaTeX) |
| `$$ … $$` | Math on lines of its own |

A coloured box is a quote that starts with its kind: `NOTE`, `TIP`, `IMPORTANT`, `WARNING` or `CAUTION`.

```
> [!NOTE]
> The text in the box.
```

Simple HTML is drawn too, such as `<kbd>`, `<br>`, `<img width="200">`, `<details>` and `<div align="center">`. Scripts and styles never run.

## Diagrams

<!-- also: mermaid, flowchart, sequence, gantt, chart, graph -->

A `mermaid` code block is drawn as a diagram, using [Mermaid's syntax](https://mermaid.js.org/intro/). Click it to edit; the drawing follows as you type.

````
```mermaid
flowchart LR
  Draft --> Review --> Done
```
````

## Pasting

<!-- also: clipboard, word, google docs, excel, spreadsheet, web page, plain text, html, url -->

In a Markdown note, text pasted from a web page, Word or Google Docs becomes Markdown, and spreadsheet cells become a table. `Ctrl+Shift+V` pastes plain text.

Paste a web address over selected text to make it a link.

## Pictures

<!-- also: images, photo, screenshot, assets, jpeg xl, jxl, privacy, remote, tracking, blocked -->

Paste a picture or drop a picture file into a note. It's saved in an `assets` folder beside the note, or in the vault's `assets` for an unsaved note.

**Paste as image** in the right-click menu puts in a copied picture, picture file or picture address.

ForgePad asks once per note before it loads pictures from the web, because their website can see that the note was opened. It also asks about pictures from outside the vault, because they break when those files move. Preferences › Pictures has these choices and the answers you gave.

JPEG XL (`.jxl`) works on Windows and Linux. HTML and Word exports get JPEG copies.

## Print and export

<!-- also: pdf, docx, word, html, paper, margins -->

File › Export writes PDF (`Ctrl+Shift+E`), HTML or Word. Print and PDF use a light page whatever your theme. Set the paper, margins and text size in Preferences › Printing.

In Word files, math goes in as its TeX text and Mermaid diagrams as pictures.

## Focus and typewriter mode

<!-- also: distraction free, zen, centre, center, dim, writing, word count, reading time -->

**Focus mode** (`Ctrl+Alt+F`) fades every paragraph but the one you're in. **Typewriter mode** (View menu) keeps your line in the middle of the window.

The status bar counts words, also of a selection. Hover the count for characters and reading time.

## Spell check

<!-- also: spelling, dictionary, language, misspelled, canadian -->

Checks Markdown and plain text, and skips code. Right-click a marked word for suggestions or to add it to your dictionary.

English (Canada, UK and US) is built in. Preferences › Writing has the dictionaries, and says how to add other languages.

# Notes and vault

## The vault

<!-- also: folder, obsidian, library, colour, color, move files, hidden folders, .forgepad, .template -->

The vault is an ordinary folder for your notes. Files elsewhere open and save as usual; they don't have to be in it.

In the Vault list:

- Drag files and folders to move them, or onto the Vault title for the top level.
- Drop files from your file manager to copy them in.
- Right-click for new notes and folders, rename, delete and **Colour**.

ForgePad keeps its own data in the vault's hidden folders: `.temp` (unsaved work), `.versionhistory`, `.template` and `.forgepad`.

## Save to Vault and back

<!-- also: original, origin, copy, where a file came from, green icon -->

File › **Save to Vault** saves a copy of the open file in the vault and remembers where it came from. The tab follows the vault copy, and shows a small vault icon.

**Save to Original**, in the right-click menu of the tab or vault file, writes it back after showing how the two differ in size and date. Hover a file in the Vault list to see its origin.

## Version history

<!-- also: previous versions, restore, undo save, old version, backup, gz, revisions -->

With **Keep a version history when saving** on (Preferences › Vault), every save also keeps a compressed copy, up to the number you set for each file.

Vault › Version History, or a tab's right-click menu › **Open Previous Version**, opens an old version in a new tab. The file itself isn't changed.

## Links between notes

<!-- also: wiki links, wikilinks, backlinks, navigate, back, forward, anchor, heading link, ctrl click, quick switcher -->

Type `[[` and pick a note.

| Type | For |
|---|---|
| `[[Note]]` | A link to a note |
| `[[Note#Heading]]` | A link to a heading |
| `[[Note\|shown text]]` | Other text for the link |
| `[text](file.md#heading)` | An ordinary Markdown link, relative to the note's folder |

- `Ctrl+click`, or `Ctrl+Enter` with the caret in the link, follows it. In Rendered mode a click on a `[[link]]` is enough.
- `Alt+Left` and `Alt+Right`, or the mouse's back and forward buttons, retrace your steps.
- A dashed link has no note yet. Following it creates one.
- `Ctrl+Shift+O` opens a note by name, or creates it if the name is new.

Links never start programs or scripts.

## Tags

<!-- also: hashtag, label, category, organize -->

Type `#word` anywhere in a note, with no space after the `#`. The Tags tab of the side panel lists every tag with its notes. Hover a tag in a note to see where else it's used.

Tags in code are ignored.

## Templates

<!-- also: snippet, boilerplate, placeholder, variables, date, front matter, filename, folder -->

Make a note from one with File › New… › Note from Template, or put one in at the caret with Edit › Insert Template. File › New… › Template turns the current tab into a template. Preferences › Templates lists them all.

| Type | Filled in with |
|---|---|
| `{{title}}` | The note's name |
| `{{date}}`, `{{time}}` | Now |
| `{{date:dddd, MMMM D, YYYY}}` | The date in your own format |
| `{{yesterday}}`, `{{tomorrow}}` | The names of those daily notes |
| `{{cursor}}` | Nothing: the caret goes here |

To choose where its notes go, start the template with lines like these. They aren't copied into the note. The folder is made if needed and has to be in the vault.

```
---
folder: Journal/{{date:YYYY}}/{{date:MM}}
filename: {{date:YYYY-MM-DD}}
---
```

## Daily notes

<!-- also: journal, diary, calendar, today -->

The calendar button on the toolbar, or File › New… › Daily Note, opens today's note and creates it if needed. A link to another day, such as `[[2027-01-15]]`, makes that day's note the same way.

Preferences › Templates sets which template they use. The top of that template says where they're saved: see [Templates](#templates).

## Canvas

<!-- also: board, whiteboard, cards, mind map, arrows, json canvas, obsidian, diagram -->

A `.canvas` file is a free-form board of cards and arrows. Make one with File › New… › Canvas. It uses the open [JSON Canvas](https://jsoncanvas.org) format, so Obsidian opens it too.

- **Cards:** **+ Card**, then drag on the board. A card holds Markdown, a file from the vault or a web link. Double-click to edit and `Esc` to finish.
- **Arrows:** drag the dot on a card's side to another card. Drag an arrow's end to move it, and double-click the arrow to label it.
- **Groups:** select cards, then **+ Group**. Moving a group moves its cards.
- **Getting around:** drag the board or use the wheel, `Ctrl+wheel` to zoom, **Fit** to see everything.

Source mode shows the file's JSON.

## Secure folders

<!-- also: encryption, encrypt, password, passphrase, private, lock, age, security, padlock -->

Files in a secure folder are encrypted, along with their drafts and versions, both on this computer and on your [sync server](#remote-vault). Right-click in the Vault list › **New Secure Folder**, or **Make Folder Secure** on an existing one.

> **There is no way to recover the files if you lose the passphrase.**

- One passphrase opens all of the vault's secure folders. It can be remembered in Windows Credential Manager or the system keyring.
- Only the contents are encrypted. File names stay readable.
- Moving a file in encrypts it. Moving it out decrypts it.
- Vault › **Lock Secure Folders** closes them until you type the passphrase again.

The standard [age](https://age-encryption.org) tool opens them without ForgePad. Run this in the vault folder:

```
age -d -o key.txt .forgepad/secure-key.age
age -d -i key.txt "Private/notes.md"
```

`key.txt` opens every secure file, so delete it afterwards.

## Remote Vault

<!-- also: sync, synchronize, sftp, ssh, server, nas, cloud, backup, conflict, computers, restore, trash, key -->

Keeps the vault in step with a folder on your own server over SSH, for any number of computers. Set it up in Preferences › Vault › **Remote Vault**.

You need a server with OpenSSH, and an ed25519, ECDSA or RSA key whose public half is in `~/.ssh/authorized_keys` there. If the key has a passphrase, ForgePad asks for it once per session, or remembers it in Windows Credential Manager or the system keyring. Check the server's fingerprint the first time you connect. If it ever changes, ForgePad stops and warns you.

- **Changed in two places:** both copies are kept. The server's is named like `note (from LAPTOP, 2026-12-17 21-40).md`.
- **Deleted files** go to the server's trash, and to the Recycle Bin or Trash of your other computers. Vault › Remote Vault gets them back.
- **Never synced:** unsaved work, and files that are over the size limit or on the list to leave out.
- **A new computer:** **Restore** downloads everything into a folder you pick.

Vault › Sync Now syncs straight away. The status bar shows how the last sync went.

# Customize

## Toolbar

<!-- also: buttons, icons, configure, customise, reorder -->

Right-click the toolbar › **Configure Toolbar** to add, remove and reorder buttons. Nearly every menu command can be one. Formatting buttons show only for Markdown files.

## Themes

<!-- also: colours, colors, dark, light, forest, json, appearance, css, markdown style, fonts -->

Preferences › Appearance › Theme previews a theme when you click it. **New** copies the selected theme and **Edit** opens its JSON. Saving the JSON applies it.

**Markdown** on the same page opens `markdown-style.json`, which sets the CSS of headings, quotes, code, links and tables in Rendered mode.

Help › About ForgePad shows the folder these files are in.

## New files and languages

<!-- also: syntax highlighting, encoding, charset, ansi, unicode, bom, accents, garbled, extension, default type, txt, markdown, highlighting -->

New files are Markdown unless you choose another type in Preferences › General. The file extension sets the highlighting. The Language menu, or the language's name in the status bar, overrides it for a tab.

A file keeps its encoding when it's saved. To change it, click the encoding in the status bar: UTF-8, UTF-8 with a BOM, UTF-16 or Windows-1252. If you type a character that the encoding doesn't have, ForgePad offers to save the file as UTF-8.

## Line endings

<!-- also: crlf, lf, eol, windows, linux, unix, dos2unix, convert, newline, carriage return, bad interpreter, shell script, mixed -->

Windows ends lines with CRLF, Linux and macOS with LF. A script with CRLF often won't run on Linux.

A file keeps its line endings when it's saved. To change them, use Format › Line endings, or click CRLF or LF in the status bar, then save the file. **Mixed** means the file has both kinds: choose one, or saving makes them all CRLF.

# Reference

## Keyboard shortcuts

<!-- also: keys, hotkeys, keybindings, cheat sheet -->

Those that work as in most editors (new, open, save, find, undo) are left out.

| Files and windows | |
|---|---|
| `Ctrl+Shift+S` | Save all |
| `Ctrl+Alt+S` | Save as |
| `Ctrl+Shift+E` | Export as PDF |
| `Ctrl+Shift+O` | Open a note by name |
| `Ctrl+Shift+N` / `Ctrl+Shift+W` | New window / close window |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Next tab / previous tab |

| View | |
|---|---|
| `F1` | This help |
| `Ctrl+Shift+P` | Command palette |
| `Ctrl+/` | Source or Rendered |
| `Ctrl+\` | Split view |
| `Ctrl+Shift+L` | Side panel |
| `Ctrl+Alt+F` | Focus mode |
| `Alt+Z` | Word wrap |
| `Ctrl+wheel`, `Ctrl+0` | Zoom, back to 100% |
| `Ctrl+,` | Preferences |

| Finding your way | |
|---|---|
| `Ctrl+Shift+F` | Find in Files |
| `Ctrl+G` | Go to line |
| `Ctrl+Enter` | Follow the link at the caret |
| `Alt+Left` / `Alt+Right` | Back / forward after following links |

| Editing | |
|---|---|
| `Ctrl+D` | Duplicate line |
| `Ctrl+Shift+K` | Delete line |
| `Alt+Up` / `Alt+Down` | Move line |
| `Ctrl+J` | Join lines |
| `Ctrl+U` / `Ctrl+Shift+U` | Lowercase / uppercase |
| `Ctrl+Shift+B` | Block selection mode |
| `Alt+drag`, `Alt+Shift+arrows` | Select a block |
| `Insert` | Overwrite mode |
| `Alt+C` | Column Editor |
| `Ctrl+Alt+D` / `Ctrl+Alt+A` | Select next / every occurrence |
| `Shift+Alt+F` | Beautify |
| `Ctrl+Shift+R` / `Ctrl+Shift+Space` | Record / play a macro |
| `Ctrl+Shift+V` | Paste as plain text |

| Markdown | |
|---|---|
| `Ctrl+B` / `Ctrl+I` / `Ctrl+K` | Bold / italic / link |
| `Ctrl+Shift+X` | Strikethrough |
| `` Ctrl+` `` | Inline code |
| `Ctrl+Shift+H` | Heading level |

[Tables](#tables) have keys of their own.
