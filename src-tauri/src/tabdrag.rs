//! A tab dragged out of its window, with a small picture of its contents under the pointer (#45).
//!
//! A page can't draw outside its window, and on Wayland a window can't follow the pointer. The
//! desktop's own drag and drop can do both: it carries the picture, and it tells the window the tab
//! is dropped on. Linux only; elsewhere `tab_drag_start` says no and the page shows the tab's name
//! (src/main.js), as it does when a picture can't be made.
use serde::Deserialize;

/// The part of the page to show, in its pixels, and the theme's colours (0 to 1).
#[derive(Deserialize)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Preview {
    name: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    bar: [f64; 3],
    text: [f64; 3],
    line: [f64; 3],
}

/// Starts the drag; the mouse button must be down. The page then hears "tab-drag-end" when it's over.
#[tauri::command]
pub async fn tab_drag_start(window: tauri::WebviewWindow, preview: Preview) -> bool {
    #[cfg(target_os = "linux")]
    {
        let (tx, mut rx) = tauri::async_runtime::channel(1);
        let from = window.clone();
        let asked = window.with_webview(move |wv| linux::start(wv.inner(), from, preview, move |ok| { let _ = tx.try_send(ok); }));
        asked.is_ok() && matches!(tokio::time::timeout(linux::PATIENCE * 2, rx.recv()).await, Ok(Some(true)))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, preview);
        false
    }
}

/// Lets tabs be dropped on a window.
pub fn watch(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    {
        let w = window.clone();
        let _ = window.with_webview(move |wv| linux::watch(&wv.inner(), w));
    }
    #[cfg(not(target_os = "linux"))]
    let _ = window;
}

