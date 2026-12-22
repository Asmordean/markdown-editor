//! JPEG XL pictures. Not every webview draws .jxl (WebView2 and WebKitGTK differ by version),
//! so the page asks for them through the `fpimg` scheme instead of `asset`, and they are
//! decoded here (jxl-oxide, pure Rust) and served as PNG. Only .jxl files are served, and only
//! where the asset protocol's scope allows, so the scheme can't reach more than `asset` can.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;
use tauri::http::{Request, Response};
use tauri::{AppHandle, Manager};

/// The last few pictures decoded, keyed by path, size and change time: Rendered mode redraws often.
static CACHE: Mutex<VecDeque<(PathBuf, u64, SystemTime, std::sync::Arc<Vec<u8>>)>> = Mutex::new(VecDeque::new());
const CACHE_ITEMS: usize = 12;

/// Decodes the first frame of a .jxl file, in sRGB, to PNG bytes.
pub fn decode_png(path: &Path) -> Result<Vec<u8>, String> {
    let mut img = jxl_oxide::JxlImage::builder().open(path).map_err(|e| e.to_string())?;
    img.set_cms(jxl_oxide::Moxcms);
    img.request_color_encoding(jxl_oxide::EnumColourEncoding::srgb(jxl_oxide::RenderingIntent::Relative));
    let render = img.render_frame(0).map_err(|e| e.to_string())?;
    let mut stream = render.stream();
    let (w, h, ch) = (stream.width(), stream.height(), stream.channels());
    let mut px = vec![0u8; w as usize * h as usize * ch as usize];
    stream.write_to_buffer(&mut px);
    let color = match ch {
        1 => png::ColorType::Grayscale,
        2 => png::ColorType::GrayscaleAlpha,
        3 => png::ColorType::Rgb,
        4 => png::ColorType::Rgba,
        n => return Err(format!("unsupported JPEG XL picture ({n} channels)")),
    };
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(color);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut wr = enc.write_header().map_err(|e| e.to_string())?;
        wr.write_image_data(&px).map_err(|e| e.to_string())?;
    }
    Ok(out)
}

fn cached_png(path: &Path) -> Result<std::sync::Arc<Vec<u8>>, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let (len, when) = (meta.len(), meta.modified().unwrap_or(SystemTime::UNIX_EPOCH));
    if let Some(hit) = CACHE.lock().unwrap().iter().find(|c| c.0 == path && c.1 == len && c.2 == when) {
        return Ok(hit.3.clone());
    }
    let png = std::sync::Arc::new(decode_png(path)?);
    let mut cache = CACHE.lock().unwrap();
    cache.retain(|c| c.0 != path);
    cache.push_front((path.to_path_buf(), len, when, png.clone()));
    cache.truncate(CACHE_ITEMS);
    Ok(png)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The file a `fpimg` address names: convertFileSrc(path, 'fpimg') puts the whole path,
/// percent-encoded, after the host.
fn path_of(req: &Request<Vec<u8>>) -> PathBuf {
    let p = req.uri().path();
    PathBuf::from(percent_decode(p.strip_prefix('/').unwrap_or(p)))
}

fn reply(status: u16, mime: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", mime)
        // Word export draws the picture on a canvas and reads it back.
        .header("Access-Control-Allow-Origin", "*")
        .header("Cache-Control", "no-cache")
        .body(body)
        .unwrap()
}

pub fn serve(app: &AppHandle, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = path_of(req);
    let is_jxl = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("jxl"));
    if !is_jxl || !app.asset_protocol_scope().is_allowed(&path) {
        return reply(403, "text/plain", b"not allowed".to_vec());
    }
    match cached_png(&path) {
        Ok(png) => reply(200, "image/png", (*png).clone()),
        Err(e) => reply(404, "text/plain", e.into_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_paths() {
        assert_eq!(percent_decode("%2Fhome%2Fa%20b.jxl"), "/home/a b.jxl");
        assert_eq!(percent_decode("C%3A%5Cpics%5Ccat.jxl"), "C:\\pics\\cat.jxl");
        assert_eq!(percent_decode("caf%C3%A9.jxl"), "café.jxl");
        assert_eq!(percent_decode("odd%2"), "odd%2");
    }

    fn png_info(bytes: &[u8]) -> (u32, u32, png::ColorType, Vec<u8>) {
        let mut r = png::Decoder::new(std::io::Cursor::new(bytes)).read_info().unwrap();
        let mut buf = vec![0; r.output_buffer_size().unwrap()];
        let info = r.next_frame(&mut buf).unwrap();
        (info.width, info.height, info.color_type, buf)
    }

    #[test]
    fn decodes_to_png() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        let (w, h, c, px) = png_info(&decode_png(&dir.join("alpha.jxl")).unwrap());
        assert_eq!((w, h, c), (320, 200, png::ColorType::Rgba));
        assert_eq!(&px[0..4], &[0, 0, 0, 0], "corner is transparent");
        let at = |x: usize, y: usize| px[(y * 320 + x) * 4..(y * 320 + x) * 4 + 4].to_vec();
        assert_eq!(at(60, 100)[3], 255);
        assert!(at(60, 100)[0] > 200, "the orange circle");
        let (w, h, c, px) = png_info(&decode_png(&dir.join("rgb.jxl")).unwrap());
        assert_eq!((w, h), (64, 48));
        assert_eq!(c, png::ColorType::Rgb);
        assert!(px[1] > 150 && px[0] < 60, "green: {:?}", &px[0..3]);
        assert!(decode_png(&dir.join("missing.jxl")).is_err());
    }
}
