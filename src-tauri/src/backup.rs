// Vault backup over SFTP (SSH) to the user's own server.
//
// Incremental: a manifest of what was uploaded (size + modified time per file) lives in
// the app's config folder, so each run only sends new or changed files. Files are written
// to a temporary name and renamed, so the server never holds a half-written copy.
// The server's host key is checked against the fingerprint the user trusted on first use.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

use russh::client;
use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh_sftp::client::SftpSession;

const KEYRING_SERVICE: &str = "ForgePad backup";

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // includeTemp / mirrorDeletes are from the one-way backup; old settings may still have them
pub struct BackupConfig {
    pub host: String,
    #[serde(default = "default_port")]
    pub port: u16,
    pub user: String,
    pub key_path: String,
    #[serde(default)]
    pub remote_dir: String,
    /// "SHA256:..." trusted on first connect; empty = not trusted yet.
    #[serde(default)]
    pub host_key: String,
    /// Largest file to upload, in MB; 0 = no limit.
    #[serde(default)]
    pub max_file_mb: f64,
    #[serde(default = "yes")]
    pub include_temp: bool,
    #[serde(default = "yes")]
    pub include_history: bool,
    #[serde(default)]
    pub exclude: Vec<String>,
    /// Remove files from the server that were deleted from the vault.
    #[serde(default)]
    pub mirror_deletes: bool,
}

fn default_port() -> u16 {
    22
}
fn yes() -> bool {
    true
}

#[derive(Serialize, Clone)]
pub(crate) struct Progress {
    pub(crate) done: usize,
    pub(crate) total: usize,
    pub(crate) file: String,
}


impl BackupConfig {
    fn account(&self) -> String {
        format!("{}@{}:{} {}", self.user, self.host, self.port, self.key_path)
    }
    pub(crate) fn remote_root(&self) -> String {
        // SFTP paths without a leading / are relative to the home folder, so "~/x" means "x".
        let d = self.remote_dir.trim().trim_end_matches('/');
        match d {
            "" => "ForgePad-vault".to_string(),
            "~" | "." => ".".to_string(),
            _ => d.strip_prefix("~/").unwrap_or(d).to_string(),
        }
    }
}

// ------------------------------------------------------------------ passphrase in the OS keychain

fn entry(cfg: &BackupConfig) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, &cfg.account()).map_err(|e| e.to_string())
}

// The keychain can block (Secret Service may ask to unlock), so keep it off the UI thread.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backup_save_passphrase(config: BackupConfig, passphrase: String) -> Result<(), String> {
    blocking(move || {
        entry(&config)?.set_password(&passphrase).map_err(|e| format!("Could not save to the system keychain: {e}"))
    })
    .await?
}

#[tauri::command]
pub async fn backup_forget_passphrase(config: BackupConfig) -> Result<(), String> {
    blocking(move || match entry(&config)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    })
    .await?
}

#[tauri::command]
pub async fn backup_has_passphrase(config: BackupConfig) -> bool {
    blocking(move || entry(&config).and_then(|e| e.get_password().map_err(|e| e.to_string())).is_ok())
        .await
        .unwrap_or(false)
}

fn stored_passphrase(cfg: &BackupConfig) -> Option<String> {
    entry(cfg).ok().and_then(|e| e.get_password().ok())
}

// ------------------------------------------------------------------ connecting

struct Handler {
    expected: String,
    seen: Arc<Mutex<String>>,
}

impl client::Handler for Handler {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let fp = match key {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.fingerprint(HashAlg::Sha256).to_string(),
            PublicKeyOrCertificate::Certificate(c) => c.public_key().fingerprint(HashAlg::Sha256).to_string(),
        };
        *self.seen.lock().unwrap() = fp.clone();
        Ok(!self.expected.is_empty() && fp == self.expected)
    }
}

/// Error strings starting with these codes are handled by the front end.
pub const HOSTKEY_UNKNOWN: &str = "HOSTKEY_UNKNOWN:";
pub const HOSTKEY_CHANGED: &str = "HOSTKEY_CHANGED:";
pub const PASSPHRASE_NEEDED: &str = "PASSPHRASE_NEEDED";
pub const PASSPHRASE_WRONG: &str = "PASSPHRASE_WRONG";

