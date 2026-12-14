use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// Where the hot-exit session lives (per-user app data folder).
fn session_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("session.json"))
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| format!("{path}: {e}"))?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
fn write_text(path: String, contents: String) -> Result<(), String> {
    // Write to a temp file first, then rename, so a crash never leaves a half-written file.
    let tmp = format!("{path}.fieldnotes-tmp");
    fs::write(&tmp, contents.as_bytes()).map_err(|e| format!("{path}: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("{path}: {e}")
    })
}

#[tauri::command]
fn load_session(app: AppHandle) -> Result<Option<String>, String> {
    let p = session_path(&app)?;
    if !p.exists() {
        return Ok(None);
    }
    fs::read_to_string(p).map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_session(app: AppHandle, json: String) -> Result<(), String> {
    let p = session_path(&app)?;
    let tmp = p.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

/// Opens the system print dialog for the main window. The page swaps in a
/// light, print-only copy of the document first (see print.js). On Windows the
/// dialog offers "Microsoft Print to PDF"; on Linux, "Print to File" (PDF).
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

fn walk(dir: &std::path::Path, depth: usize) -> Vec<Entry> {
    let Ok(rd) = fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<Entry> = rd
        .filter_map(|e| e.ok())
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|e| {
            let path = e.path();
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

/// Notes vault: folders and note files under `path`, up to 6 levels deep.
#[tauri::command]
fn list_notes(path: String) -> Vec<Entry> {
    walk(std::path::Path::new(&path), 6)
}

/// Files passed on the command line (e.g. "Open with…").
#[tauri::command]
fn startup_files() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| fs::canonicalize(&a).ok())
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_text,
            write_text,
            load_session,
            save_session,
            startup_files,
            print_window,
            list_notes
        ])
        .run(tauri::generate_context!())
        .expect("error while running Field Notes");
}
