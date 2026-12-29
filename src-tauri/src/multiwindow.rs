//! Several ForgePad windows (#45). They share one process, so this keeps what they need to know
//! about each other: which windows there are, which was used last, and which files each has open.
//! The pages talk to each other directly with Tauri events (src/platform.js, `askWindow`).
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use tauri::webview::{NewWindowFeatures, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

#[derive(Default)]
struct Win {
    label: String,
    /// When it last had the focus, by State::clock.
    used: u64,
    /// The session file it keeps its tabs in (src/storage.js); None until its page has started.
    session: Option<String>,
    /// The closed window it was opened to bring back.
    restores: Option<String>,
    /// What its page should start with (a tab, a closed window to bring back), until it asks.
    init: Option<Value>,
    /// The files open in it for editing (not its read-only copies).
    files: Vec<String>,
    name: String,
    tabs: usize,
}

#[derive(Default)]
struct State {
    list: Vec<Win>,
    clock: u64,
    made: u32,
    wayland: bool,
    /// The windows whose focused editor may be offered "Paste as image".
    picture_paste: HashSet<String>,
}

#[derive(Default)]
pub struct Windows(Mutex<State>);

/// How two spellings of a path are compared: as src/platform.js samePath does.
fn key(path: &str) -> String {
    if cfg!(windows) { path.replace('/', "\\").to_lowercase() } else { path.to_string() }
}

impl State {
    fn win(&mut self, label: &str) -> &mut Win {
        let i = self.list.iter().position(|w| w.label == label).unwrap_or_else(|| {
            self.list.push(Win { label: label.into(), ..Default::default() });
            self.list.len() - 1
        });
        &mut self.list[i]
    }
    fn touch(&mut self, label: &str) {
        self.clock += 1;
        let now = self.clock;
        self.win(label).used = now;
    }
    /// Has a window's page started? Until then, ForgePad may still be asking for a vault or a passphrase.
    fn started(&self) -> bool {
        self.list.iter().any(|w| w.session.is_some())
    }
    fn owner(&self, path: &str) -> Option<&Win> {
        let k = key(path);
        self.list.iter().find(|w| w.files.iter().any(|f| key(f) == k))
    }
    /// The window used last, of those whose pages have started (or of all, when none has).
    fn last(&self) -> Option<&Win> {
        self.list.iter().max_by_key(|w| (w.session.is_some(), w.used))
    }
    /// Which window each file should open in: the one that has it, else the one used last.
    fn route(&self, files: Vec<String>) -> Vec<(String, Vec<String>)> {
        let mut out: Vec<(String, Vec<String>)> = vec![];
        for f in files {
            let Some(w) = self.owner(&f).or_else(|| self.last()) else { continue };
            match out.iter_mut().find(|(l, _)| *l == w.label) {
                Some((_, list)) => list.push(f),
                None => out.push((w.label.clone(), vec![f])),
            }
        }
        out
    }
}

impl Windows {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn set_picture_paste(&self, label: &str, on: bool) {
        let mut s = self.lock();
        if on { s.picture_paste.insert(label.into()); } else { s.picture_paste.remove(label); }
    }
    pub fn picture_paste(&self, label: &str) -> bool {
        self.lock().picture_paste.contains(label)
    }
}

/// In setup, on the main thread.
pub fn setup(app: &AppHandle) {
    let state = app.state::<Windows>();
    let mut s = state.lock();
    s.touch("main");
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::ObjectExt;
        s.wayland = gtk::gdk::Display::default().is_some_and(|d| d.type_().name().contains("Wayland"));
    }
}

pub fn on_event(window: &tauri::Window, event: &WindowEvent) {
    let state = window.state::<Windows>();
    if let Some((owner, name)) = float_of(window.label()) {
        match event {
            WindowEvent::Focused(true) => state.lock().touch(owner),
            // Its page decides: some questions need an answer.
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.emit_to(owner, "float-close", name);
            }
            _ => {}
        }
        return;
    }
    match event {
        WindowEvent::Focused(true) => state.lock().touch(window.label()),
        WindowEvent::Destroyed => {
            let mut s = state.lock();
            s.list.retain(|w| w.label != window.label());
            s.picture_paste.remove(window.label());
            drop(s);
            for w in floats(window.app_handle(), window.label()) {
                let _ = w.destroy();
            }
        }
        _ => {}
    }
}

