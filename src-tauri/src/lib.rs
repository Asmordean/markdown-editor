mod jxl;
mod web;
mod pdf;
mod backup;
mod secure;
mod sync;
mod tabdrag;
mod elevated;
mod encoding;
mod multiwindow;
use base64::Engine;
use encoding::Encoding;
use flate2::{read::GzDecoder, write::GzEncoder, Compression, GzBuilder};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager};

fn err<E: std::fmt::Display>(path: &str) -> impl Fn(E) -> String + '_ {
    move |e| format!("{path}: {e}")
}

pub(crate) fn ensure_parent(path: &str) -> Result<(), String> {
    if let Some(dir) = Path::new(path).parent() {
        if !dir.as_os_str().is_empty() {
            fs::create_dir_all(dir).map_err(err(path))?;
        }
    }
    Ok(())
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    Ok(read_file_text(path)?.text)
}

#[derive(serde::Serialize)]
struct FileText {
    text: String,
    encoding: Encoding,
}

/// A file's text and the encoding to write it back in.
#[tauri::command]
fn read_file_text(path: String) -> Result<FileText, String> {
    let bytes = secure::open_bytes(fs::read(&path).map_err(err(&path))?)?;
    let (text, encoding) = encoding::decode(&bytes);
    Ok(FileText { text, encoding })
}

/// Writes atomically (temp file + rename) so a crash never leaves half a file.
/// The data is flushed to the disk before the rename, so a power cut can't leave
/// an empty file in its place. A symlink is followed (the file it points to is
/// replaced, the link stays), and the replaced file's permissions are kept.
/// Where the folder takes no new files but the file itself may be changed, it is written directly.
pub(crate) fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    let e = |x: std::io::Error| format!("{}: {x}", path.display());
    let is_link = fs::symlink_metadata(path).map(|m| m.file_type().is_symlink()).unwrap_or(false);
    let target: PathBuf = if is_link { fs::canonicalize(path).map_err(e)? } else { path.to_path_buf() };
    let old_perms = fs::metadata(&target).ok().map(|m| m.permissions());
    let mut tmp = target.clone().into_os_string();
    tmp.push(".forgepad-tmp");
    let tmp = PathBuf::from(tmp);
    {
        let mut f = match fs::File::create(&tmp) {
            Err(no) if no.kind() == std::io::ErrorKind::PermissionDenied && old_perms.is_some() => {
                let mut f = fs::OpenOptions::new().write(true).open(&target).map_err(e)?;
                f.write_all(data).and_then(|()| f.set_len(data.len() as u64)).and_then(|()| f.sync_all()).map_err(e)?;
                return Ok(());
            }
            made => made.map_err(e)?,
        };
        f.write_all(data).map_err(e)?;
        f.sync_all().map_err(e)?;
    }
    // Unix: keep the mode (a private 600 file stays 600). On Windows the only
    // permission is read-only, which a save over the file couldn't pass anyway.
    #[cfg(unix)]
    if let Some(p) = old_perms {
        let _ = fs::set_permissions(&tmp, p);
    }
    #[cfg(not(unix))]
    let _ = old_perms;
    fs::rename(&tmp, &target).map_err(|x| {
        let _ = fs::remove_file(&tmp);
        e(x)
    })
}

/// Files in a secure folder (or with `secure` set, for their temp copies) are encrypted.
#[tauri::command]
fn write_text(path: String, contents: String, secure: Option<bool>, encoding: Option<Encoding>) -> Result<(), String> {
    let bytes = encoding::encode(&contents, encoding.unwrap_or_default())?;
    ensure_parent(&path)?;
    let data = secure::for_disk(Path::new(&path), &bytes, secure.unwrap_or(false))?;
    write_atomic(Path::new(&path), &data)
}

#[tauri::command]
fn remove_file(path: String) -> Result<(), String> {
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("{path}: {e}")),
    }
}

#[tauri::command]
fn make_dir(path: String) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(err(&path))
}

/// Renames (moves) a file or folder. Refuses to overwrite something that already exists.
#[tauri::command]
fn rename_path(from: String, to: String) -> Result<(), String> {
    if Path::new(&to).exists() {
        return Err(format!("{to} already exists"));
    }
    ensure_parent(&to)?;
    fs::rename(&from, &to).map_err(err(&from))
}

/// Moves a file or folder to the Recycle Bin / Trash.
#[tauri::command]
fn trash_path(path: String) -> Result<(), String> {
    trash::delete(&path).map_err(err(&path))
}

