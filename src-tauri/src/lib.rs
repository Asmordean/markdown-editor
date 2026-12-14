use base64::Engine;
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


// ------------------------------------------------------------------ Find in Files

#[derive(serde::Serialize)]
struct Hit {
    line: usize,
    col: usize,
    len: usize,
    text: String,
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
}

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

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Searches every text file under `root` (hidden folders, node_modules and the like
/// skipped; binary and >4 MB files skipped). `exts` limits to extensions, e.g. ["md","txt"].
/// Columns are UTF-16 offsets so the editor can use them directly.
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
        let mut res = SearchResult { files: vec![], total: 0, scanned: 0, truncated: false };
        for p in paths {
            let Ok(md) = fs::metadata(&p) else { continue };
            if md.len() > 4 * 1024 * 1024 {
                continue;
            }
            let Ok(bytes) = fs::read(&p) else { continue };
            if bytes.iter().take(8000).any(|&b| b == 0) {
                continue;
            }
            res.scanned += 1;
            let text = String::from_utf8_lossy(&bytes);
            let mut hits = Vec::new();
            for (i, line) in text.lines().enumerate() {
                for m in re.find_iter(line) {
                    if m.start() == m.end() {
                        continue;
                    }
                    let shown: String = line.chars().take(300).collect();
                    hits.push(Hit {
                        line: i + 1,
                        col: utf16_len(&line[..m.start()]),
                        len: utf16_len(m.as_str()),
                        text: shown,
                    });
                    res.total += 1;
                    if res.total >= max_hits {
                        break;
                    }
                }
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
            list_notes,
            search_files,
            stat_files,
            write_base64,
            copy_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running ForgeNotes");
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn search_and_gzip() {
        let root = std::env::temp_dir().join("forgenotes-test");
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
        gz_write(r("v/a_1.gz"), "hello".into(), "/x/a.md".into()).unwrap();
        gz_write(r("v/a_2.gz"), "hello2".into(), "/y/a.md".into()).unwrap();
        assert_eq!(gz_read(r("v/a_1.gz")).unwrap(), "hello");
        let v = list_versions(r("v"), "a".into(), "/x/a.md".into());
        assert_eq!(v.len(), 1);
    }
}