fn to_front(w: &WebviewWindow) {
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}

/// ForgePad was started again. By itself, that opens a new, empty window. Files it was started with go
/// to the window that has them open, or to the one used last (#38, #45).
pub fn started_again(app: &AppHandle, files: Vec<String>) {
    let state = app.state::<Windows>();
    if files.is_empty() && state.lock().started() {
        let app = app.clone();
        // Not here: on Windows this runs in an event handler, where making a window would lock up.
        tauri::async_runtime::spawn(async move {
            match window_open(app.clone(), serde_json::json!({}), None, false, true).await {
                Ok(label) => window_focus(app, label),
                Err(e) => eprintln!("could not open a new window: {e}"),
            }
        });
        return;
    }
    let (routes, last) = {
        let s = state.lock();
        (s.route(files), s.last().map(|w| w.label.clone()))
    };
    let front = routes.last().map(|(l, _)| l.clone()).or(last);
    for (label, files) in routes {
        let _ = app.emit_to(label.as_str(), "open-files", files);
    }
    if let Some(w) = front.and_then(|l| app.get_webview_window(&l)) {
        to_front(&w);
    }
}

/// What a window's page starts with; null for the window ForgePad starts with.
#[tauri::command]
pub fn window_init(window: WebviewWindow, state: tauri::State<Windows>) -> Option<Value> {
    if window.label() == "main" {
        return None;
    }
    let mut s = state.lock();
    let w = s.win(window.label());
    let init = w.init.take();
    // A page that is loaded again (while developing) brings back its own tabs.
    w.init = w.session.as_ref().map(|id| serde_json::json!({ "restore": id }));
    Some(init.unwrap_or_else(|| serde_json::json!({})))
}

/// A page says what it has open, whenever that changes.
#[tauri::command]
pub fn window_report(window: WebviewWindow, state: tauri::State<Windows>, session: String, name: String, tabs: usize, files: Vec<String>) {
    let mut s = state.lock();
    let w = s.win(window.label());
    if window.label() != "main" {
        w.init = Some(serde_json::json!({ "restore": session }));
    }
    w.session = Some(session);
    w.name = name;
    w.tabs = tabs;
    w.files = files;
}

#[derive(Serialize)]
pub struct Info {
    label: String,
    name: String,
    tabs: usize,
    session: Option<String>,
    /// The oldest window does what only one should, such as the scheduled sync.
    first: bool,
    own: bool,
}

/// Every window, the one used last first.
#[tauri::command]
pub fn window_list(window: WebviewWindow, state: tauri::State<Windows>) -> Vec<Info> {
    let s = state.lock();
    let mut order: Vec<(usize, &Win)> = s.list.iter().enumerate().collect();
    order.sort_by_key(|(_, w)| std::cmp::Reverse(w.used));
    order
        .into_iter()
        .map(|(i, w)| Info { label: w.label.clone(), name: w.name.clone(), tabs: w.tabs, session: w.session.clone(), first: i == 0, own: w.label == window.label() })
        .collect()
}

/// The other window that has a file open for editing.
#[tauri::command]
pub fn file_owner(window: WebviewWindow, state: tauri::State<Windows>, path: String) -> Option<String> {
    state.lock().owner(&path).filter(|w| w.label != window.label()).map(|w| w.label.clone())
}

#[tauri::command]
pub fn window_focus(app: AppHandle, label: String) {
    if let Some(w) = app.get_webview_window(&label) {
        to_front(&w);
    }
}