// Only the Linux "show in file manager" needs it.
#[cfg(all(unix, not(target_os = "macos")))]
fn file_url(path: &str) -> String {
    let mut out = String::from("file://");
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || b"/-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Shows a file or folder in the system file manager (Explorer, Dolphin, Nautilus...).
/// Extensions that run code when "opened": links never open these (#20).
const NEVER_OPEN: &[&str] = &[
    "exe", "com", "bat", "cmd", "msi", "msp", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "scr", "pif",
    "cpl", "lnk", "url", "reg", "jar", "appimage", "sh", "bash", "zsh", "fish", "csh", "run", "bin", "desktop", "command",
    "app", "py", "pyw", "pl", "rb", "php", "deb", "rpm", "dll", "so", "msc", "gadget", "inf", "application", "appref-ms",
];

/// Opens a document (image, PDF, ...) in the system's default app, for links in notes.
#[tauri::command]
fn open_file_default(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    let p = fs::canonicalize(p).map_err(|_| format!("File not found: {path}"))?;
    if !p.is_file() {
        return Err(format!("Not a file: {path}"));
    }
    let ext = p.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
    if ext.is_empty() || NEVER_OPEN.contains(&ext.as_str()) {
        return Err(format!("ForgePad doesn't open program or script files from links ({}).", p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if fs::metadata(&p).map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false) {
            return Err("ForgePad doesn't open executable files from links.".into());
        }
    }
    let s = p.to_string_lossy().into_owned();
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let s = s.trim_start_matches(r"\\?\").to_string();
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &s])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(&s).spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open").arg(&s).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    use std::process::Command;
    let p = Path::new(&path);
    let is_dir = p.is_dir();
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Explorer splits its arguments at commas, so the path must be quoted as one.
        let q = path.replace('"', "");
        let arg = if is_dir { format!("\"{q}\"") } else { format!("/select,\"{q}\"") };
        Command::new("explorer").raw_arg(arg).spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let mut c = Command::new("open");
        if !is_dir { c.arg("-R"); }
        c.arg(&path).spawn().map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // The FileManager1 D-Bus call opens the folder with the item selected in
        // Dolphin, Nautilus, Nemo and others; fall back to opening the folder.
        let method = if is_dir { "ShowFolders" } else { "ShowItems" };
        let ok = Command::new("dbus-send")
            .args([
                "--session",
                "--print-reply",
                "--dest=org.freedesktop.FileManager1",
                "--type=method_call",
                "/org/freedesktop/FileManager1",
                &format!("org.freedesktop.FileManager1.{method}"),
                &format!("array:string:{}", file_url(&path)),
                "string:",
            ])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !ok {
            let dir = if is_dir { p.to_path_buf() } else { p.parent().map(|d| d.to_path_buf()).unwrap_or_default() };
            Command::new("xdg-open").arg(dir).spawn().map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

/// Opens a web link in the default browser (http/https only).
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let ok = (url.starts_with("http://") || url.starts_with("https://")) && !url.chars().any(|c| c.is_control() || c == '"');
    if !ok {
        return Err("Only web links can be opened.".into());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // FileProtocolHandler hands the URL to the default browser without a shell.
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        std::process::Command::new("xdg-open").arg(&url).spawn().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Spell-check languages (Hunspell names such as en_CA). Linux only: WebKitGTK takes
/// them from here. On Windows, WebView2 follows the languages set up in Windows.
/// An empty list means the system default.
#[tauri::command]
fn set_spell_languages(window: tauri::WebviewWindow, enabled: bool, langs: Vec<String>) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        window
            .with_webview(move |wv| {
                use webkit2gtk::{WebContextExt, WebViewExt};
                if let Some(ctx) = wv.inner().context() {
                    ctx.set_spell_checking_enabled(enabled);
                    if !langs.is_empty() {
                        let refs: Vec<&str> = langs.iter().map(|s| s.as_str()).collect();
                        ctx.set_spell_checking_languages(&refs);
                    }
                }
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "linux"))]
    let _ = (window, enabled, langs);
    Ok(())
}

/// Windows only: dark or light title bar to match the app theme. Tauri's setTheme
/// changes the setting but doesn't redraw the title bar, so a window that isn't the
/// active one kept the old colours. This redraws it the way tao does when the
/// Windows theme itself changes, and again once the window's activation fade is
/// over: a click on an inactive window starts that fade, and the fade ends with
/// the colours from before the click.
#[tauri::command]
fn set_title_bar_theme(window: tauri::WebviewWindow, dark: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    for window in multiwindow::floats(window.app_handle(), window.label()).into_iter().chain([window.clone()]) {
        #[link(name = "user32")]
        extern "system" {
            fn GetActiveWindow() -> isize;
            fn DefWindowProcW(hwnd: isize, msg: u32, wparam: usize, lparam: isize) -> isize;
        }
        const WM_NCACTIVATE: u32 = 0x0086;

        // tao sets the dark-mode attribute on the main thread; the redraws are queued
        // after it on the same thread, so they paint the new colours.
        let theme = if dark { tauri::Theme::Dark } else { tauri::Theme::Light };
        window.set_theme(Some(theme)).map_err(|e| e.to_string())?;
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let redraw = move |w: &tauri::WebviewWindow| {
            let _ = w.run_on_main_thread(move || unsafe {
                // Toggling the caption's active state makes Windows repaint it.
                let active = GetActiveWindow() == hwnd;
                DefWindowProcW(hwnd, WM_NCACTIVATE, (!active) as usize, 0);
                DefWindowProcW(hwnd, WM_NCACTIVATE, active as usize, 0);
            });
        };
        redraw(&window);
        std::thread::spawn(move || {
            for ms in [250, 350] {
                std::thread::sleep(std::time::Duration::from_millis(ms));
                redraw(&window);
            }
        });
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (window, dark);
    Ok(())
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[derive(serde::Serialize)]
struct FileInfo {
    name: String,
    path: String,
    dir: bool,
    size: u64,
    modified: u64,
}

fn info(path: &Path) -> Option<FileInfo> {
    let md = fs::metadata(path).ok()?;
    Some(FileInfo {
        name: path.file_name()?.to_string_lossy().into_owned(),
        path: path.to_string_lossy().into_owned(),
        dir: md.is_dir(),
        size: md.len(),
        modified: md
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
    })
}

/// One level of a folder (hidden entries included).
#[tauri::command]
fn list_dir(path: String) -> Vec<FileInfo> {
    let Ok(rd) = fs::read_dir(&path) else { return vec![] };
    rd.filter_map(|e| e.ok()).filter_map(|e| info(&e.path())).collect()
}

#[derive(serde::Serialize)]
struct AppPaths {
    config: String,
    default_vault: String,
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? {
        let e = e?;
        let target = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir(&e.path(), &target)?;
        } else if !target.exists() {
            fs::copy(e.path(), &target)?;
        }
    }
    Ok(())
}

#[tauri::command]
fn app_paths(app: AppHandle) -> Result<AppPaths, String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    // The app was called ForgeNotes before 0.12: bring its settings and themes across once.
    if !config.join("settings.json").exists() {
        if let Some(old) = config.parent().map(|p| p.join("ca.forgenotes.app")) {
            if old.join("settings.json").exists() {
                let _ = copy_dir(&old, &config);
            }
        }
    }
    fs::create_dir_all(&config).map_err(|e| e.to_string())?;
    let docs = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(|e| e.to_string())?;
    Ok(AppPaths {
        config: config.to_string_lossy().into_owned(),
        default_vault: docs.join("ForgePad").to_string_lossy().into_owned(),
    })
}

/// Gzip `contents` to `path`, recording `original` (the source file's full path)
/// in the gzip header so versions of same-named files in different folders stay apart.
#[tauri::command]
fn gz_write(path: String, contents: String, original: String, secure: Option<bool>) -> Result<(), String> {
    ensure_parent(&path)?;
    let mut enc: GzEncoder<Vec<u8>> = GzBuilder::new()
        .filename(original.into_bytes())
        .write(Vec::new(), Compression::best());
    enc.write_all(contents.as_bytes()).map_err(err(&path))?;
    let gz = enc.finish().map_err(err(&path))?;
    let data = if secure.unwrap_or(false) { secure::seal_bytes(&gz)? } else { gz };
    write_atomic(Path::new(&path), &data)
}

#[tauri::command]
fn gz_read(path: String) -> Result<String, String> {
    let bytes = secure::open_bytes(fs::read(&path).map_err(err(&path))?)?;
    let mut s = Vec::new();
    GzDecoder::new(&bytes[..]).read_to_end(&mut s).map_err(err(&path))?;
    Ok(String::from_utf8_lossy(&s).into_owned())
}

#[derive(serde::Serialize)]
struct Version {
    path: String,
    name: String,
    original: String,
    size: u64,
    modified: u64,
}

/// Versions in `dir` named `<stem>_*.gz` whose header names `original`, oldest first.
#[tauri::command]
fn list_versions(dir: String, stem: String, original: String) -> Vec<Version> {
    let prefix = format!("{stem}_");
    let mut out: Vec<Version> = list_dir(dir)
        .into_iter()
        .filter(|f| !f.dir && f.name.starts_with(&prefix) && f.name.ends_with(".gz"))
        .filter_map(|f| {
            // Only the gzip header is read (and, for secure files, only the first
            // encrypted chunk decrypted). Secure versions are listed only while unlocked.
            let reader = secure::open_reader(Path::new(&f.path)).ok()?;
            let mut dec = GzDecoder::new(reader);
            let mut b = [0u8; 1];
            let _ = dec.read(&mut b);
            let orig = dec
                .header()
                .and_then(|h| h.filename())
                .map(|n| String::from_utf8_lossy(n).into_owned())
                .unwrap_or_default();
            let same = if cfg!(windows) { orig.eq_ignore_ascii_case(&original) } else { orig == original };
            same.then_some(Version { path: f.path, name: f.name, original: orig, size: f.size, modified: f.modified })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// The arguments that name existing files (even ones whose names start with '-'), as full paths.
/// `cwd` resolves relative paths from a second launch, which may start in another folder.
fn files_in_args<I: IntoIterator<Item = std::ffi::OsString>>(args: I, cwd: Option<&Path>) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter_map(|a| {
            let p = PathBuf::from(&a);
            let p = match cwd { Some(c) if p.is_relative() => c.join(p), _ => p };
            fs::canonicalize(&p).ok()
        })
        .filter(|p| p.is_file())
        .map(|p| {
            let s = p.to_string_lossy().into_owned();
            // canonicalize on Windows returns \\?\C:\... ; strip that prefix.
            s.strip_prefix(r"\\?\").map(str::to_owned).unwrap_or(s)
        })
        .collect()
}

/// Files passed on the command line (e.g. "Open with…").
#[tauri::command]
fn startup_files() -> Vec<String> {
    files_in_args(std::env::args_os(), None)
}

/// System print dialog for the main window ("Microsoft Print to PDF" on Windows,
/// "Print to File" on Linux). The page swaps in a light print copy first.
#[tauri::command]
fn print_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
struct Entry {
    name: String,
    path: String,
    dir: bool,
    secure: bool,
    children: Vec<Entry>,
}


fn walk(dir: &Path, depth: usize, secure: bool) -> Vec<Entry> {
    let Ok(rd) = fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<Entry> = rd
        .filter_map(|e| e.ok())
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|e| {
            let path: PathBuf = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            if path.is_dir() {
                let sec = secure || path.join(secure::MARKER).is_file();
                let children = if depth > 0 { walk(&path, depth - 1, sec) } else { vec![] };
                Some(Entry { name, path: path.to_string_lossy().into_owned(), dir: true, secure: sec, children })
            } else {
                Some(Entry {
                    name,
                    path: path.to_string_lossy().into_owned(),
                    dir: false,
                    secure,
                    children: vec![],
                })
            }
        })
        .collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

/// Vault tree: folders and every file, up to 6 levels; hidden files and folders skipped.
#[tauri::command]
fn list_notes(path: String) -> Vec<Entry> {
    walk(Path::new(&path), 6, false)
}


// ------------------------------------------------------------------ Find in Files

#[derive(serde::Serialize)]
struct Hit {
    line: usize,
    col: usize,
    len: usize,
    /// The line the match starts on.
    text: String,
    /// The match goes on past the end of that line.
    more: bool,
}

#[derive(serde::Serialize)]
struct FileHits {
    path: String,
    hits: Vec<Hit>,
}

#[derive(serde::Serialize)]
struct SearchResult {
    files: Vec<FileHits>,
    total: usize,
    scanned: usize,
    truncated: bool,
    /// A newer search started, so this one stopped early.
    cancelled: bool,
}

/// Each search takes the next number; a running search stops when it sees a newer one.
static SEARCH_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

const SKIP_DIRS: &[&str] = &["node_modules", "target", "vendor", "__pycache__"];

fn collect_files(dir: &Path, exts: &[String], out: &mut Vec<PathBuf>, limit: usize) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.filter_map(|e| e.ok()) {
        if out.len() >= limit {
            return;
        }
        let name = e.file_name().to_string_lossy().into_owned();
        let path = e.path();
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() {
            if !name.starts_with('.') && !SKIP_DIRS.contains(&name.as_str()) {
                collect_files(&path, exts, out, limit);
            }
        } else if ft.is_file() {
            if !exts.is_empty() {
                let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
                if !exts.iter().any(|x| x == &ext) {
                    continue;
                }
            }
            out.push(path);
        }
    }
}

#[derive(serde::Serialize)]
struct NoteText {
    path: String,
    /// None: unchanged, going by the stamp the page has for it.
    text: Option<String>,
    modified: u64,
    /// When it was changed and its size. None for a secure note: whether that can be read
    /// depends on the lock, so it's opened again every time.
    stamp: Option<String>,
}

/// Every Markdown note in the vault with its text, for wiki links, backlinks and tags. Notes
/// that still have the stamp in `known` aren't read again.
/// Notes in a locked secure folder, and files over 1 MB, are left out.
#[tauri::command]
async fn read_notes(root: String, known: std::collections::HashMap<String, String>) -> Result<Vec<NoteText>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(notes_since(Path::new(&root), &known)))
        .await
        .map_err(|e| e.to_string())?
}

fn notes_since(root: &Path, known: &std::collections::HashMap<String, String>) -> Vec<NoteText> {
    let mut paths = Vec::new();
    collect_files(root, &["md".into(), "markdown".into()], &mut paths, 20_000);
    let mut out = Vec::with_capacity(paths.len());
    for p in paths {
        let Ok(md) = fs::metadata(&p) else { continue };
        if md.len() > 1024 * 1024 {
            continue;
        }
        let since = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).unwrap_or_default();
        let stamp = format!("{}:{}", since.as_nanos(), md.len());
        let modified = since.as_millis() as u64;
        let path = p.to_string_lossy().into_owned();
        if known.get(&path) == Some(&stamp) {
            out.push(NoteText { path, text: None, modified, stamp: Some(stamp) });
            continue;
        }
        let Ok(raw) = fs::read(&p) else { continue };
        let secure = secure::is_encrypted(&raw);
        let Ok(bytes) = secure::open_bytes(raw) else { continue };
        let text = encoding::decode(&bytes).0;
        out.push(NoteText { path, text: Some(text), modified, stamp: (!secure).then_some(stamp) });
    }
    out
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Searches every text file under `root` (hidden folders, node_modules and the like
/// skipped; binary and >4 MB files skipped). `exts` limits to extensions, e.g. ["md","txt"].
/// Columns are UTF-16 offsets so the editor can use them directly. Line breaks are all "\n" to `query`,
/// as they are in the editor.
#[tauri::command]
async fn search_files(
    root: String,
    query: String,
    regex: bool,
    case_sensitive: bool,
    whole_word: bool,
    exts: Vec<String>,
    max_hits: usize,
) -> Result<SearchResult, String> {
    use std::sync::atomic::Ordering;
    let gen = SEARCH_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let stale = move || SEARCH_GEN.load(Ordering::SeqCst) != gen;
    tauri::async_runtime::spawn_blocking(move || {
        let mut pat = if regex { query.clone() } else { regex::escape(&query) };
        if whole_word {
            pat = format!(r"\b(?:{pat})\b");
        }
        let re = regex::RegexBuilder::new(&pat)
            .case_insensitive(!case_sensitive)
            .multi_line(true)
            .build()
            .map_err(|e| e.to_string())?;
        let exts: Vec<String> = exts.into_iter().map(|e| e.trim_start_matches('.').to_lowercase()).collect();
        let mut paths = Vec::new();
        collect_files(Path::new(&root), &exts, &mut paths, 50_000);
        paths.sort();
        let mut res = SearchResult { files: vec![], total: 0, scanned: 0, truncated: false, cancelled: false };
        if stale() {
            res.cancelled = true;
            return Ok(res);
        }
        for p in paths {
            if stale() {
                res.cancelled = true;
                break;
            }
            let Ok(md) = fs::metadata(&p) else { continue };
            if md.len() > 4 * 1024 * 1024 {
                continue;
            }
            let Ok(bytes) = fs::read(&p) else { continue };
            let has_nul = bytes.iter().take(8000).any(|&b| b == 0);
            if has_nul && !encoding::utf16_mark(&bytes) {
                continue;
            }
            let (text, enc) = encoding::decode(&bytes);
            if has_nul && !enc.is_utf16() {
                continue;
            }
            res.scanned += 1;
            let mut hits = Vec::new();
            let text = if text.contains("\r\n") { text.replace("\r\n", "\n") } else { text.into() };
            // The line of the last match: its number and where it starts.
            let (mut line, mut start) = (1, 0);
            for m in re.find_iter(&text) {
                if m.start() == m.end() {
                    continue;
                }
                let before = &text[start..m.start()];
                if let Some(nl) = before.rfind('\n') {
                    line += before.matches('\n').count();
                    start += nl + 1;
                }
                let end = text[m.start()..].find('\n').map_or(text.len(), |n| m.start() + n);
                hits.push(Hit {
                    line,
                    col: utf16_len(&text[start..m.start()]),
                    len: utf16_len(m.as_str()),
                    text: text[start..end].chars().take(300).collect(),
                    more: m.end() > end,
                });
                res.total += 1;
                if res.total >= max_hits {
                    break;
                }
            }
            if !hits.is_empty() {
                res.files.push(FileHits { path: p.to_string_lossy().into_owned(), hits });
            }
            if res.total >= max_hits {
                res.truncated = true;
                break;
            }
        }
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ------------------------------------------------------------------ change watching, images

#[derive(serde::Serialize)]
struct Stat {
    modified: u64,
    size: u64,
}

/// mtime and size for each path (null when missing). Polled to notice outside edits.
#[tauri::command]
fn stat_files(paths: Vec<String>) -> Vec<Option<Stat>> {
    paths
        .iter()
        .map(|p| info(Path::new(p)).map(|i| Stat { modified: i.modified, size: i.size }))
        .collect()
}

/// Writes base64 data (a pasted image) to `path`, creating folders.
#[tauri::command]
fn write_base64(path: String, data: String) -> Result<(), String> {
    ensure_parent(&path)?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    fs::write(&path, bytes).map_err(err(&path))
}

#[tauri::command]
fn copy_file(from: String, to: String) -> Result<(), String> {
    ensure_parent(&to)?;
    fs::copy(&from, &to).map(|_| ()).map_err(err(&from))
}

// ------------------------------------------------------------------ open any file (text or binary)

#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(crate) enum Opened {
    Text { text: String, secure: bool, encoding: Encoding },
    Binary { hex: String, size: u64, shown: u64 },
}

const HEX_MAX: usize = 4 * 1024 * 1024;

fn looks_binary(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(8000)];
    if head.contains(&0) {
        return true;
    }
    if std::str::from_utf8(head).is_ok() {
        return false;
    }
    // Not valid UTF-8 (maybe Latin-1 text): call it binary if many control bytes.
    let ctrl = head.iter().filter(|&&b| b < 0x09 || (b > 0x0d && b < 0x20) || b == 0x7f).count();
    ctrl * 10 > head.len()
}

/// XVI32-style dump without the grid: offset, 16 hex bytes (gap after 8), then text.
fn hex_dump(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() / 16 * 80 + 80);
    for (i, chunk) in bytes.chunks(16).enumerate() {
        out.push_str(&format!("{:08X}  ", i * 16));
        for j in 0..16 {
            if j == 8 {
                out.push(' ');
            }
            match chunk.get(j) {
                Some(b) => out.push_str(&format!("{b:02X} ")),
                None => out.push_str("   "),
            }
        }
        out.push(' ');
        for &b in chunk {
            out.push(if (0x20..0x7f).contains(&b) { b as char } else { '.' });
        }
        out.push('\n');
    }
    out
}

/// Opens a file as text, or as a read-only hex view when it is binary.
#[tauri::command]
async fn open_file(path: String) -> Result<Opened, String> {
    tauri::async_runtime::spawn_blocking(move || opened(&path, fs::read(&path).map_err(err(&path))?))
        .await
        .map_err(|e| e.to_string())?
}

/// What the page gets of a file with these bytes.
pub(crate) fn opened(path: &str, raw: Vec<u8>) -> Result<Opened, String> {
    let secure = secure::is_encrypted(&raw) || secure::in_secure_folder(Path::new(path));
    let bytes = secure::open_bytes(raw)?;
    let binary = looks_binary(&bytes); // UTF-16 text does too
    if !binary || encoding::utf16_mark(&bytes) {
        let (text, encoding) = encoding::decode(&bytes);
        if !binary || encoding.is_utf16() {
            return Ok(Opened::Text { text, secure, encoding });
        }
    }
    let shown = bytes.len().min(HEX_MAX);
    Ok(Opened::Binary { hex: hex_dump(&bytes[..shown]), size: bytes.len() as u64, shown: shown as u64 })
}

/// Whether `path` (which may not exist yet) is really inside `vault`, with links followed: the
/// nearest part that exists has to be in the vault. A broken link counts as outside.
#[tauri::command]
fn inside_vault(vault: String, path: String) -> bool {
    let Ok(root) = fs::canonicalize(&vault) else { return false };
    let path = Path::new(&path);
    if !path.is_absolute() || path.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return false;
    }
    path.ancestors()
        .find(|p| fs::symlink_metadata(p).is_ok())
        .and_then(|p| fs::canonicalize(p).ok())
        .is_some_and(|real| real.starts_with(&root))
}

/// Whether this copy can install updates. Only release builds carry the key that updates
/// are checked with; without it every download is refused.
#[tauri::command]
fn can_update(app: AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

/// Whether the right-click menu keeps Windows' Emoji item (Preferences › Writing). Off by default.
static EMOJI_MENU: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn set_emoji_menu(on: bool) {
    EMOJI_MENU.store(on, std::sync::atomic::Ordering::Relaxed);
}

/// Takes Windows' Emoji item out of the web view's right-click menu, unless Preferences put it back.
/// Spelling suggestions and cut/copy/paste stay. Linux's menu has no such item.
fn trim_menu(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        use webview2_com::take_pwstr;
        use webview2_com::ContextMenuRequestedEventHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2ContextMenuItemCollection, ICoreWebView2_11, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND,
            COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR,
        };
        use windows_core::{Interface, PWSTR};

        // SAFETY (both functions): COM calls on the window's own thread, where WebView2 raises the event.
        unsafe fn is_separator(items: &ICoreWebView2ContextMenuItemCollection, i: u32) -> bool {
            let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND::default();
            items.GetValueAtIndex(i).and_then(|item| item.Kind(&mut kind)).is_ok()
                && kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR
        }
        unsafe fn drop_emoji(items: &ICoreWebView2ContextMenuItemCollection) -> windows_core::Result<()> {
            let mut count = 0;
            items.Count(&mut count)?;
            for i in (0..count).rev() {
                let mut name = PWSTR::null();
                items.GetValueAtIndex(i)?.Name(&mut name)?;
                if take_pwstr(name) == "emoji" {
                    items.RemoveValueAtIndex(i)?;
                }
            }
            // No divider left at the top, at the bottom, or next to another one.
            items.Count(&mut count)?;
            let mut i = count;
            while i > 0 {
                i -= 1;
                if is_separator(items, i) && (i == 0 || i + 1 == count || is_separator(items, i + 1)) {
                    items.RemoveValueAtIndex(i)?;
                    count -= 1;
                }
            }
            Ok(())
        }

        let _ = window.with_webview(|webview| {
            let handler = ContextMenuRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    if !EMOJI_MENU.load(std::sync::atomic::Ordering::Relaxed) {
                        // SAFETY: see above.
                        if let Err(e) = unsafe { args.MenuItems().and_then(|items| drop_emoji(&items)) } {
                            eprintln!("Couldn't tidy the right-click menu: {e}");
                        }
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            // SAFETY: see above.
            let done = unsafe {
                webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|view| view.cast::<ICoreWebView2_11>())
                    .and_then(|view| view.add_ContextMenuRequested(&handler, &mut token))
            };
            if let Err(e) = done {
                eprintln!("Couldn't watch the right-click menu: {e}");
            }
        });
    }
    #[cfg(not(windows))]
    let _ = window;
}

/// Lets ForgePad's own page read the clipboard without asking. Paste as plain text (Ctrl+Shift+V)
/// and Edit › Paste read it through the web clipboard API, which WebView2 otherwise answers with a
/// "wants to see text and images copied to the clipboard" prompt. Only for ForgePad's own address,
/// and only the clipboard. Linux's WebKitGTK doesn't ask.
fn allow_clipboard(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        use webview2_com::take_pwstr;
        use webview2_com::PermissionRequestedEventHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        };
        use windows_core::PWSTR;

        let _ = window.with_webview(|webview| {
            let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                // SAFETY: COM calls on the window's own thread, where WebView2 raises the event.
                unsafe {
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    args.PermissionKind(&mut kind)?;
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    let uri = take_pwstr(uri);
                    let own = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"]
                        .iter()
                        .any(|o| uri == *o || uri.starts_with(&format!("{o}/")));
                    if kind == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ && own {
                        args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            // SAFETY: see above.
            let done = unsafe {
                webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|view| view.add_PermissionRequested(&handler, &mut token))
            };
            if let Err(e) = done {
                eprintln!("Couldn't allow the clipboard: {e}");
            }
        });
    }
    #[cfg(not(windows))]
    let _ = window;
}

