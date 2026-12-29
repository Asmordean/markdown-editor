// The icon of each command, shown on the toolbar and at the left of the menus. Ours are drawn like
// Lucide's (24 × 24, strokes), which the rest come from: only those named here end up in the app.
import {
  ALargeSmall, AlignCenter, AlignLeft, AlignRight, AppWindow, ArchiveRestore, ArrowDown, ArrowDownAZ,
  ArrowDownNarrowWide, ArrowDownToLine, ArrowLeft, ArrowLeftToLine, ArrowRight, ArrowRightToLine, ArrowUp, ArrowUpAZ, ArrowUpDown,
  Braces, ClipboardCopy, FileBraces, Minimize2,
  BetweenHorizontalEnd, BetweenHorizontalStart, BetweenVerticalEnd, BetweenVerticalStart, BookA, BookOpen, BookmarkPlus,
  CaseLower, CaseSensitive, CaseUpper, ChevronsLeft, ChevronsRight, CircleDot, CircleQuestionMark, ClipboardType, CloudCog, CodeXml,
  Columns2, Columns3, Command, CornerDownLeft, CopyMinus, CopyPlus, CopyX, Download, Eye, FileCode, FileDiff, FileInput,
  FilePlus2, FileSearch, FileType, Files, Focus, FoldVertical, FolderOpen, FolderSearch, Funnel, GitCompare, Grid2x2Plus, Hash,
  History, IndentDecrease, IndentIncrease, Info, Keyboard, LayoutTemplate, ListChecks, ListMinus, ListPlus,
  ListTodo, Lock, LogOut, Merge, MessageSquareOff, MoveHorizontal, PanelLeft, PanelRight, Percent, Play, RefreshCw,
  RemoveFormatting, Repeat, RotateCcw, RotateCw, Server, Settings, Sheet, Shuffle, SlidersHorizontal, SpellCheck, SquarePen, SquareX,
  Strikethrough, Subscript, Superscript, Table, TableColumnsSplit, TableProperties, TableRowsSplit, TextCursor, TextQuote,
  TextSelect, Trash2, Type, Vault, WandSparkles, WholeWord, Workflow
} from 'lucide';

const OWN = {
  'file.new': '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M12 11v6M9 14h6"/>',
  'note.today': '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/><path d="M10 15h4"/>',
  'file.open': '<path d="M3 7a1 1 0 0 1 1-1h5l2 2h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
  'file.save': '<path d="M5 4h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  'file.print': '<path d="M7 9V3h10v6M7 17H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-2"/><path d="M7 14h10v7H7z"/>',
  'file.exportPdf': '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M12 11v7M9 15l3 3 3-3"/>',
  'file.close': '<path d="M6 6l12 12M18 6L6 18"/>',
  'edit.cut': '<circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8 16L18 4M16 16L6 4"/>',
  'edit.copy': '<rect x="8" y="8" width="12" height="12" rx="1"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
  'edit.paste': '<rect x="6" y="4" width="12" height="17" rx="1"/><path d="M9 4h6v3H9z"/>',
  'edit.undo': '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  'edit.redo': '<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  'search.find': '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  'search.replace': '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
  'view.zoomIn': '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5M11 8v6M8 11h6"/>',
  'view.zoomOut': '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5M8 11h6"/>',
  'view.wrap': '<path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4m2-2l-2 2 2 2M4 18h5"/>',
  'edit.blockMode': '<path d="M5 5h3M11 5h2M16 5h3v3M19 11v2M19 16v3h-3M13 19h-2M8 19H5v-3M5 13v-2M5 8V5"/><path d="M9 10h6M9 14h4"/>',
  'view.whitespace': '<path d="M11 4v16M16 4v16M18 4H9a4 4 0 0 0 0 8h2"/>',
  'fmt.bold': '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
  'fmt.italic': '<path d="M10 5h8M6 19h8M14 5l-4 14"/>',
  'fmt.heading': '<path d="M6 5v14M18 5v14M6 12h12"/>',
  'fmt.link': '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  'fmt.code': '<path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/>',
  'fmt.list': '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  'view.theme': '<path d="M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z"/>'
};