/// Opens a window whose page starts with `init`. With `session`, a window that already shows that
/// session comes to the front instead. `at_cursor` puts it where a tab was dropped. Async, because
/// on Windows making a window in a command that isn't would lock up.
#[tauri::command]
pub async fn window_open(app: AppHandle, init: Value, session: Option<String>, at_cursor: bool, focus: bool) -> Result<String, String> {
    let label = {
        let state = app.state::<Windows>();
        let mut s = state.lock();
        if let Some(live) = session.as_ref().and_then(|id| s.list.iter().find(|w| w.session.as_ref().or(w.restores.as_ref()) == Some(id))) {
            let label = live.label.clone();
            drop(s);
            window_focus(app.clone(), label.clone());
            return Ok(label);
        }
        s.made += 1;
        let label = format!("w-{}", s.made);
        let w = s.win(&label);
        w.init = Some(init);
        w.restores = session;
        label
    };
    let w = match make(&app, &label, focus) {
        Ok(w) => w,
        Err(e) => {
            app.state::<Windows>().lock().list.retain(|w| w.label != label);
            return Err(e.to_string());
        }
    };
    if at_cursor && !app.state::<Windows>().lock().wayland {
        if let Ok(p) = app.cursor_position() {
            let _ = w.set_position(PhysicalPosition::new(p.x as i32 - 120, p.y as i32 - 16));
        }
    }
    crate::dress_window(&w);
    Ok(label)
}

/// Makes one of ForgePad's windows. Its page may open floating windows for its dialogs (src/float.js).
pub fn make(app: &AppHandle, label: &str, focus: bool) -> tauri::Result<WebviewWindow> {
    let mut config = app.config().app.windows.first().cloned().ok_or(tauri::Error::WindowNotFound)?;
    config.label = label.into();
    config.focus = focus;
    let (handle, owner) = (app.clone(), label.to_string());
    WebviewWindowBuilder::from_config(app, &config)?.on_new_window(move |url, features| float(&handle, &owner, &url, features)).build()
}

/// A floating window, for `window.open("about:blank#name")`: empty, and filled by the page that opened it, whose
/// process it shares. It stays above that page's window, and shows when float_set says so.
fn float(app: &AppHandle, owner: &str, url: &tauri::Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    let name = url.fragment().unwrap_or("").to_string();
    if url.scheme() != "about" || url.path() != "blank" || name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric()) {
        return NewWindowResponse::Deny;
    }
    let made = (|| {
        let parent = app.get_webview_window(owner).ok_or(tauri::Error::WindowNotFound)?;
        let (handle, to) = (app.clone(), owner.to_string());
        let builder = WebviewWindowBuilder::new(app, float_label(owner, &name), WebviewUrl::External(url.clone()))
            .window_features(features)
            .title("ForgePad")
            .theme(parent.theme().ok())
            .visible(false)
            .maximizable(false)
            .minimizable(false)
            .skip_taskbar(true)
            .browser_accelerator_keys(false) // F5 would empty it
            .on_navigation(|to| to.scheme() == "about")
            // Loading its empty page can throw away what was put in before.
            .on_page_load(move |_, load| {
                if load.event() == PageLoadEvent::Finished {
                    let _ = handle.emit_to(to.as_str(), "float-loaded", &name);
                }
            })
            .parent(&parent)?;
        builder.build()
    })();
    match made {
        Ok(window) => {
            crate::dress_float(&window);
            NewWindowResponse::Create { window }
        }
        Err(e) => {
            eprintln!("could not open a floating window: {e}");
            NewWindowResponse::Deny
        }
    }
}

fn float_label(owner: &str, name: &str) -> String {
    format!("float-{owner}-{name}")
}
/// The window a floating one belongs to, and its name there.
fn float_of(label: &str) -> Option<(&str, &str)> {
    label.strip_prefix("float-")?.rsplit_once('-')
}
/// The floating windows of a window.
pub fn floats(app: &AppHandle, owner: &str) -> Vec<WebviewWindow> {
    app.webview_windows().into_iter().filter(|(l, _)| float_of(l).is_some_and(|(o, _)| o == owner)).map(|(_, w)| w).collect()
}

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
#[derive(Default)]
pub struct FloatSet {
    title: Option<String>,
    /// Of the page in it.
    size: Option<(f64, f64)>,
    /// The colour behind the page, so that it doesn't flash white.
    colour: Option<(u8, u8, u8)>,
    show: bool,
    focus: bool,
    /// Where it was put before (float_place). Used while that's still on a screen.
    place: Option<(i32, i32)>,
    /// Otherwise it goes in the middle of its window, or of this other floating one…
    over: Option<String>,
    /// …or, if there's room, next to its window, so that it covers nothing.
    beside: bool,
}