// ---------------------------------------------------------------- Paste as image

/// Whether a window's right-click menu may offer "Paste as image": its page sets it while an
/// editor holding a Markdown note has the focus.
#[tauri::command]
fn set_picture_paste(window: tauri::WebviewWindow, state: tauri::State<multiwindow::Windows>, on: bool) {
    state.set_picture_paste(window.label(), on);
}

/// The picture types ForgePad's notes can show (main.js IMAGE_EXT).
const PICTURE_TYPES: [&str; 9] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "jxl"];

/// Whether a file name or address ends in one of PICTURE_TYPES, ignoring ?query and #part.
fn is_picture_name(name: &str) -> bool {
    let name = name.split(['?', '#']).next().unwrap_or("");
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    last.rsplit_once('.')
        .is_some_and(|(stem, ext)| !stem.is_empty() && PICTURE_TYPES.contains(&ext.to_ascii_lowercase().as_str()))
}

/// A web address of a picture: http or https, nothing else on the clipboard, a picture type.
fn picture_url(text: &str) -> Option<String> {
    let t = text.trim();
    let lower = t.to_ascii_lowercase();
    let web = lower.starts_with("https://") || lower.starts_with("http://");
    (web && !t.chars().any(char::is_whitespace) && is_picture_name(&t[t.find("://")? + 3..]))
        .then(|| t.to_string())
}