fn expand_home(p: &str) -> PathBuf {
    if let Some(rest) = p.strip_prefix("~/").or_else(|| p.strip_prefix("~\\")) {
        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            return PathBuf::from(home).join(rest);
        }
    }
    PathBuf::from(p)
}

pub(crate) async fn connect(cfg: &BackupConfig, passphrase: Option<String>) -> Result<(SftpSession, String), String> {
    if cfg.host.trim().is_empty() || cfg.user.trim().is_empty() || cfg.key_path.trim().is_empty() {
        return Err("Fill in the server, user name and key file first.".into());
    }
    // The key: use the passphrase given, else the one saved in the keychain, else none.
    let key_file = expand_home(cfg.key_path.trim());
    let pass = match passphrase.filter(|p| !p.is_empty()) {
        Some(p) => Some(p),
        None => {
            let c = cfg.clone();
            blocking(move || stored_passphrase(&c)).await?
        }
    };
    let key = match load_secret_key(&key_file, pass.as_deref()) {
        Ok(k) => k,
        Err(russh::keys::Error::KeyIsEncrypted) => return Err(PASSPHRASE_NEEDED.into()),
        Err(e) if pass.is_some() => return Err(format!("{PASSPHRASE_WRONG} {e}")),
        Err(e) => return Err(format!("Could not read the key file {}: {e}", key_file.display())),
    };

    let seen = Arc::new(Mutex::new(String::new()));
    let handler = Handler { expected: cfg.host_key.clone(), seen: seen.clone() };
    let config = Arc::new(client::Config {
        inactivity_timeout: Some(Duration::from_secs(60)),
        keepalive_interval: Some(Duration::from_secs(20)),
        ..Default::default()
    });
    let addr = (cfg.host.trim().to_string(), cfg.port);
    let connecting = client::connect(config, addr, handler);
    let mut session = match tokio::time::timeout(Duration::from_secs(20), connecting).await {
        Err(_) => return Err(format!("Timed out connecting to {}:{}.", cfg.host, cfg.port)),
        Ok(Ok(s)) => s,
        Ok(Err(e)) => {
            let fp = seen.lock().unwrap().clone();
            if !fp.is_empty() && cfg.host_key.is_empty() {
                return Err(format!("{HOSTKEY_UNKNOWN}{fp}"));
            }
            if !fp.is_empty() && fp != cfg.host_key {
                return Err(format!("{HOSTKEY_CHANGED}{fp}"));
            }
            return Err(format!("Could not connect to {}:{}: {e}", cfg.host, cfg.port));
        }
    };
    let fp = seen.lock().unwrap().clone();

    let hash = session.best_supported_rsa_hash().await.map_err(|e| e.to_string())?.flatten();
    let auth = session
        .authenticate_publickey(cfg.user.trim(), PrivateKeyWithHashAlg::new(Arc::new(key), hash))
        .await
        .map_err(|e| e.to_string())?;
    if !auth.success() {
        return Err(format!("The server refused the key for user {}. Check that its public key is in ~/.ssh/authorized_keys on the server.", cfg.user));
    }
    let channel = session.channel_open_session().await.map_err(|e| e.to_string())?;
    channel.request_subsystem(true, "sftp").await.map_err(|e| e.to_string())?;
    let sftp = SftpSession::new(channel.into_stream()).await.map_err(|e| format!("SFTP is not available on the server: {e}"))?;
    Ok((sftp, fp))
}

pub(crate) async fn ensure_dir(sftp: &SftpSession, dir: &str, made: &mut HashSet<String>) -> Result<(), String> {
    if dir.is_empty() || made.contains(dir) {
        return Ok(());
    }
    let mut cur = String::new();
    for (i, part) in dir.split('/').enumerate() {
        if i == 0 && part.is_empty() {
            cur.push('/');
            continue;
        }
        if part.is_empty() {
            continue;
        }
        if !cur.is_empty() && !cur.ends_with('/') {
            cur.push('/');
        }
        cur.push_str(part);
        if made.contains(&cur) {
            continue;
        }
        if !sftp.try_exists(cur.clone()).await.unwrap_or(false) {
            sftp.create_dir(cur.clone()).await.map_err(|e| format!("Could not create {cur} on the server: {e}"))?;
        }
        made.insert(cur.clone());
    }
    Ok(())
}