#[tauri::command]
pub fn float_set(window: WebviewWindow, name: String, set: FloatSet) -> Result<(), String> {
    let app = window.app_handle();
    let w = app.get_webview_window(&float_label(window.label(), &name)).ok_or("no such window")?;
    let done = (|| {
        if let Some(t) = &set.title {
            w.set_title(t)?;
        }
        if let Some((r, g, b)) = set.colour {
            w.set_background_color(Some(tauri::window::Color(r, g, b, 255)))?;
        }
        if let Some((x, y)) = set.size {
            w.set_size(tauri::LogicalSize::new(x, y))?;
        }
        if set.show {
            // On Wayland, only the desktop decides where windows go.
            if !app.state::<Windows>().lock().wayland {
                if let Some((x, y)) = place(&window, &w, &set)? {
                    w.set_position(PhysicalPosition::new(x, y))?;
                }
            }
            w.show()?;
        }
        if set.focus {
            w.set_focus()?;
        }
        Ok::<_, tauri::Error>(())
    })();
    done.map_err(|e| e.to_string())
}

/// A rectangle on the desktop: left, top, width, height.
type Area = (i32, i32, i32, i32);

fn place(owner: &WebviewWindow, w: &WebviewWindow, set: &FloatSet) -> tauri::Result<Option<(i32, i32)>> {
    let screens: Vec<Area> = owner.available_monitors()?.iter().map(|m| { let a = m.work_area(); (a.position.x, a.position.y, a.size.width as i32, a.size.height as i32) }).collect();
    if let Some((x, y)) = set.place {
        if screens.iter().any(|s| holds(s, x + 60, y + 15)) {
            return Ok(Some((x, y)));
        }
    }
    let other = set.over.as_ref().and_then(|n| owner.app_handle().get_webview_window(&float_label(owner.label(), n)));
    let (at, size, frame, page) = (other.as_ref().unwrap_or(owner).outer_position()?, other.as_ref().unwrap_or(owner).outer_size()?, owner.outer_size()?, owner.inner_size()?);
    let scale = owner.scale_factor()?;
    let (x, y) = match set.size {
        Some((x, y)) => ((x * scale) as i32, (y * scale) as i32),
        None => { let s = w.inner_size()?; (s.width as i32, s.height as i32) }
    };
    // Its frame isn't known until it shows, but it's like its window's.
    let me = (x + frame.width.saturating_sub(page.width) as i32, y + frame.height.saturating_sub(page.height) as i32);
    Ok(default_place((at.x, at.y, size.width as i32, size.height as i32), me, &screens, set.beside))
}

fn holds(s: &Area, x: i32, y: i32) -> bool {
    x >= s.0 && y >= s.1 && x < s.0 + s.2 && y < s.1 + s.3
}

/// Where a floating window of a size goes when it has no place of its own: the middle of `over`, or beside it.
fn default_place(over: Area, me: (i32, i32), screens: &[Area], beside: bool) -> Option<(i32, i32)> {
    let mid = (over.0 + over.2 / 2, over.1 + over.3 / 2);
    let s = screens.iter().find(|s| holds(s, mid.0, mid.1)).or(screens.first())?;
    let keep = |x: i32, y: i32| (x.min(s.0 + s.2 - me.0).max(s.0), y.min(s.1 + s.3 - me.1).max(s.1));
    if !beside {
        return Some(keep(mid.0 - me.0 / 2, mid.1 - me.1 / 2));
    }
    let (right, y) = (over.0 + over.2, over.1 + over.3 - me.1 - 40);
    let x = if right + me.0 <= s.0 + s.2 { right } else if over.0 - me.0 >= s.0 { over.0 - me.0 } else { right - me.0 - 34 };
    Some(keep(x, y))
}

