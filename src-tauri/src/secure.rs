// Secure folders: files encrypted with age (https://age-encryption.org).
//
// A random age X25519 key is made once per vault and kept in
// <vault>/.forgepad/secure-key.age, itself encrypted with the user's passphrase
// (scrypt). Unlocking decrypts that key into memory; files are then encrypted to
// it, which is fast. A folder is secure when it holds a ".forgepad-secure" marker;
// everything inside it (and below) is stored encrypted, under its normal name.
// The files open with the standard age tool too:
//   age -d -o key.txt secure-key.age      (asks for the passphrase)
//   age -d -i key.txt notes.md > notes-plain.md

use age::secrecy::{ExposeSecret, SecretString};
use age::x25519;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const MARKER: &str = ".forgepad-secure";
pub const LOCKED: &str = "SECURE_LOCKED";
const MAGIC: &[u8] = b"age-encryption.org/v1\n";
const KEYRING_SERVICE: &str = "ForgePad secure folders";

struct Unlocked {
    vault: PathBuf,
    identity: x25519::Identity,
}

// The age crate's Identity doesn't wipe itself, so the key is zeroed when it is
// dropped (Lock, switching vault, quitting). Identity is a single 32-byte secret;
// the assertion stops the build if that ever changes.
const _: () = assert!(std::mem::size_of::<x25519::Identity>() == 32);
impl Drop for Unlocked {
    fn drop(&mut self) {
        // SAFETY: Identity is exactly 32 bytes of key material (checked above), and
        // all zeros is a valid value for it; it is never used after this.
        unsafe { std::ptr::write_volatile(&mut self.identity as *mut x25519::Identity as *mut [u8; 32], [0u8; 32]) };
    }
}

static STATE: Mutex<Option<Unlocked>> = Mutex::new(None);

fn key_file(vault: &Path) -> PathBuf {
    vault.join(".forgepad").join("secure-key.age")
}

pub fn is_encrypted(bytes: &[u8]) -> bool {
    bytes.starts_with(MAGIC)
}

/// True when `path` (a file or folder) is inside a secure folder, or is one.
pub fn in_secure_folder(path: &Path) -> bool {
    let mut cur = if path.is_dir() { Some(path) } else { path.parent() };
    while let Some(d) = cur {
        if d.join(MARKER).is_file() {
            return true;
        }
        // Stop at the vault root (it holds .forgepad) to keep this cheap.
        if d.join(".forgepad").is_dir() {
            return false;
        }
        cur = d.parent();
    }
    false
}

/// Decrypts age data with the unlocked key; plain data passes through.
pub fn open_bytes(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    if !is_encrypted(&bytes) {
        return Ok(bytes);
    }
    let st = STATE.lock().unwrap();
    let Some(u) = st.as_ref() else { return Err(LOCKED.into()) };
    age::decrypt(&u.identity, &bytes).map_err(|e| format!("Could not decrypt: {e}"))
}

/// A reader over a file's plain contents: decrypted as it is read when the file is
/// encrypted, so reading just the start (a gzip header) decrypts only the first chunk.
pub fn open_reader(path: &Path) -> Result<Box<dyn std::io::Read>, String> {
    use std::io::{BufReader, Read};
    let mut f = BufReader::new(fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?);
    let mut head = [0u8; MAGIC.len()];
    let n = f.get_mut().read(&mut head).map_err(|e| e.to_string())?;
    let f = BufReader::new(std::io::Cursor::new(head[..n].to_vec()).chain(f));
    if n < MAGIC.len() || head != MAGIC {
        return Ok(Box::new(f));
    }
    let st = STATE.lock().unwrap();
    let Some(u) = st.as_ref() else { return Err(LOCKED.into()) };
    let d = age::Decryptor::new_buffered(f).map_err(|e| format!("Could not decrypt: {e}"))?;
    let r = d
        .decrypt(std::iter::once(&u.identity as &dyn age::Identity))
        .map_err(|e| format!("Could not decrypt: {e}"))?;
    Ok(Box::new(r))
}

pub fn seal_bytes(plain: &[u8]) -> Result<Vec<u8>, String> {
    let st = STATE.lock().unwrap();
    let Some(u) = st.as_ref() else { return Err(LOCKED.into()) };
    age::encrypt(&u.identity.to_public(), plain).map_err(|e| e.to_string())
}

