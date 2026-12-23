//! Pictures from the web, for Word exports. The page can show such a picture but can't read its
//! bytes, so they're downloaded here. The page only asks when the note may show web pictures.

use base64::Engine;
use std::time::Duration;

const MAX_BYTES: usize = 30 * 1024 * 1024;

#[derive(serde::Serialize)]
pub struct WebPicture {
    mime: &'static str,
    data: String,
}

/// The type of a picture, from its first bytes: what a server says about it can be wrong. Anything
/// that isn't a picture is None.
fn picture_type(b: &[u8]) -> Option<&'static str> {
    let brand = b.get(4..12).unwrap_or(&[]);
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if b.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if b.starts_with(b"GIF8") {
        Some("image/gif")
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else if b.starts_with(b"BM") {
        Some("image/bmp")
    } else if brand == b"ftypavif" || brand == b"ftypavis" {
        Some("image/avif")
    } else {
        let start = String::from_utf8_lossy(&b[..b.len().min(2048)]).to_ascii_lowercase();
        let start = start.trim_start_matches('\u{feff}').trim_start();
        let svg = start.starts_with("<svg")
            || ((start.starts_with("<?xml") || start.starts_with("<!--") || start.starts_with("<!doctype svg")) && start.contains("<svg"));
        svg.then_some("image/svg+xml")
    }
}

async fn fetch(url: &str) -> Result<WebPicture, String> {
    let lower = url.to_ascii_lowercase();
    if !lower.starts_with("https://") && !lower.starts_with("http://") {
        return Err("not a web address".into());
    }
    // As the updater does it: reqwest is built without a TLS provider of its own.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // Deprecated only for lacking post-quantum algorithms; the others need a C toolchain to build.
        #[allow(deprecated)]
        let provider = rustls::crypto::ring::default_provider();
        let _ = provider.install_default();
    }
    let client = reqwest::Client::builder()
        .user_agent("Mozilla/5.0 (compatible; ForgePad)")
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::limited(5))
        .build()
        .map_err(|e| e.to_string())?;
    let mut res = client.get(url).send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > MAX_BYTES {
            return Err("the picture is too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let mime = picture_type(&bytes).ok_or("not a picture")?;
    Ok(WebPicture { mime, data: base64::engine::general_purpose::STANDARD.encode(&bytes) })
}

#[tauri::command]
pub async fn fetch_picture(url: String) -> Result<WebPicture, String> {
    fetch(&url).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_pictures_are_taken() {
        assert_eq!(picture_type(b"\x89PNG\r\n\x1a\nrest"), Some("image/png"));
        assert_eq!(picture_type(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(picture_type(b"<?xml version=\"1.0\"?>\n<svg xmlns=\"x\"/>"), Some("image/svg+xml"));
        assert_eq!(picture_type(b"<!doctype html><svg></svg>"), None);
        assert_eq!(picture_type(b"{\"secret\": 1}"), None);
        assert_eq!(picture_type(b""), None);
    }

    #[tokio::test]
    async fn only_web_addresses_are_asked() {
        for url in ["file:///etc/hostname", "ftp://example.org/a.png", "/etc/hostname", ""] {
            assert_eq!(fetch(url).await.err().as_deref(), Some("not a web address"));
        }
    }
}