/// Where a floating window is on the desktop; None on Wayland, which doesn't say.
#[tauri::command]
pub fn float_place(window: WebviewWindow, state: tauri::State<Windows>, name: String) -> Option<(i32, i32)> {
    if state.lock().wayland {
        return None;
    }
    let at = window.app_handle().get_webview_window(&float_label(window.label(), &name))?.outer_position().ok()?;
    Some((at.x, at.y))
}

/// Moves a floating window up or down when it covers a part of its window's page: left, top, right, bottom.
#[tauri::command]
pub fn float_keep_off(window: WebviewWindow, state: tauri::State<Windows>, name: String, area: (f64, f64, f64, f64)) -> Option<()> {
    if state.lock().wayland {
        return None;
    }
    let w = window.app_handle().get_webview_window(&float_label(window.label(), &name))?;
    let (page, scale) = (window.inner_position().ok()?, window.scale_factor().ok()?);
    let (at, size) = (w.outer_position().ok()?, w.outer_size().ok()?);
    let (width, height) = (size.width as i32, size.height as i32);
    let dx = |v: f64| page.x + (v * scale) as i32;
    let dy = |v: f64| page.y + (v * scale) as i32;
    let (left, top, right, bottom) = (dx(area.0), dy(area.1), dx(area.2), dy(area.3));
    if right < at.x || left > at.x + width || bottom < at.y || top > at.y + height {
        return None;
    }
    let gap = (24.0 * scale) as i32;
    let screen = window.available_monitors().ok()?.into_iter().map(|m| *m.work_area()).find(|a| holds(&(a.position.x, a.position.y, a.size.width as i32, a.size.height as i32), left, top))?;
    let below = bottom + gap;
    let y = if below + height <= screen.position.y + screen.size.height as i32 { below } else { (top - gap - height).max(screen.position.y) };
    w.set_position(PhysicalPosition::new(at.x, y)).ok()
}

/// Closes a floating window and returns where it was. With `back`, its window (or the floating one of that name) gets the focus.
#[tauri::command]
pub fn float_close(window: WebviewWindow, state: tauri::State<Windows>, name: String, back: Option<String>) -> Option<(i32, i32)> {
    let at = float_place(window.clone(), state, name.clone());
    let app = window.app_handle();
    if let Some(b) = back {
        // First, or Windows brings some other program to the front.
        let _ = app.get_webview_window(&float_label(window.label(), &b)).unwrap_or_else(|| window.clone()).set_focus();
    }
    if let Some(w) = app.get_webview_window(&float_label(window.label(), &name)) {
        let _ = w.destroy();
    }
    at
}

#[derive(Serialize)]
pub struct UnderCursor {
    /// False on Wayland, which doesn't tell programs where their windows are.
    known: bool,
    label: Option<String>,
    /// The pointer in that window, in its page's pixels.
    x: f64,
    y: f64,
}

/// The other ForgePad window the mouse pointer is over.
#[tauri::command]
pub fn window_under_cursor(window: WebviewWindow, state: tauri::State<Windows>) -> UnderCursor {
    let mut out = UnderCursor { known: false, label: None, x: 0.0, y: 0.0 };
    let app = window.app_handle();
    let (wayland, mut order) = {
        let s = state.lock();
        (s.wayland, s.list.iter().map(|w| (w.used, w.label.clone())).collect::<Vec<_>>())
    };
    let Ok(p) = app.cursor_position() else { return out };
    if wayland {
        return out;
    }
    out.known = true;
    order.sort_by_key(|(used, _)| std::cmp::Reverse(*used)); // of two that overlap, the one used last is on top
    for (_, label) in order {
        if label == window.label() {
            continue;
        }
        let Some(w) = app.get_webview_window(&label) else { continue };
        if !w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false) {
            continue;
        }
        let (Ok(at), Ok(size), Ok(inner)) = (w.outer_position(), w.outer_size(), w.inner_position()) else { continue };
        let (dx, dy) = (p.x - at.x as f64, p.y - at.y as f64);
        if dx >= 0.0 && dy >= 0.0 && dx < size.width as f64 && dy < size.height as f64 {
            let scale = w.scale_factor().unwrap_or(1.0);
            out.x = (p.x - inner.x as f64) / scale;
            out.y = (p.y - inner.y as f64) / scale;
            out.label = Some(label);
            break;
        }
    }
    out
}

