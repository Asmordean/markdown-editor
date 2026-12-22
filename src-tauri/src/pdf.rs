//! Export as PDF: the window's print copy written to a file, with no print window. WebView2 does
//! it by itself; on Linux WebKitGTK prints to GTK's "Print to File" printer.
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Sender};
use std::time::Duration;

/// Paper and margins in inches.
#[derive(serde::Deserialize, Clone, Copy)]
pub struct Page {
    width: f64,
    height: f64,
    margin: f64,
}

type Done = Sender<Result<(), String>>;

/// A name beside `path` to write to first, so a failed export leaves an older PDF as it was.
fn part_of(path: &Path) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    path.with_file_name(format!(".{name}.{}.part", std::process::id()))
}

#[tauri::command]
pub async fn print_pdf(window: tauri::WebviewWindow, path: String, page: Page) -> Result<(), String> {
    let to = PathBuf::from(&path);
    if !to.is_absolute() {
        return Err("The PDF needs a full path.".into());
    }
    let part = part_of(&to);
    let (done, wait) = channel();
    let target = part.clone();
    window.with_webview(move |view| start(view, &target, page, done)).map_err(|e| e.to_string())?;
    let result = tauri::async_runtime::spawn_blocking(move || wait.recv_timeout(Duration::from_secs(120)))
        .await
        .map_err(|e| e.to_string())?
        .unwrap_or_else(|_| Err("Making the PDF took too long.".into()))
        .and_then(|_| match std::fs::metadata(&part) {
            Ok(m) if m.len() > 0 => std::fs::rename(&part, &to).map_err(|e| format!("{path}: {e}")),
            _ => Err("No PDF was written.".into()),
        });
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result
}

#[cfg(target_os = "linux")]
fn start(view: tauri::webview::PlatformWebview, path: &Path, page: Page, done: Done) {
    use gtk::{gio, glib, prelude::*};
    use webkit2gtk::{PrintOperation, PrintOperationExt};

    let setup = gtk::PageSetup::new();
    let points = 72.0;
    setup.set_paper_size(&gtk::PaperSize::new_custom("forgepad", "ForgePad", page.width * points, page.height * points, gtk::Unit::Points));
    // As in the page's own @page rule, which WebKitGTK leaves to the printer.
    setup.set_top_margin(page.margin, gtk::Unit::Inch);
    setup.set_bottom_margin(page.margin, gtk::Unit::Inch);
    setup.set_left_margin(page.margin, gtk::Unit::Inch);
    setup.set_right_margin(page.margin, gtk::Unit::Inch);

    let settings = gtk::PrintSettings::new();
    // GTK's file printer goes by its name in the user's language.
    settings.set_printer(&glib::dgettext(Some("gtk30"), "Print to File"));
    settings.set("output-file-format", Some("pdf"));
    settings.set("output-uri", Some(gio::File::for_path(path).uri().as_str()));

    let job = PrintOperation::new(&view.inner());
    job.set_page_setup(&setup);
    job.set_print_settings(&settings);
    // "finished" comes after "failed" too: the first message counts.
    let failed = done.clone();
    job.connect_failed(move |_, e| {
        let _ = failed.send(Err(e.to_string()));
    });
    // The job is kept until it's over.
    let keep = std::cell::RefCell::new(Some(job.clone()));
    job.connect_finished(move |_| {
        let _ = done.send(Ok(()));
        keep.borrow_mut().take();
    });
    job.print();
}

#[cfg(windows)]
fn start(view: tauri::webview::PlatformWebview, path: &Path, page: Page, done: Done) {
    if let Err(e) = write_pdf(&view.controller(), &view.environment(), path, page, done.clone()) {
        let _ = done.send(Err(e.to_string()));
    }
}

#[cfg(windows)]
fn write_pdf(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    environment: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    path: &Path,
    page: Page,
    done: Done,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Controller2, ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_COLOR};
    use webview2_com::PrintToPdfCompletedHandler;
    use windows_core::{Interface, HSTRING};

    // WebView2 fills the margins with the window's backgroundColor (tauri.conf.json), which no CSS
    // reaches. White while the PDF is made, then as it was.
    let back: ICoreWebView2Controller2 = controller.cast()?;
    let mut color = COREWEBVIEW2_COLOR::default();
    // SAFETY: as below.
    unsafe { back.DefaultBackgroundColor(&mut color)? };
    let restore = back.clone();

    let handler = PrintToPdfCompletedHandler::create(Box::new(move |result, written| {
        // SAFETY: WebView2 calls this on the window's own thread.
        let _ = unsafe { restore.SetDefaultBackgroundColor(color) };
        let _ = done.send(match result {
            Ok(()) if written => Ok(()),
            Ok(()) => Err("The PDF couldn't be written there.".into()),
            Err(e) => Err(e.to_string()),
        });
        Ok(())
    }));
    // SAFETY: COM calls on the window's own thread, where with_webview runs this.
    unsafe {
        let settings = environment.cast::<ICoreWebView2Environment6>()?.CreatePrintSettings()?;
        settings.SetPageWidth(page.width)?;
        settings.SetPageHeight(page.height)?;
        settings.SetMarginTop(page.margin)?;
        settings.SetMarginBottom(page.margin)?;
        settings.SetMarginLeft(page.margin)?;
        settings.SetMarginRight(page.margin)?;
        settings.SetShouldPrintBackgrounds(true)?; // behind code and table headings
        settings.SetShouldPrintHeaderAndFooter(false)?;
        let view = controller.CoreWebView2()?.cast::<ICoreWebView2_7>()?;
        back.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: 255, G: 255, B: 255 })?;
        let started = view.PrintToPdf(&HSTRING::from(path.as_os_str()), &settings, &handler);
        if started.is_err() {
            let _ = back.SetDefaultBackgroundColor(color);
        }
        started
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
fn start(_: tauri::webview::PlatformWebview, _: &Path, _: Page, done: Done) {
    let _ = done.send(Err("Export as PDF works on Windows and Linux.".into()));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn part_is_hidden_and_beside() {
        let p = part_of(Path::new("/a/b/My note.pdf"));
        assert_eq!(p.parent(), Some(Path::new("/a/b")));
        let n = p.file_name().unwrap().to_string_lossy().into_owned();
        assert!(n.starts_with(".My note.pdf.") && n.ends_with(".part"));
    }
}
