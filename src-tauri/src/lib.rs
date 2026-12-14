use flate2::{read::GzDecoder, write::GzEncoder, Compression, GzBuilder};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use tauri::{AppHandle, Manager};

fn err<E: std::fmt::Display>(path: &str) -> impl Fn(E) -> String + '_ {
    move |e| format!("{path}: {e}")
}

fn ensure_parent(path: &str) -> Result<(), String> {
    if let Some(dir) = Path::new(path).parent() {
        if !dir.as_os_str().is_empty() {
            fs::create_dir_all(dir).map_err(err(path))?;
        }
    }
    Ok(())
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(err(&path))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// Writes atomically (temp file + rename) so a crash never leaves half a file.
#[tauri::command]
fn write_text(path: String, contents: String) -> Result<(), String> {
    ensure_parent(&path)?;
    let tmp = format!("{path}.forgenotes-tmp");
    fs::write(&tmp, contents.as_bytes()).map_err(err(&path))?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("{path}: {e}")
    })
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

#[tauri::command]
fn app_paths(app: AppHandle) -> Result<AppPaths, String> {
    let config = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&config).map_err(|e| e.to_string())?;
    let docs = app
        .path()
        .document_dir()
        .or_else(|_| app.path().home_dir())
        .map_err(|e| e.to_string())?;
    Ok(AppPaths {
        config: config.to_string_lossy().into_owned(),
        default_vault: docs.join("ForgeNotes").to_string_lossy().into_owned(),
    })
}

/// Gzip `contents` to `path`, recording `original` (the source file's full path)
/// in the gzip header so versions of same-named files in different folders stay apart.
#[tauri::command]
fn gz_write(path: String, contents: String, original: String) -> Result<(), String> {
    ensure_parent(&path)?;
    let f = fs::File::create(&path).map_err(err(&path))?;
    let mut enc: GzEncoder<fs::File> = GzBuilder::new()
        .filename(original.into_bytes())
        .write(f, Compression::best());
    enc.write_all(contents.as_bytes()).map_err(err(&path))?;
    enc.finish().map_err(err(&path))?;
    Ok(())
}

#[tauri::command]
fn gz_read(path: String) -> Result<String, String> {
    let f = fs::File::open(&path).map_err(err(&path))?;
    let mut s = Vec::new();
    GzDecoder::new(f).read_to_end(&mut s).map_err(err(&path))?;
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
            let file = fs::File::open(&f.path).ok()?;
            let mut dec = GzDecoder::new(file);
            let mut b = [0u8; 1];
            let _ = dec.read(&mut b);
            let orig = dec
                .header()
                .and_then(|h| h.filename())
                .map(|n| String::from_utf8_lossy(n).into_owned())
                .unwrap_or_default();
            let same = if cfg!(windows) { orig.eq_ignore_ascii_case(&original) } else { orig == original };
            same.then(|| Version { path: f.path, name: f.name, original: orig, size: f.size, modified: f.modified })
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Files passed on the command line (e.g. "Open with…").
#[tauri::command]
fn startup_files() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| fs::canonicalize(&a).ok())
        .map(|p| {
            let s = p.to_string_lossy().into_owned();
            // canonicalize on Windows returns \\?\C:\... ; strip that prefix.
            s.strip_prefix(r"\\?\").map(str::to_owned).unwrap_or(s)
        })
        .collect()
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
    children: Vec<Entry>,
}

const NOTE_EXT: &[&str] = &["md", "markdown", "txt"];

fn walk(dir: &Path, depth: usize) -> Vec<Entry> {
    let Ok(rd) = fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<Entry> = rd
        .filter_map(|e| e.ok())
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|e| {
            let path: PathBuf = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            if path.is_dir() {
                let children = if depth > 0 { walk(&path, depth - 1) } else { vec![] };
                Some(Entry { name, path: path.to_string_lossy().into_owned(), dir: true, children })
            } else {
                let ext = path.extension()?.to_string_lossy().to_lowercase();
                NOTE_EXT.contains(&ext.as_str()).then(|| Entry {
                    name,
                    path: path.to_string_lossy().into_owned(),
                    dir: false,
                    children: vec![],
                })
            }
        })
        .collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out
}

/// Notes vault tree: folders and note files, up to 6 levels, hidden folders skipped.
#[tauri::command]
fn list_notes(path: String) -> Vec<Entry> {
    walk(Path::new(&path), 6)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_text,
            write_text,
            remove_file,
            make_dir,
            path_exists,
            list_dir,
            app_paths,
            gz_write,
            gz_read,
            list_versions,
            startup_files,
            print_window,
            list_notes
        ])
        .run(tauri::generate_context!())
        .expect("error while running ForgeNotes");
}