/// Puts a window's changed settings in settings.json and leaves the rest as it is, so a window
/// can't undo what another one changed. `all` is used when there is no readable file.
fn merge(old: Option<&str>, changes: Map<String, Value>, removed: &[String], all: Map<String, Value>) -> Map<String, Value> {
    let Some(mut now) = old.and_then(|t| serde_json::from_str::<Map<String, Value>>(t).ok()) else { return all };
    for k in removed {
        now.remove(k);
    }
    now.extend(changes);
    now
}

#[tauri::command]
pub fn merge_settings(path: String, changes: Map<String, Value>, removed: Vec<String>, all: Map<String, Value>) -> Result<(), String> {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let old = std::fs::read_to_string(&path).ok();
    let text = serde_json::to_string_pretty(&merge(old.as_deref(), changes, &removed, all)).map_err(|e| e.to_string())?;
    crate::ensure_parent(&path)?;
    crate::write_atomic(Path::new(&path), text.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn settings_from_two_windows() {
        let file = r#"{"theme":"dark","wrap":false,"old":1}"#;
        let all = map(serde_json::json!({"theme":"dark","wrap":true}));
        // This window changed only `wrap`; the theme another window just wrote stays.
        let now = merge(Some(&file.replace("dark", "light")), map(serde_json::json!({"wrap":true})), &["old".into()], all.clone());
        assert_eq!(Value::Object(now), serde_json::json!({"theme":"light","wrap":true}));
        assert_eq!(merge(None, Map::new(), &[], all.clone()), all);
        assert_eq!(merge(Some("{half a fi"), Map::new(), &[], all.clone()), all);
    }

    #[test]
    fn files_go_to_their_window_or_the_last_used() {
        let mut s = State::default();
        s.touch("main");
        s.touch("w-1");
        for (l, f) in [("main", "/v/a.md"), ("w-1", "/v/b.md")] {
            let w = s.win(l);
            w.session = Some(l.into());
            w.files = vec![f.into()];
        }
        let r = s.route(vec!["/v/a.md".into(), "/v/new.md".into(), "/v/b.md".into()]);
        assert_eq!(r, vec![("main".into(), vec!["/v/a.md".to_string()]), ("w-1".into(), vec!["/v/new.md".into(), "/v/b.md".into()])]);
        s.touch("main");
        assert_eq!(s.route(vec!["/v/new.md".into()])[0].0, "main");
        // A window whose page hasn't started can't take files yet.
        s.touch("w-2");
        assert_eq!(s.route(vec!["/v/new.md".into()])[0].0, "main");
    }

    #[test]
    fn where_floating_windows_go() {
        let screens = [(0, 0, 1920, 1040), (1920, 0, 2560, 1400)];
        assert_eq!(default_place((100, 100, 1000, 800), (400, 200), &screens, false), Some((400, 400)));
        // Next to the window: right, else left, else over its lower right corner.
        assert_eq!(default_place((100, 100, 1000, 800), (560, 300), &screens, true), Some((1100, 560)));
        assert_eq!(default_place((3000, 100, 1400, 800), (560, 300), &screens, true), Some((2440, 560)));
        assert_eq!(default_place((0, 0, 1920, 1040), (560, 300), &screens, true), Some((1326, 700)));
        // Never off the screen its window is on, even when that window hangs over the edge.
        assert_eq!(default_place((-300, 900, 700, 500), (560, 300), &screens, false), Some((0, 740)));
        assert_eq!(float_of("float-w-2-f1"), Some(("w-2", "f1")));
        assert_eq!(float_of("w-2"), None);
    }

    #[test]
    fn starting_again_waits_for_the_first_window() {
        let mut s = State::default();
        s.touch("main");
        assert!(!s.started());
        s.win("main").session = Some(String::new());
        assert!(s.started());
    }
}