const LUCIDE = {
  'file.newWindow': AppWindow, 'note.fromTemplate': LayoutTemplate, 'file.newCanvas': Workflow,
  'note.switch': FileSearch, 'file.saveAs': SquarePen, 'file.saveToVault': Vault,
  'file.saveTemplate': FilePlus2, 'file.saveAll': Files, 'file.exportHtml': FileCode,
  'file.exportWord': FileType, 'file.browseServer': Server, 'file.history': History, 'file.compare': FileDiff, 'file.openDiff': FileDiff,
  'file.compareWith': GitCompare, 'file.lockSecure': Lock, 'file.closeOthers': CopyX,
  'file.closeWindow': SquareX, 'file.closedWindows': RotateCcw, 'vault.choose': FolderOpen, 'vault.refresh': RotateCw, 'file.exit': LogOut, 'edit.pastePlain': ClipboardType,
  'edit.selectAll': TextSelect, 'note.insertTemplate': FileInput, 'edit.overwrite': Type,
  'edit.columnEditor': Columns3, 'edit.addNext': ListPlus, 'edit.selectAllMatches': ListChecks,
  'edit.singleCursor': TextCursor, 'edit.addWord': BookA, 'edit.beautify': WandSparkles, 'search.inFiles': FolderSearch, 'search.filter': Funnel, 'search.gotoLine': Hash,
  'nav.back': ArrowLeft, 'nav.forward': ArrowRight, 'view.palette': Command, 'view.source': CodeXml,
  'view.rendered': BookOpen, 'view.toggleMode': Eye, 'view.split': Columns2, 'view.sidebar': PanelLeft,
  'view.minimap': PanelRight, 'view.focus': Focus, 'view.hideComments': MessageSquareOff, 'view.typewriter': Keyboard, 'view.zoomReset': Percent,
  'view.nextTab': ChevronsRight, 'view.prevTab': ChevronsLeft, 'fmt.strike': Strikethrough,
  'fmt.sub': Subscript, 'fmt.sup': Superscript, 'fmt.clear': RemoveFormatting, 'fmt.task': ListTodo,
  'fmt.quote': TextQuote, 'table.insert': Grid2x2Plus, 'table.format': Table,
  'table.rowAbove': BetweenHorizontalEnd, 'table.rowBelow': BetweenHorizontalStart,
  'table.colLeft': BetweenVerticalEnd, 'table.colRight': BetweenVerticalStart,
  'table.deleteRow': TableRowsSplit, 'table.deleteCol': TableColumnsSplit, 'table.alignLeft': AlignLeft,
  'table.alignCentre': AlignCenter, 'table.alignRight': AlignRight, 'table.toCsv': Sheet, 'csv.toTable': TableProperties, 'table.toJson': Braces, 'csv.toJson': FileBraces,
  'json.toTable': TableProperties, 'json.toCsv': Sheet, 'json.minify': Minimize2, 'json.copyPath': ClipboardCopy,
  'sort.rowsAsc': ArrowDownAZ, 'sort.rowsDesc': ArrowUpAZ, 'sort.keysAsc': ArrowDownAZ, 'sort.keysDesc': ArrowUpAZ, 'format.eolCrlf': CornerDownLeft, 'format.eolLf': ArrowDownToLine, 'macro.record': CircleDot,
  'macro.play': Play, 'macro.runMany': Repeat, 'macro.save': BookmarkPlus, 'settings.prefs': Settings,
  'settings.toolbar': SlidersHorizontal, 'settings.spell': SpellCheck, 'settings.keepHistory': ArchiveRestore,
  'settings.remoteVault': CloudCog, 'file.backup': RefreshCw, 'help.open': CircleQuestionMark, 'help.shortcuts': Keyboard,
  'help.updates': Download, 'help.about': Info, 'line.sortAsc': ArrowDownAZ, 'line.sortDesc': ArrowUpAZ,
  'line.sortAscNoCase': CaseSensitive, 'line.reverse': ArrowUpDown, 'line.sortByLength': ArrowDownNarrowWide,
  'line.removeDuplicates': CopyMinus, 'line.removeConsecutiveDuplicates': ListMinus,
  'line.removeEmpty': FoldVertical, 'line.trimTrailing': ArrowLeftToLine, 'line.trimLeading': ArrowRightToLine,
  'line.trimBoth': MoveHorizontal, 'line.tabsToSpaces': IndentDecrease, 'line.spacesToTabs': IndentIncrease,
  'line.join': Merge, 'line.duplicate': CopyPlus, 'line.deleteLine': Trash2, 'line.moveUp': ArrowUp,
  'line.moveDown': ArrowDown, 'line.upper': CaseUpper, 'line.lower': CaseLower, 'line.title': ALargeSmall,
  'line.sentence': WholeWord, 'line.invert': Shuffle
};

const inside = (nodes) => nodes.map(([tag, a]) => `<${tag} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('');
const drawn = { ...Object.fromEntries(Object.entries(LUCIDE).map(([id, nodes]) => [id, inside(nodes)])), ...OWN };

export const hasIcon = (id) => id in drawn;
/** The icon of a command as an <svg>, or ''. */
export const icon = (id, cls = '') => (drawn[id] ? `<svg${cls ? ` class="${cls}"` : ''} viewBox="0 0 24 24" aria-hidden="true">${drawn[id]}</svg>` : '');