/// True when the file now at `path` is age-encrypted (only its first bytes are read).
pub fn file_is_encrypted(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; MAGIC.len()];
    fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok() && head == MAGIC
}

/// What write_text should store for `path`: encrypted when asked to, when the file
/// is in a secure folder, or when the file being replaced is encrypted (so a file
/// copied out of a secure folder, or whose folder lost its marker, is never quietly
/// saved back as plain text).
pub fn for_disk(path: &Path, plain: &[u8], force: bool) -> Result<Vec<u8>, String> {
    if force || in_secure_folder(path) || file_is_encrypted(path) {
        seal_bytes(plain)
    } else {
        Ok(plain.to_vec())
    }
}

use crate::write_atomic;

// ------------------------------------------------------------------ commands

#[derive(serde::Serialize)]
pub struct Status {
    configured: bool,
    unlocked: bool,
}

#[tauri::command]
pub fn secure_status(vault: String) -> Status {
    let v = PathBuf::from(&vault);
    let unlocked = STATE.lock().unwrap().as_ref().is_some_and(|u| u.vault == v);
    Status { configured: key_file(&v).is_file(), unlocked }
}

/// First use: makes the vault's key and protects it with the passphrase.
#[tauri::command]
pub async fn secure_setup(vault: String, passphrase: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let v = PathBuf::from(&vault);
        let kf = key_file(&v);
        if kf.exists() {
            return Err("Secure folders are already set up for this vault.".into());
        }
        // age prefers post-quantum keys now, but older ForgePads that share the vault can't read those.
        #[allow(deprecated)]
        let id = x25519::Identity::generate();
        let text = format!(
            "# ForgePad secure-folder key. Public key: {}\n{}\n",
            id.to_public(),
            id.to_string().expose_secret()
        );
        let rec = age::scrypt::Recipient::new(SecretString::from(passphrase));
        let sealed = age::encrypt(&rec, text.as_bytes()).map_err(|e| e.to_string())?;
        fs::create_dir_all(kf.parent().unwrap()).map_err(|e| e.to_string())?;
        write_atomic(&kf, &sealed)?;
        *STATE.lock().unwrap() = Some(Unlocked { vault: v, identity: id });
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn unlock_with(vault: &str, passphrase: String) -> Result<(), String> {
    let v = PathBuf::from(vault);
    let sealed = fs::read(key_file(&v)).map_err(|_| "Secure folders aren't set up for this vault.".to_string())?;
    let id = age::scrypt::Identity::new(SecretString::from(passphrase));
    let plain = age::decrypt(&id, &sealed).map_err(|_| "SECURE_WRONG".to_string())?;
    let text = String::from_utf8_lossy(&plain);
    let line = text.lines().find(|l| l.starts_with("AGE-SECRET-KEY-")).ok_or("The key file is damaged.")?;
    let identity: x25519::Identity = line.trim().parse().map_err(|_| "The key file is damaged.".to_string())?;
    *STATE.lock().unwrap() = Some(Unlocked { vault: v, identity });
    Ok(())
}

#[tauri::command]
pub async fn secure_unlock(vault: String, passphrase: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || unlock_with(&vault, passphrase))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn secure_lock() {
    *STATE.lock().unwrap() = None;
}

fn entry(vault: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, vault).map_err(|e| e.to_string())
}

