//! Text files that aren't UTF-8. They're read so that saving gives back the same bytes for everything
//! that wasn't changed, and written in the encoding they had.
//!
//! A file without a mark at its start that isn't valid UTF-8 is taken for Windows-1252, the usual one for
//! older Windows files in Western languages. All 256 bytes stand for a character in it, so a file in
//! some other encoding may look wrong but isn't damaged by saving it.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Encoding {
    #[default]
    #[serde(rename = "UTF-8")]
    Utf8,
    #[serde(rename = "UTF-8 BOM")]
    Utf8Bom,
    #[serde(rename = "UTF-16 LE")]
    Utf16Le,
    #[serde(rename = "UTF-16 BE")]
    Utf16Be,
    #[serde(rename = "Windows-1252")]
    Windows1252,
}

impl Encoding {
    pub fn is_utf16(self) -> bool {
        matches!(self, Encoding::Utf16Le | Encoding::Utf16Be)
    }
}

/// How an error starts when the text has a character its encoding doesn't; that character follows.
/// The page knows these words (src/platform.js).
const CANT_ENCODE: &str = "CANT_ENCODE:";

/// Bytes 0x80 to 0x9F of Windows-1252. The five without a character keep their number, as in browsers.
const HIGH: [char; 32] = [
    '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}',
    '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™', 'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
];

/// Does a file start with one of the marks of UTF-16? `decode` finds out whether it really is.
pub fn utf16_mark(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\xFF\xFE") || bytes.starts_with(b"\xFE\xFF")
}

/// The text of a file and its encoding. Never loses anything: `encode` gives the same bytes back.
pub fn decode(bytes: &[u8]) -> (String, Encoding) {
    if let Some(rest) = bytes.strip_prefix(b"\xEF\xBB\xBF") {
        if let Ok(s) = std::str::from_utf8(rest) {
            return (s.to_string(), Encoding::Utf8Bom);
        }
    }
    for (mark, enc, unit) in [
        (b"\xFF\xFE", Encoding::Utf16Le, u16::from_le_bytes as fn([u8; 2]) -> u16),
        (b"\xFE\xFF", Encoding::Utf16Be, u16::from_be_bytes),
    ] {
        let Some(rest) = bytes.strip_prefix(mark) else { continue };
        let units: Vec<u16> = rest.chunks_exact(2).map(|c| unit([c[0], c[1]])).collect();
        // Not text after all: an odd length, half a character, or a character nobody types.
        if rest.len() % 2 == 0 && !units.contains(&0) {
            if let Ok(s) = String::from_utf16(&units) {
                return (s, enc);
            }
        }
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => (s.to_string(), Encoding::Utf8),
        Err(_) => (bytes.iter().map(|&b| if (0x80..0xA0).contains(&b) { HIGH[b as usize - 0x80] } else { b as char }).collect(), Encoding::Windows1252),
    }
}

/// The bytes to write for a text. Fails when the encoding lacks one of its characters.
pub fn encode(text: &str, encoding: Encoding) -> Result<Vec<u8>, String> {
    Ok(match encoding {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Bom => [b"\xEF\xBB\xBF", text.as_bytes()].concat(),
        Encoding::Utf16Le => [0xFEFF].into_iter().chain(text.encode_utf16()).flat_map(u16::to_le_bytes).collect(),
        Encoding::Utf16Be => [0xFEFF].into_iter().chain(text.encode_utf16()).flat_map(u16::to_be_bytes).collect(),
        Encoding::Windows1252 => text
            .chars()
            .map(|c| match c as u32 {
                n @ (0..=0x7F | 0xA0..=0xFF) => Ok(n as u8),
                _ => HIGH.iter().position(|&h| h == c).map(|i| i as u8 + 0x80).ok_or_else(|| format!("{CANT_ENCODE}{c}")),
            })
            .collect::<Result<_, _>>()?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn back(bytes: &[u8], text: &str, encoding: Encoding) {
        assert_eq!(decode(bytes), (text.to_string(), encoding));
        assert_eq!(encode(text, encoding).unwrap(), bytes);
    }

    #[test]
    fn files_come_back_as_they_were() {
        back("café →".as_bytes(), "café →", Encoding::Utf8);
        back(b"", "", Encoding::Utf8);
        back(b"\xEF\xBB\xBFcaf\xC3\xA9", "café", Encoding::Utf8Bom);
        back(b"caf\xE9 \x93x\x94 \x80", "café “x” €", Encoding::Windows1252);
        back(b"\xFF\xFEa\0\xE9\0\x3D\xD8\x00\xDE", "aé😀", Encoding::Utf16Le);
        back(b"\xFE\xFF\0a\0\xE9", "aé", Encoding::Utf16Be);
    }

    #[test]
    fn no_byte_is_lost() {
        let all: Vec<u8> = (0..=255).collect();
        for bytes in [&all[..], b"\xFF\xFEodd", b"\xFF\xFE\x00\xD8", b"\xFF\xFE\0\0", b"\xEF\xBB\xBF\xFF"] {
            let (text, encoding) = decode(bytes);
            assert_eq!(encoding, Encoding::Windows1252);
            assert_eq!(encode(&text, encoding).unwrap(), bytes);
        }
    }

    #[test]
    fn a_character_it_lacks_is_named() {
        assert_eq!(encode("a → b", Encoding::Windows1252), Err("CANT_ENCODE:→".into()));
        assert!(encode("\u{85}", Encoding::Windows1252).is_err());
    }
}