/// The picture files among file addresses (file://…) or full paths; only files that exist.
fn picture_files<'a>(items: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    items
        .into_iter()
        .filter_map(|i| {
            let i = i.trim();
            let path = if i.starts_with("file://") {
                tauri::Url::parse(i).ok()?.to_file_path().ok()?
            } else {
                PathBuf::from(i)
            };
            (path.is_absolute() && is_picture_name(&path.to_string_lossy()) && path.is_file())
                .then(|| path.to_string_lossy().into_owned())
        })
        .collect()
}

/// What the clipboard holds that can go into a note as a picture.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum PictureClip {
    /// Picture files (copied in a file manager, or their paths as text).
    Files { paths: Vec<String> },
    /// A picture itself, as PNG in base64 when ForgePad read it; on Windows the page reads it.
    Image { png: Option<String> },
    /// The web address of a picture.
    Web { url: String },
}

/// Text on the clipboard as a picture: a web address, or paths of picture files.
fn picture_text(text: &str) -> Option<PictureClip> {
    if let Some(url) = picture_url(text) {
        return Some(PictureClip::Web { url });
    }
    let paths = picture_files(text.lines().filter(|l| !l.trim().is_empty()));
    (!paths.is_empty() && paths.len() == text.lines().filter(|l| !l.trim().is_empty()).count())
        .then_some(PictureClip::Files { paths })
}