/// Saves (Some) or forgets (None) the passphrase in the OS keychain.
#[tauri::command]
pub async fn secure_remember(vault: String, passphrase: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || match passphrase {
        Some(p) => entry(&vault)?.set_password(&p).map_err(|e| format!("Could not save to the system keychain: {e}")),
        None => match entry(&vault)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        },
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Unlocks with the passphrase saved in the keychain. False if none is saved.
#[tauri::command]
pub async fn secure_unlock_saved(vault: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(p) = entry(&vault).ok().and_then(|e| e.get_password().ok()) else { return Ok(false) };
        unlock_with(&vault, p).map(|_| true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn secure_has_saved(vault: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || entry(&vault).ok().and_then(|e| e.get_password().ok()).is_some())
        .await
        .unwrap_or(false)
}

/// Makes a new secure folder (or marks an existing one) and encrypts what's in it.
#[tauri::command]
pub async fn make_secure_dir(path: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if STATE.lock().unwrap().is_none() {
            return Err(LOCKED.to_string());
        }
        let p = PathBuf::from(&path);
        fs::create_dir_all(&p).map_err(|e| e.to_string())?;
        fs::write(p.join(MARKER), b"ForgePad: files in this folder are encrypted with age.\n").map_err(|e| e.to_string())?;
        fix_tree(&p)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// After a move or copy: encrypts files that are now in a secure folder and
/// decrypts ones that left it. Returns how many files changed.
#[tauri::command]
pub async fn secure_fix(path: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || fix_tree(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

fn fix_tree(path: &Path) -> Result<usize, String> {
    if path.is_dir() {
        let mut n = 0;
        for e in fs::read_dir(path).map_err(|e| e.to_string())?.flatten() {
            let name = e.file_name();
            if name == MARKER {
                continue;
            }
            let ft = e.file_type().map_err(|e| e.to_string())?;
            if ft.is_symlink() {
                continue;
            }
            n += fix_tree(&e.path())?;
        }
        return Ok(n);
    }
    let bytes = fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let want = in_secure_folder(path);
    match (want, is_encrypted(&bytes)) {
        (true, false) => write_atomic(path, &seal_bytes(&bytes)?).map(|_| 1),
        (false, true) => write_atomic(path, &open_bytes(bytes)?).map(|_| 1),
        _ => Ok(0),
    }
}

/// Is this path (file or folder) protected? Used for padlocks and tab state.
#[tauri::command]
pub fn is_secure(path: String) -> bool {
    in_secure_folder(Path::new(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// There is one unlocked key for the whole program, so tests that unlock take turns.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

    // A vault's key (passphrase "correct horse") and a note, written with age 0.11.5 as ForgePad
    // 1.5.4 did. Its scrypt work factor is 10 instead of the usual one, to keep the test quick.
    // Never remake these with a newer age: they stand for the files people already have.
    const OLD_KEY: &str = "\
        YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IHNjcnlwdCBNb0luZXBRcHcvV0txN1hIdHBGNHNRIDEwCmJaOHEwaXkzQXI4V2Vn\
        MTFxaWpDNGR3OWw3a0UwZ2pXQmM5blY3YmdSOW8KLS0tIG5PMGh0eEJYMFlYRDY1WTdIejczNXRHOXNHZVNFUHFST2VVY1I0\
        YWtPQjQKX0pPpPfdDMllhw5uK0YI3UwqpNtrrk6NRubQ+w0AkGAoGEUCugBHZ9/OksYI/pySIciw4AH9ZlZy7PMs/48krB6x\
        GTGfeNayaRGJR5cvksC4kfNsxP7BzZagW3nxdVq0mA3NX8yHk3rZouze6/Yth+y4SMW1LdBFs3Y9VDqPD1553lYds9CkHLyU\
        vL9k71+x1p1FAgBOW7jIYdM1NkiP3KMD0gSWXm5bhAkp0tPc74dshwYNGweqloXNrsK+kSBq5aQF48hqkQCm0shd1x10/27e\
        irE=";
    const OLD_NOTE: &str = "\
        YWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSArbEUrR2Z0VlFqcUt5T2lxSWhjSmVjUnBMSkhKbEpQOTVMNk9aTDFY\
        aUJZCnFzTExENzNKVVF3S0hFKy81bE1PR1hkMnNlTi8vTmdYc0dHNkhSV1UrR28KLT4gVnlXZFl9Yy1ncmVhc2UgTUh+ICJg\
        IEFfWWIvYyBMaApLVWVCdzRSWFBFRS9XamJpQ3JJaU9yWjFWWGVaS2E0Ci0tLSBuZzA5UkpmV0RJNlRPb3RVbi9VTml1VjdQ\
        SUtOeEhaVE1zMVY3c0xMNXVrCmwo7m0O1QPOV1SPwOtC6LAbH3AL3JZHIz0p6t5/wYcp8bI7PGnV4BSier7Y6qEJmsAPlzYe\
        FhlmLZdWFhAGfu8=";

    #[test]
    fn opens_files_from_older_versions() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let vault = std::env::temp_dir().join(format!("fp-sec-old-{}", std::process::id()));
        let _ = fs::remove_dir_all(&vault);
        fs::create_dir_all(vault.join(".forgepad")).unwrap();
        fs::write(key_file(&vault), STANDARD.decode(OLD_KEY).unwrap()).unwrap();
        let note = STANDARD.decode(OLD_NOTE).unwrap();
        assert!(is_encrypted(&note));
        let v = vault.to_string_lossy().to_string();
        assert_eq!(unlock_with(&v, "nope".into()).unwrap_err(), "SECURE_WRONG");
        unlock_with(&v, "correct horse".into()).unwrap();
        let plain = "# Old note\n\nCafé, kept secret.\n".as_bytes();
        assert_eq!(open_bytes(note).unwrap(), plain);
        // Saving with the old key works too.
        assert_eq!(open_bytes(seal_bytes(plain).unwrap()).unwrap(), plain);
        secure_lock();
        let _ = fs::remove_dir_all(&vault);
    }

    #[test]
    fn secure_folder_round_trip() {
        let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("fp-sec-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let vault = root.join("vault");
        fs::create_dir_all(vault.join(".forgepad")).unwrap();
        fs::create_dir_all(vault.join("open")).unwrap();
        fs::write(vault.join("open/a.md"), "plain").unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let v = vault.to_string_lossy().to_string();
        rt.block_on(secure_setup(v.clone(), "correct horse".into())).unwrap();
        assert!(secure_status(v.clone()).unlocked);
        // New secure folder with an existing file moved in.
        let sec = vault.join("private");
        rt.block_on(make_secure_dir(sec.to_string_lossy().into())).unwrap();
        fs::rename(vault.join("open/a.md"), sec.join("a.md")).unwrap();
        assert_eq!(rt.block_on(secure_fix(sec.join("a.md").to_string_lossy().into())).unwrap(), 1);
        let raw = fs::read(sec.join("a.md")).unwrap();
        assert!(is_encrypted(&raw));
        assert_eq!(open_bytes(raw.clone()).unwrap(), b"plain");
        // Locked: can't read. Wrong passphrase refused, right one works.
        secure_lock();
        assert_eq!(open_bytes(raw.clone()).unwrap_err(), LOCKED);
        assert_eq!(rt.block_on(secure_unlock(v.clone(), "nope".into())).unwrap_err(), "SECURE_WRONG");
        rt.block_on(secure_unlock(v.clone(), "correct horse".into())).unwrap();
        // Moving it back out decrypts it.
        fs::rename(sec.join("a.md"), vault.join("open/a.md")).unwrap();
        rt.block_on(secure_fix(vault.join("open/a.md").to_string_lossy().into())).unwrap();
        assert_eq!(fs::read(vault.join("open/a.md")).unwrap(), b"plain");
        assert!(in_secure_folder(&sec.join("deep/x.md")));
        // An encrypted file outside any secure folder is saved back encrypted.
        let stray = vault.join("open/stray.md");
        fs::write(&stray, seal_bytes(b"secret").unwrap()).unwrap();
        assert!(file_is_encrypted(&stray));
        assert!(is_encrypted(&for_disk(&stray, b"edited", false).unwrap()));
        assert!(!is_encrypted(&for_disk(&vault.join("open/new.md"), b"plain", false).unwrap()));
        // Version history of a secure file is listed from just its header.
        let vh = vault.join(".versionhistory");
        crate::gz_write(vh.join("n_1.gz").to_string_lossy().into(), "v1".into(), "/s/n.md".into(), Some(true)).unwrap();
        assert!(is_encrypted(&fs::read(vh.join("n_1.gz")).unwrap()));
        assert_eq!(crate::list_versions(vh.to_string_lossy().into(), "n".into(), "/s/n.md".into()).len(), 1);
        assert_eq!(crate::gz_read(vh.join("n_1.gz").to_string_lossy().into()).unwrap(), "v1");
        let _ = fs::remove_dir_all(&root);
    }
}