/// Connects, logs in and checks the remote folder. Returns the trusted fingerprint.
#[tauri::command]
pub async fn backup_test(config: BackupConfig, passphrase: Option<String>) -> Result<String, String> {
    let (sftp, fp) = connect(&config, passphrase).await?;
    let mut made = HashSet::new();
    ensure_dir(&sftp, &config.remote_root(), &mut made).await?;
    let _ = sftp.close().await;
    Ok(fp)
}

// ------------------------------------------------------------------ choosing files

pub(crate) fn glob_to_regex(p: &str) -> Option<regex::Regex> {
    let mut r = String::from("^");
    for c in p.chars() {
        match c {
            '*' => r.push_str(".*"),
            '?' => r.push('.'),
            c => r.push_str(&regex::escape(&c.to_string())),
        }
    }
    r.push('$');
    regex::RegexBuilder::new(&r).case_insensitive(true).build().ok()
}

pub(crate) struct Rules {
    pub(crate) pats: Vec<regex::Regex>,
    pub(crate) include_temp: bool,
    pub(crate) include_history: bool,
}

impl Rules {
    pub(crate) fn skip(&self, name: &str, is_dir: bool, depth: usize) -> bool {
        if name.ends_with(".forgepad-tmp") || name.ends_with(".forgenotes-tmp") {
            return true;
        }
        if is_dir && depth == 0 {
            if name == ".temp" && !self.include_temp {
                return true;
            }
            if name == ".versionhistory" && !self.include_history {
                return true;
            }
        }
        self.pats.iter().any(|r| r.is_match(name))
    }
}

pub(crate) fn mtime_ms(m: &fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// (relative path with '/', absolute path, size, modified ms)
pub(crate) fn collect(root: &Path, dir: &Path, rel: &str, rules: &Rules, depth: usize, out: &mut Vec<(String, PathBuf, u64, u64)>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.filter_map(|e| e.ok()) {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_symlink() {
            continue;
        }
        if rules.skip(&name, ft.is_dir(), depth) {
            continue;
        }
        let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        if ft.is_dir() {
            collect(root, &e.path(), &r, rules, depth + 1, out);
        } else if let Ok(m) = e.metadata() {
            out.push((r, e.path(), m.len(), mtime_ms(&m)));
        }
    }
}

/// One manifest per vault + server + folder, so switching targets starts afresh.
pub(crate) fn manifest_path(state_dir: &str, vault: &str, cfg: &BackupConfig) -> PathBuf {
    let id = format!("{vault}|{}|{}|{}|{}", cfg.host, cfg.port, cfg.user, cfg.remote_root());
    let mut h: u64 = 0xcbf29ce484222325;
    for b in id.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    Path::new(state_dir).join("backup").join(format!("{h:016x}.json"))
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules_and_globs() {
        let rules = Rules {
            pats: ["*.log", ".git", "node_modules"].iter().filter_map(|p| glob_to_regex(p)).collect(),
            include_temp: false,
            include_history: true,
        };
        assert!(rules.skip("debug.LOG", false, 2));
        assert!(rules.skip(".git", true, 1));
        assert!(rules.skip(".temp", true, 0));
        assert!(!rules.skip(".temp", true, 1));
        assert!(!rules.skip(".versionhistory", true, 0));
        assert!(rules.skip("a.md.forgepad-tmp", false, 0));
        assert!(!rules.skip("notes.md", false, 0));
    }

    #[test]
    fn manifest_ids_differ_by_target() {
        let mut c: BackupConfig = serde_json::from_str(r#"{"host":"a","user":"u","keyPath":"k"}"#).unwrap();
        let a = manifest_path("/cfg", "/v", &c);
        c.remote_dir = "other".into();
        assert_ne!(a, manifest_path("/cfg", "/v", &c));
        assert_eq!(c.port, 22);
    }
}