/// Looks at the clipboard. With `read`, also reads the picture itself (Linux).
#[cfg(target_os = "linux")]
fn clipboard_picture(read: bool) -> Option<PictureClip> {
    let cb = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
    let uris = cb.wait_for_uris();
    let paths = picture_files(uris.iter().map(|u| u.as_str()));
    if !paths.is_empty() {
        return Some(PictureClip::Files { paths });
    }
    if cb.wait_is_image_available() {
        if !read {
            return Some(PictureClip::Image { png: None });
        }
        let png = cb.wait_for_image()?.save_to_bufferv("png", &[]).ok()?;
        return Some(PictureClip::Image { png: Some(base64::engine::general_purpose::STANDARD.encode(png)) });
    }
    picture_text(&cb.wait_for_text()?)
}

/// Looks at the clipboard. A picture is left for the page to read: WebView2 gives it as PNG.
#[cfg(windows)]
fn clipboard_picture(_read: bool) -> Option<PictureClip> {
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows::Win32::System::Ole::{CF_DIB, CF_HDROP, CF_UNICODETEXT};
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

    // SAFETY: the clipboard is opened and closed here, on the window's thread, and every handle
    // read from it is used before CloseClipboard.
    unsafe {
        OpenClipboard(None).ok()?;
        let found = (|| {
            if IsClipboardFormatAvailable(CF_HDROP.0 as u32).is_ok() {
                if let Ok(h) = GetClipboardData(CF_HDROP.0 as u32) {
                    let drop = HDROP(h.0);
                    let mut names = Vec::new();
                    for i in 0..DragQueryFileW(drop, u32::MAX, None) {
                        let len = DragQueryFileW(drop, i, None) as usize;
                        let mut buf = vec![0u16; len + 1];
                        DragQueryFileW(drop, i, Some(&mut buf));
                        names.push(String::from_utf16_lossy(&buf[..len]));
                    }
                    let paths = picture_files(names.iter().map(|n| n.as_str()));
                    if !paths.is_empty() {
                        return Some(PictureClip::Files { paths });
                    }
                }
            }
            let png = RegisterClipboardFormatW(windows_core::w!("PNG"));
            if IsClipboardFormatAvailable(CF_DIB.0 as u32).is_ok() || (png != 0 && IsClipboardFormatAvailable(png).is_ok()) {
                return Some(PictureClip::Image { png: None });
            }
            if IsClipboardFormatAvailable(CF_UNICODETEXT.0 as u32).is_ok() {
                let g = HGLOBAL(GetClipboardData(CF_UNICODETEXT.0 as u32).ok()?.0);
                let p = GlobalLock(g) as *const u16;
                if p.is_null() {
                    return None;
                }
                let all = std::slice::from_raw_parts(p, GlobalSize(g) / 2);
                let text = String::from_utf16_lossy(&all[..all.iter().position(|&c| c == 0).unwrap_or(all.len())]);
                let _ = GlobalUnlock(g);
                return picture_text(&text);
            }
            None
        })();
        let _ = CloseClipboard();
        found
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
fn clipboard_picture(_read: bool) -> Option<PictureClip> {
    None
}

/// The picture on the clipboard, for the right-click menu ForgePad draws itself on tables and CSV.
#[tauri::command]
fn picture_clip(read: bool) -> Option<PictureClip> {
    clipboard_picture(read)
}

/// The page's address in the header of Windows' "HTML Format": lines of Name:value before the HTML.
#[cfg(any(windows, test))]
fn source_url(html_format: &[u8]) -> Option<String> {
    let head = html_format.split(|&b| b == b'<').next()?;
    let head = String::from_utf8_lossy(head);
    let url = head.lines().find_map(|l| l.trim().strip_prefix("SourceURL:"))?;
    web_address(url)
}

/// `text` when it's a web address, which is the only kind partial links are completed from.
fn web_address(text: &str) -> Option<String> {
    let t = text.trim_matches(|c: char| c.is_whitespace() || c == '\0');
    let url = tauri::Url::parse(t).ok()?;
    matches!(url.scheme(), "http" | "https").then(|| t.to_string())
}

/// The web page the clipboard's HTML was copied from.
#[derive(serde::Serialize)]
struct ClipPage {
    url: String,
    /// The HTML as the browser wrote it. Only on Linux, where WebKitGTK takes the partial links out
    /// of what it gives the page.
    html: Option<String>,
}

/// Text from the clipboard: UTF-8, or UTF-16 where it starts with that mark (older Firefox).
#[cfg(any(target_os = "linux", test))]
fn clip_text(b: &[u8]) -> String {
    match b.strip_prefix(b"\xff\xfe") {
        Some(wide) => String::from_utf16_lossy(&wide.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect::<Vec<_>>()),
        None => String::from_utf8_lossy(b).into_owned(),
    }
}

/// The web page the clipboard's HTML was copied from, when the browser gives its address:
/// Windows has a place for it, and on Linux Firefox and Chromium each add their own type.
#[tauri::command]
fn clipboard_source() -> Option<ClipPage> {
    #[cfg(target_os = "linux")]
    {
        let cb = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        let read = |name: &str| cb.wait_for_contents(&gtk::gdk::Atom::intern(name)).map(|d| d.data());
        let address = match read("chromium/x-source-url") {
            Some(b) => clip_text(&b),
            // Firefox writes it as UTF-16, without a mark.
            None => clip_text(&[b"\xff\xfe", read("text/x-moz-url-priv")?.as_slice()].concat()),
        };
        Some(ClipPage { url: web_address(&address)?, html: read("text/html").map(|b| clip_text(&b)) })
    }
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::HGLOBAL;
        use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard, RegisterClipboardFormatW};
        use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};

        // SAFETY: the clipboard is opened and closed here, and the handle read from it is used
        // before CloseClipboard.
        unsafe {
            OpenClipboard(None).ok()?;
            let found = (|| {
                let format = RegisterClipboardFormatW(windows_core::w!("HTML Format"));
                let g = HGLOBAL(GetClipboardData(format).ok()?.0);
                let p = GlobalLock(g) as *const u8;
                if p.is_null() {
                    return None;
                }
                // The address is in the first lines; the page itself can be long.
                let url = source_url(std::slice::from_raw_parts(p, GlobalSize(g).min(64 * 1024)));
                let _ = GlobalUnlock(g);
                url
            })();
            let _ = CloseClipboard();
            found.map(|url| ClipPage { url, html: None })
        }
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    None
}