#[cfg(target_os = "linux")]
mod linux {
    use super::Preview;
    use gtk::gdk::{self, DragAction, DragContext};
    use gtk::glib::{translate::ToGlibPtr, Propagation, SignalHandlerId};
    use gtk::{cairo, gio, prelude::*};
    use serde_json::{json, Value};
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::time::{Duration, Instant};
    use tauri::{Emitter, WebviewWindow};
    use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebView, WebViewExt};

    const TAB: &str = "application/x-forgepad-tab";
    /// A picture that takes longer than this comes too late: the page has gone on without it.
    pub const PATIENCE: Duration = Duration::from_millis(500);
    const WIDTH: f64 = 380.0;
    const HEIGHT: f64 = 260.0;
    const BAR: f64 = 28.0;
    /// Where the pointer is in the picture: above its corner, so the tab bar under the pointer, with the
    /// line where the tab would go, stays in view.
    const HOLD: (i32, i32) = (-10, -22);

    struct Drag {
        begun: Instant,
        /// It has been over one of our windows, so the desktop did take it.
        felt: bool,
        landed: Option<Value>,
        let_go: bool,
        cancelled: bool,
    }
    impl Drag {
        fn end(self) -> Value {
            if let Some(at) = self.landed {
                return at;
            }
            // A quick flick: the button was up again before the desktop had the drag, which it then
            // drops at once. The page knows where the tab was let go.
            let missed = !self.felt && !self.let_go && self.begun.elapsed() < PATIENCE;
            json!({ "what": if self.cancelled { "cancel" } else if self.let_go { "out" } else if missed { "missed" } else { "cancel" } })
        }
    }

    // GTK calls all of this on the main thread.
    thread_local! {
        static DRAG: RefCell<Option<Drag>> = const { RefCell::new(None) };
        /// The press that is being held, and in which window.
        static PRESS: RefCell<Option<(String, gdk::Event)>> = const { RefCell::new(None) };
    }
    fn with_drag(f: impl FnOnce(&mut Drag)) {
        DRAG.with(|d| if let Some(d) = d.borrow_mut().as_mut() { f(d) });
    }
    fn is_tab(ctx: &DragContext) -> bool {
        DRAG.with(|d| d.borrow().is_some()) && ctx.list_targets().iter().any(|t| t.name() == TAB)
    }

    pub fn watch(web: &WebView, window: WebviewWindow) {
        let label = window.label().to_string();
        web.connect_button_press_event(move |_, e| {
            if e.button() == 1 {
                PRESS.with(|p| *p.borrow_mut() = Some((label.clone(), (**e).clone())));
            }
            Propagation::Proceed
        });
        web.connect_button_release_event(|_, e| {
            if e.button() == 1 {
                PRESS.with(|p| p.borrow_mut().take());
            }
            Propagation::Proceed
        });

        // `true` keeps these from WebKit, which would take the tab for something to put in the page.
        let w = window.clone();
        web.connect_drag_motion(move |_, ctx, x, y, time| {
            if !is_tab(ctx) {
                return false;
            }
            with_drag(|d| d.felt = true);
            ctx.drag_status(DragAction::MOVE, time);
            let _ = w.emit_to(w.label(), "tab-drag-over", json!({ "x": x, "y": y }));
            true
        });
        let w = window.clone();
        web.connect_drag_leave(move |_, ctx, _| {
            if is_tab(ctx) {
                let _ = w.emit_to(w.label(), "tab-drag-over", Value::Null);
            }
        });
        web.connect_drag_drop(move |_, ctx, x, y, time| {
            if !is_tab(ctx) {
                return false;
            }
            with_drag(|d| d.landed = Some(json!({ "what": "window", "label": window.label(), "x": x, "y": y })));
            ctx.drag_finish(true, false, time);
            true
        });
    }

    pub fn start(web: WebView, window: WebviewWindow, preview: Preview, done: impl Fn(bool) + 'static) {
        let asked = Instant::now();
        let image = web.clone();
        web.snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, None::<&gio::Cancellable>, move |shot| {
            let picture = shot.ok().and_then(|s| cairo::ImageSurface::try_from(s).ok()).and_then(|s| draw(&image, &s, &preview).ok());
            done(match picture {
                Some(p) if asked.elapsed() < PATIENCE => begin(&image, window, &p),
                _ => false,
            });
        });
    }

    fn round(c: &cairo::Context, w: f64, h: f64, r: f64) {
        use std::f64::consts::{FRAC_PI_2, PI};
        c.new_sub_path();
        c.arc(w - r, r, r, -FRAC_PI_2, 0.0);
        c.arc(w - r, h - r, r, 0.0, FRAC_PI_2);
        c.arc(r, h - r, r, FRAC_PI_2, PI);
        c.arc(r, r, r, PI, PI + FRAC_PI_2);
        c.close_path();
    }

    /// The picture: a title bar with the file's name over the document, made small.
    fn draw(web: &WebView, shot: &cairo::ImageSurface, p: &Preview) -> Result<cairo::ImageSurface, cairo::Error> {
        let k = (WIDTH / p.w.max(1.0)).min(1.0);
        let (w, h) = ((p.w * k).round().max(120.0), (p.h * k).min(HEIGHT).round() + BAR);
        // Drawn for the sharpest monitor, and marked with that scale: its size on screen is then the
        // same on every monitor, whatever their scales.
        let display = web.display();
        let scale = (0..display.n_monitors()).filter_map(|i| display.monitor(i)).map(|m| m.scale_factor()).max().unwrap_or(1).max(1);
        let out = cairo::ImageSurface::create(cairo::Format::ARgb32, w as i32 * scale, h as i32 * scale)?;
        out.set_device_scale(scale as f64, scale as f64);
        let c = cairo::Context::new(&out)?;
        round(&c, w, h, 8.0);
        c.clip();
        c.set_source_rgb(p.bar[0], p.bar[1], p.bar[2]);
        c.paint()?;

        c.save()?;
        c.rectangle(0.0, BAR, w, h - BAR);
        c.clip();
        c.translate(0.0, BAR);
        c.scale(k, k);
        c.translate(-p.x, -p.y);
        // The snapshot has the screen's own pixels; the page's are what `p` is in.
        let to_page = web.allocated_width() as f64 / (shot.width() as f64 / shot.device_scale().0);
        c.scale(to_page, to_page);
        c.set_source_surface(shot, 0.0, 0.0)?;
        c.source().set_filter(cairo::Filter::Best);
        c.paint()?;
        c.restore()?;

        let layout = web.create_pango_layout(Some(&p.name));
        layout.set_width((w as i32 - 24) * gtk::pango::SCALE);
        layout.set_ellipsize(gtk::pango::EllipsizeMode::Middle);
        c.set_source_rgb(p.text[0], p.text[1], p.text[2]);
        c.move_to(12.0, (BAR - layout.pixel_size().1 as f64) / 2.0);
        show_text(&c, &layout);

        c.set_source_rgb(p.line[0], p.line[1], p.line[2]);
        c.set_line_width(1.0);
        c.move_to(0.0, BAR - 0.5);
        c.line_to(w, BAR - 0.5);
        c.stroke()?;
        c.set_line_width(2.0); // half of it is clipped away
        round(&c, w, h, 8.0);
        c.stroke()?;
        drop(c);
        out.flush();
        Ok(out)
    }

    fn show_text(c: &cairo::Context, layout: &gtk::pango::Layout) {
        // pangocairo is what GTK draws text with, so it is always there.
        #[link(name = "pangocairo-1.0")]
        extern "C" {
            fn pango_cairo_show_layout(cr: *mut cairo::ffi::cairo_t, layout: *mut gtk::pango::ffi::PangoLayout);
        }
        // SAFETY: both are alive, and used on the main thread.
        unsafe { pango_cairo_show_layout(c.to_raw_none(), layout.to_glib_none().0) }
    }

    fn begin(web: &WebView, window: WebviewWindow, picture: &cairo::ImageSurface) -> bool {
        // Let go meanwhile, or another drag is on.
        let Some((label, press)) = PRESS.with(|p| p.borrow().clone()) else { return false };
        if label != window.label() || DRAG.with(|d| d.borrow().is_some()) {
            return false;
        }
        // From the window rather than the web view, which has drags of its own to look after.
        let Some(top) = web.toplevel() else { return false };
        let targets = gtk::TargetList::new(&[gtk::TargetEntry::new(TAB, gtk::TargetFlags::SAME_APP, 0)]);
        DRAG.with(|d| *d.borrow_mut() = Some(Drag { begun: Instant::now(), felt: false, landed: None, let_go: false, cancelled: false }));
        let Some(ctx) = top.drag_begin_with_coordinates(&targets, DragAction::MOVE, 1, Some(&press), -1, -1) else {
            DRAG.with(|d| d.borrow_mut().take());
            return false;
        };
        let icon = gtk::Image::from_surface(Some(picture));
        icon.show();
        ctx.drag_set_icon_widget(&icon, HOLD.0, HOLD.1);

        // Wayland gives no reason when a drag ends without a drop, but only a tab that was let go
        // has had "drop performed": without it, the drag was cancelled with Esc.
        ctx.connect_drop_performed(|_, _| with_drag(|d| d.let_go = true));
        let signals: Rc<RefCell<Vec<SignalHandlerId>>> = Rc::default();
        let failed = top.connect_drag_failed(|_, _, why| {
            with_drag(|d| match why {
                gtk::DragResult::UserCancelled => d.cancelled = true,
                gtk::DragResult::NoTarget => d.let_go = true,
                _ => {}
            });
            Propagation::Stop // the picture doesn't fly back: the tab may be getting its own window
        });
        let mine = signals.clone();
        let ended = top.connect_drag_end(move |top, _| {
            for id in mine.borrow_mut().drain(..) {
                top.disconnect(id);
            }
            if let Some(d) = DRAG.with(|d| d.borrow_mut().take()) {
                let _ = window.emit_to(window.label(), "tab-drag-end", d.end());
            }
        });
        signals.borrow_mut().extend([failed, ended]);

        // The desktop has the mouse now, so the page never hears that the button was let go. Without
        // this it would go on as if it was held, and select text wherever the mouse went.
        let release = press.clone();
        // SAFETY: `release` is this function's own copy of a button event.
        unsafe {
            let e = ToGlibPtr::<*const gdk::ffi::GdkEvent>::to_glib_none(&release).0 as *mut gdk::ffi::GdkEvent;
            (*e).type_ = gdk::ffi::GDK_BUTTON_RELEASE;
            (*e).button.state |= gdk::ffi::GDK_BUTTON1_MASK;
        }
        web.event(&release);
        true
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn how_a_drag_ended() {
            let new = || Drag { begun: Instant::now(), felt: false, landed: None, let_go: false, cancelled: false };
            let what = |d: Drag| d.end()["what"].as_str().unwrap().to_string();
            assert_eq!(what(Drag { felt: true, let_go: true, landed: Some(json!({ "what": "window" })), ..new() }), "window");
            assert_eq!(what(Drag { felt: true, let_go: true, ..new() }), "out");
            // Esc: X11 says so, Wayland only leaves out "drop performed".
            assert_eq!(what(Drag { let_go: true, cancelled: true, ..new() }), "cancel");
            assert_eq!(what(Drag { felt: true, ..new() }), "cancel");
            // Let go before the desktop had it.
            assert_eq!(what(new()), "missed");
        }
    }
}