/// Adds "Paste as image" under Paste in the right-click menu, when a Markdown note is being edited
/// and the clipboard holds a picture, a picture file or a picture's web address. Choosing it sends
/// what the clipboard holds to the page ("paste-as-image"), which puts it in the note.
fn picture_menu(window: &tauri::WebviewWindow) {
    use tauri::Emitter;
    let (app, label) = (window.app_handle().clone(), window.label().to_string());
    let paste = {
        let (app, label) = (app.clone(), label.clone());
        move || {
            if let Some(clip) = clipboard_picture(true) {
                let _ = app.emit_to(label.as_str(), "paste-as-image", clip);
            }
        }
    };
    let wanted = move || app.state::<multiwindow::Windows>().picture_paste(&label);

    #[cfg(target_os = "linux")]
    let _ = window.with_webview(move |wv| {
        use webkit2gtk::{ContextMenuAction, ContextMenuExt, ContextMenuItem, ContextMenuItemExt, HitTestResultExt, WebViewExt};
        let action = webkit2gtk::gio::SimpleAction::new("fp-paste-picture", None);
        action.connect_activate(move |_, _| paste());
        wv.inner().connect_context_menu(move |_, menu, _, hit| {
            if wanted() && hit.context_is_editable() && clipboard_picture(false).is_some() {
                let item = ContextMenuItem::from_gaction(&action, "Paste as image", None);
                let at = menu.items().iter().position(|i| i.stock_action() == ContextMenuAction::Paste);
                menu.insert(&item, at.map_or(-1, |i| i as i32 + 1));
            }
            false
        });
    });

    #[cfg(windows)]
    let _ = window.with_webview(move |webview| {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2Environment9, ICoreWebView2_11, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
        };
        use webview2_com::{take_pwstr, ContextMenuRequestedEventHandler, CustomItemSelectedEventHandler};
        use windows_core::{Interface, BOOL, PWSTR};

        let Ok(env) = webview.environment().cast::<ICoreWebView2Environment9>() else { return };
        let paste = std::rc::Rc::new(paste);
        let handler = ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            if !wanted() {
                return Ok(());
            }
            // SAFETY: COM calls on the window's own thread, where WebView2 raises the event.
            unsafe {
                let mut editable = BOOL::default();
                args.ContextMenuTarget()?.IsEditable(&mut editable)?;
                if !editable.as_bool() || clipboard_picture(false).is_none() {
                    return Ok(());
                }
                let item = env.CreateContextMenuItem(
                    windows_core::w!("Paste as image"),
                    None::<&windows::Win32::System::Com::IStream>,
                    COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND,
                )?;
                let paste = paste.clone();
                let chosen = CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                    paste();
                    Ok(())
                }));
                let mut token = 0i64;
                item.add_CustomItemSelected(&chosen, &mut token)?;
                let items = args.MenuItems()?;
                let mut count = 0;
                items.Count(&mut count)?;
                let mut at = count;
                for i in 0..count {
                    let mut name = PWSTR::null();
                    items.GetValueAtIndex(i)?.Name(&mut name)?;
                    if take_pwstr(name) == "paste" {
                        at = i + 1;
                        break;
                    }
                }
                items.InsertValueAtIndex(at, &item)?;
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: see above.
        let done = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|view| view.cast::<ICoreWebView2_11>())
                .and_then(|view| view.add_ContextMenuRequested(&handler, &mut token))
        };
        if let Err(e) = done {
            eprintln!("Couldn't add Paste as image to the right-click menu: {e}");
        }
    });

    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = (paste, wanted);
}

/// Lets the page open its floating windows (multiwindow.rs) at any moment. By itself WebKitGTK only allows that
/// during a click, and a question can come up later.
fn allow_floats(_window: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    let _ = _window.with_webview(|w| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = w.inner().settings() {
            settings.set_javascript_can_open_windows_automatically(true);
        }
    });
}

/// What every ForgePad window gets: its right-click menu and the clipboard.
pub(crate) fn dress_window(w: &tauri::WebviewWindow) {
    trim_menu(w);
    allow_clipboard(w);
    allow_floats(w);
    picture_menu(w);
    tabdrag::watch(w);
}
/// What a floating window gets.
pub(crate) fn dress_float(w: &tauri::WebviewWindow) {
    trim_menu(w);
    allow_clipboard(w);
    allow_floats(w); // a button in it can ask a question
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if let Some(code) = elevated::helper() {
        std::process::exit(code);
    }
    tauri::Builder::default()
        .manage(multiwindow::Windows::default())
        .on_window_event(multiwindow::on_event)
        // One ForgePad: opening a file again (Explorer, "Open with…") hands it to a window
        // that is already open, which comes to the front (#38). Started without a file, it
        // opens a new window.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let cwd = PathBuf::from(cwd);
            multiwindow::started_again(app, files_in_args(argv.into_iter().map(std::ffi::OsString::from), Some(&cwd)));
        }))
        .plugin(tauri_plugin_dialog::init())
        // JPEG XL pictures, decoded here for webviews that can't (see jxl.rs).
        .register_asynchronous_uri_scheme_protocol("fpimg", |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            std::thread::spawn(move || responder.respond(jxl::serve(&app, &req)));
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            multiwindow::setup(app.handle());
            dress_window(&multiwindow::make(app.handle(), "main", true)?);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            multiwindow::float_set,
            multiwindow::float_place,
            multiwindow::float_close,
            multiwindow::float_keep_off,
            multiwindow::window_init,
            multiwindow::window_report,
            multiwindow::window_list,
            multiwindow::window_open,
            multiwindow::window_focus,
            multiwindow::window_under_cursor,
            multiwindow::file_owner,
            multiwindow::merge_settings,
            tabdrag::tab_drag_start,
            web::fetch_picture,
            clipboard_source,
            read_text,
            read_file_text,
            read_notes,
            write_text,
            remove_file,
            make_dir,
            path_exists,
            set_spell_languages,
            set_title_bar_theme,
            rename_path,
            trash_path,
            reveal_path,
            list_dir,
            app_paths,
            gz_write,
            gz_read,
            list_versions,
            startup_files,
            print_window,
            pdf::print_pdf,
            list_notes,
            open_file_default,
            search_files,
            stat_files,
            write_base64,
            set_emoji_menu,
            set_picture_paste,
            picture_clip,
            copy_file,
            open_file,
            elevated::write_text_as_admin,
            elevated::open_file_as_admin,
            backup::backup_test,
            sync::backup_run,
            sync::backup_list_remote,
            sync::backup_fetch,
            sync::backup_restore,
            sync::device_name,
            open_url,
            can_update,
            inside_vault,
            backup::backup_save_passphrase,
            backup::backup_forget_passphrase,
            backup::backup_has_passphrase,
            secure::secure_status,
            secure::secure_setup,
            secure::secure_unlock,
            secure::secure_lock,
            secure::secure_remember,
            secure::secure_unlock_saved,
            secure::secure_has_saved,
            secure::make_secure_dir,
            secure::secure_fix,
            secure::is_secure
        ])
        .run(tauri::generate_context!())
        .expect("error while running ForgePad");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[test]
    fn writes_a_file_in_a_folder_it_may_not_change() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("forgepad-ro-{}", std::process::id()));
        let file = dir.join("mine.conf");
        let mode = |p: &Path, m| fs::set_permissions(p, fs::Permissions::from_mode(m)).unwrap();
        fs::create_dir_all(&dir).unwrap();
        fs::write(&file, "a longer text").unwrap();
        mode(&dir, 0o555);
        if fs::write(dir.join("probe"), "").is_err() {
            write_atomic(&file, b"short").unwrap();
            assert_eq!(fs::read_to_string(&file).unwrap(), "short");
            mode(&file, 0o444);
            assert!(write_atomic(&file, b"no").unwrap_err().contains("os error 13"));
            assert_eq!(fs::read_to_string(&file).unwrap(), "short");
        } // root may write anywhere
        mode(&dir, 0o755);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn clipboard_html_source() {
        let clip = b"Version:0.9\r\nStartHTML:00000200\r\nEndHTML:00000300\r\nSourceURL:https://en.wikipedia.org/wiki/Main_Page\r\n<html><body>SourceURL:https://evil.example/</body></html>\0";
        assert_eq!(source_url(clip).as_deref(), Some("https://en.wikipedia.org/wiki/Main_Page"));
        assert_eq!(source_url(b"Version:0.9\r\nStartHTML:1\r\n<html>\r\nSourceURL:https://evil.example/"), None);
        assert_eq!(source_url(b"Version:0.9\r\nSourceURL:file:///C:/page.html\r\n<html>"), None);
        assert_eq!(source_url(b"Version:0.9\r\nSourceURL:about:blank\r\n<html>"), None);
        assert_eq!(clip_text(b"\xff\xfea\0b\0"), "ab");
        assert_eq!(clip_text("é".as_bytes()), "é");
    }

    #[test]
    fn unchanged_notes_are_not_read_again() {
        let root = std::env::temp_dir().join(format!("forgepad-notes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("a.md"), "one").unwrap();
        fs::write(root.join("sub/b.md"), "two").unwrap();
        fs::write(root.join("locked.md"), b"age-encryption.org/v1\nnot readable").unwrap();
        let first = notes_since(&root, &Default::default());
        assert_eq!(first.len(), 2);
        assert!(first.iter().all(|n| n.text.is_some() && n.stamp.is_some()));
        let known = first.into_iter().map(|n| (n.path, n.stamp.unwrap())).collect();
        fs::write(root.join("sub/b.md"), "two, changed").unwrap();
        fs::write(root.join("c.md"), "new").unwrap();
        let mut again: Vec<_> = notes_since(&root, &known).into_iter().map(|n| (n.path.rsplit(['/', '\\']).next().unwrap().to_string(), n.text)).collect();
        again.sort();
        assert_eq!(again, [("a.md".into(), None), ("b.md".into(), Some("two, changed".into())), ("c.md".into(), Some("new".to_string()))]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn picture_clipboard_text() {
        assert!(is_picture_name("a/b/Cat.PNG") && is_picture_name("x.avif?w=200#top") && is_picture_name("c:\\p\\x.JXL") && !is_picture_name(".png"));
        assert!(!is_picture_name("notes.md") && !is_picture_name("https://example.com/png") && !is_picture_name("x.tiff"));
        assert_eq!(picture_url(" https://e.com/i/cat.webp?s=1 \n"), Some("https://e.com/i/cat.webp?s=1".into()));
        assert_eq!(picture_url("https://e.com/page"), None);
        assert_eq!(picture_url("look https://e.com/cat.png"), None);
        assert_eq!(picture_url("ftp://e.com/cat.png"), None);
        assert_eq!(picture_url("https://cat.png"), Some("https://cat.png".into()));
        let root = std::env::temp_dir().join(format!("forgepad-clip-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let (png, txt) = (root.join("a b.png"), root.join("t.txt"));
        fs::write(&png, b"x").unwrap();
        fs::write(&txt, b"x").unwrap();
        let p = png.to_string_lossy().into_owned();
        let uri = tauri::Url::from_file_path(&png).unwrap().to_string();
        assert_eq!(picture_files([uri.as_str(), txt.to_str().unwrap(), "/no/such.png", "rel.png"]), vec![p.clone()]);
        assert_eq!(picture_text(&p), Some(PictureClip::Files { paths: vec![p.clone()] }));
        assert_eq!(picture_text(&format!("{p}\nsome words")), None);
        assert_eq!(picture_text("https://e.com/x.gif"), Some(PictureClip::Web { url: "https://e.com/x.gif".into() }));
        assert_eq!(serde_json::to_string(&PictureClip::Image { png: None }).unwrap(), r#"{"kind":"image","png":null}"#);
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn inside_vault_follows_links() {
        let root = std::env::temp_dir().join(format!("forgepad-inside-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (vault, out) = (root.join("vault"), root.join("vault-other"));
        fs::create_dir_all(vault.join("Journal")).unwrap();
        fs::create_dir_all(&out).unwrap();
        let ok = |p: PathBuf| inside_vault(vault.to_string_lossy().into_owned(), p.to_string_lossy().into_owned());
        assert!(ok(vault.join("a.md")));
        assert!(ok(vault.join("Journal/2026/12/a.md")));
        assert!(!ok(out.join("a.md")), "a folder whose name starts like the vault's");
        assert!(!ok(vault.join("../vault-other/a.md")));
        assert!(!ok(vault.join("Journal/../../vault-other/a.md")));
        assert!(!ok(PathBuf::from("Journal/a.md")), "relative");
        assert!(!ok(PathBuf::from("/etc/a.md")));
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(&out, vault.join("link")).unwrap();
            symlink(root.join("missing"), vault.join("broken")).unwrap();
            symlink(vault.join("Journal"), vault.join("fine")).unwrap();
            symlink(&vault, root.join("vault-link")).unwrap();
            assert!(!ok(vault.join("link/2026/a.md")));
            assert!(!ok(vault.join("broken/a.md")));
            assert!(ok(vault.join("fine/a.md")), "a link that stays in the vault");
            let v = root.join("vault-link").to_string_lossy().into_owned();
            assert!(inside_vault(v.clone(), format!("{v}/a.md")), "the vault itself may be a link");
        }
        let _ = fs::remove_dir_all(&root);
    }
    #[test]
    fn search_and_gzip() {
        let root = std::env::temp_dir().join("forgepad-test");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        fs::write(root.join("a.md"), "Laser one\nnone\nthe laser two laser\n").unwrap();
        fs::write(root.join(".hidden/x.md"), "laser\n").unwrap();
        fs::write(root.join("sub/b.txt"), "LASER sub\n").unwrap();
        let r = |p: &str| root.join(p).to_string_lossy().into_owned();
        let rt = r("");
        let res = tauri::async_runtime::block_on(search_files(
            rt.clone(), "laser".into(), false, false, true, vec![], 100,
        ))
        .unwrap();
        assert_eq!(res.total, 4, "hits");
        assert_eq!(res.files.len(), 2);
        let r2 = tauri::async_runtime::block_on(search_files(
            rt.clone(), "l(a)ser".into(), true, true, false, vec!["md".into()], 100,
        ))
        .unwrap();
        assert_eq!(r2.total, 2);
        // Across lines, with either line ending.
        for (name, text) in [("lf.log", "é one\ntwo\n\nthree"), ("crlf.log", "é one\r\ntwo\r\n\r\nthree")] {
            fs::write(root.join(name), text).unwrap();
        }
        let find = |q: &str, regex| {
            let r = tauri::async_runtime::block_on(search_files(rt.clone(), q.into(), regex, false, false, vec!["log".into()], 100)).unwrap();
            assert_eq!(r.files.len(), 2, "{q:?}");
            r.files.iter().map(|f| f.hits.iter().map(|h| (h.line, h.col, h.len, h.text.clone(), h.more)).collect::<Vec<_>>()).collect::<Vec<_>>()
        };
        for file in find("one\ntwo", false) {
            assert_eq!(file, [(1, 2, 7, "é one".to_string(), true)]);
        }
        for file in find("\n", false) {
            assert_eq!(file.iter().map(|h| (h.0, h.1)).collect::<Vec<_>>(), [(1, 5), (2, 3), (3, 0)]);
        }
        for file in find("^t.*$", true) {
            assert_eq!(file.iter().map(|h| (h.0, h.2, h.4)).collect::<Vec<_>>(), [(2, 3, false), (4, 5, false)]);
        }
        gz_write(r("v/a_1.gz"), "hello".into(), "/x/a.md".into(), None).unwrap();
        gz_write(r("v/a_2.gz"), "hello2".into(), "/y/a.md".into(), None).unwrap();
        assert_eq!(gz_read(r("v/a_1.gz")).unwrap(), "hello");
        let v = list_versions(r("v"), "a".into(), "/x/a.md".into());
        assert_eq!(v.len(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // Saving keeps a private file private and writes through a symlink.
            let f = root.join("private.md");
            fs::write(&f, "a").unwrap();
            fs::set_permissions(&f, fs::Permissions::from_mode(0o600)).unwrap();
            write_text(r("private.md"), "b".into(), None, None).unwrap();
            assert_eq!(fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o600);
            std::os::unix::fs::symlink(&f, root.join("link.md")).unwrap();
            write_text(r("link.md"), "c".into(), None, None).unwrap();
            assert!(fs::symlink_metadata(root.join("link.md")).unwrap().file_type().is_symlink());
            assert_eq!(fs::read_to_string(&f).unwrap(), "c");
        }
        assert!(looks_binary(&[0x4d, 0x5a, 0x90, 0x00]));
        assert!(!looks_binary("héllo\n".as_bytes()));
        let d = hex_dump(b"MZ\x90\x00hello world, this!");
        assert!(d.starts_with("00000000  4D 5A 90 00 68 65 6C 6C  6F 20 77 6F 72 6C 64 2C  MZ..hello world,\n00000010  "), "{d}");
    }
}
