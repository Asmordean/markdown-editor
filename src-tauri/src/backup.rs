// Vault backup over SFTP (SSH) to the user's own server.
//
// Incremental: a manifest of what was uploaded (size + modified time per file) lives in
// the app's config folder, so each run only sends new or changed files. Files are written
// to a temporary name and renamed, so the server never holds a half-written copy.
// The server's host key is checked against the fingerprint the user trusted on first use.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

use russh::client;
use russh::keys::{load_secret_key, HashAlg, PrivateKeyWithHashAlg, PublicKeyOrCertificate};
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::OpenFlags;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

const KEYRING_SERVICE: &str = "ForgePad backup";

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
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

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BackupResult {
    pub uploaded: usize,
    pub unchanged: usize,
    pub deleted: usize,
    pub bytes: u64,
    pub too_big: Vec<String>,
    pub errors: Vec<String>,
    pub host_key: String,
}

#[derive(Serialize, Clone)]
struct Progress {
    done: usize,
    total: usize,
    file: String,
}

/// What was last uploaded: relative path -> (size, modified ms).
type Manifest = BTreeMap<String, (u64, u64)>;

impl BackupConfig {
    fn account(&self) -> String {
        format!("{}@{}:{} {}", self.user, self.host, self.port, self.key_path)
    }
    fn remote_root(&self) -> String {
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

async fn connect(cfg: &BackupConfig, passphrase: Option<String>) -> Result<(SftpSession, String), String> {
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

async fn ensure_dir(sftp: &SftpSession, dir: &str, made: &mut HashSet<String>) -> Result<(), String> {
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

fn glob_to_regex(p: &str) -> Option<regex::Regex> {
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

struct Rules {
    pats: Vec<regex::Regex>,
    include_temp: bool,
    include_history: bool,
}

impl Rules {
    fn skip(&self, name: &str, is_dir: bool, depth: usize) -> bool {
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

fn mtime_ms(m: &fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// (relative path with '/', absolute path, size, modified ms)
fn collect(root: &Path, dir: &Path, rel: &str, rules: &Rules, depth: usize, out: &mut Vec<(String, PathBuf, u64, u64)>) {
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

fn load_manifest(path: &Path) -> Manifest {
    fs::read_to_string(path).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}
fn save_manifest(path: &Path, m: &Manifest) {
    if let Some(d) = path.parent() {
        let _ = fs::create_dir_all(d);
    }
    if let Ok(s) = serde_json::to_string(m) {
        let tmp = path.with_extension("tmp");
        if fs::write(&tmp, s).is_ok() {
            let _ = fs::rename(&tmp, path);
        }
    }
}

/// One manifest per vault + server + folder, so switching targets starts afresh.
fn manifest_path(state_dir: &str, vault: &str, cfg: &BackupConfig) -> PathBuf {
    let id = format!("{vault}|{}|{}|{}|{}", cfg.host, cfg.port, cfg.user, cfg.remote_root());
    let mut h: u64 = 0xcbf29ce484222325;
    for b in id.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    Path::new(state_dir).join("backup").join(format!("{h:016x}.json"))
}

async fn upload(sftp: &SftpSession, local: &Path, remote: &str) -> Result<(), String> {
    let data = tokio::task::spawn_blocking({
        let p = local.to_path_buf();
        move || fs::read(p)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{}: {e}", local.display()))?;
    let tmp = format!("{remote}.forgepad-upload");
    let mut f = sftp
        .open_with_flags(tmp.clone(), OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE)
        .await
        .map_err(|e| format!("{remote}: {e}"))?;
    for chunk in data.chunks(32 * 1024) {
        f.write_all(chunk).await.map_err(|e| format!("{remote}: {e}"))?;
    }
    f.shutdown().await.map_err(|e| format!("{remote}: {e}"))?;
    drop(f);
    // SFTP v3 rename won't replace an existing file, so remove the old copy first.
    if sftp.try_exists(remote.to_string()).await.unwrap_or(false) {
        let _ = sftp.remove_file(remote.to_string()).await;
    }
    sftp.rename(tmp, remote.to_string()).await.map_err(|e| format!("{remote}: {e}"))
}

/// Backs up the vault. `state_dir` is the app's config folder (holds the manifest).
#[tauri::command]
pub async fn backup_run(
    app: AppHandle,
    config: BackupConfig,
    vault: String,
    state_dir: String,
    passphrase: Option<String>,
    full: Option<bool>,
) -> Result<BackupResult, String> {
    run(config, vault, state_dir, passphrase, full.unwrap_or(false), |p| {
        let _ = app.emit("backup-progress", p);
    })
    .await
}

async fn run(
    config: BackupConfig,
    vault: String,
    state_dir: String,
    passphrase: Option<String>,
    full: bool,
    progress: impl Fn(Progress),
) -> Result<BackupResult, String> {
    let rules = Rules {
        pats: config.exclude.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).filter_map(glob_to_regex).collect(),
        include_temp: config.include_temp,
        include_history: config.include_history,
    };
    let root = PathBuf::from(&vault);
    if !root.is_dir() {
        return Err(format!("The vault folder {vault} is missing."));
    }
    let files = tokio::task::spawn_blocking({
        let root = root.clone();
        move || {
            let mut out = Vec::new();
            collect(&root, &root, "", &rules, 0, &mut out);
            out
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    let mpath = manifest_path(&state_dir, &vault, &config);
    let mut manifest = if full { Manifest::new() } else { load_manifest(&mpath) };
    let limit = if config.max_file_mb > 0.0 { (config.max_file_mb * 1024.0 * 1024.0) as u64 } else { u64::MAX };

    let mut res = BackupResult::default();
    let mut todo = Vec::new();
    for (rel, abs, size, mt) in &files {
        if *size > limit {
            res.too_big.push(rel.clone());
        } else if manifest.get(rel) == Some(&(*size, *mt)) {
            res.unchanged += 1;
        } else {
            todo.push((rel.clone(), abs.clone(), *size, *mt));
        }
    }
    let present: HashSet<&str> = files.iter().map(|f| f.0.as_str()).collect();
    let gone: Vec<String> = manifest.keys().filter(|k| !present.contains(k.as_str())).cloned().collect();
    if todo.is_empty() && (gone.is_empty() || !config.mirror_deletes) {
        for k in &gone {
            manifest.remove(k);
        }
        save_manifest(&mpath, &manifest);
        res.host_key = config.host_key.clone();
        return Ok(res);
    }

    let (sftp, fp) = connect(&config, passphrase).await?;
    res.host_key = fp;
    let base = config.remote_root();
    let mut made = HashSet::new();
    ensure_dir(&sftp, &base, &mut made).await?;
    let total = todo.len();
    for (i, (rel, abs, size, mt)) in todo.into_iter().enumerate() {
        progress(Progress { done: i, total, file: rel.clone() });
        let remote = format!("{base}/{rel}");
        if let Some(d) = remote.rsplit_once('/').map(|(d, _)| d.to_string()) {
            if let Err(e) = ensure_dir(&sftp, &d, &mut made).await {
                res.errors.push(e);
                continue;
            }
        }
        match upload(&sftp, &abs, &remote).await {
            Ok(()) => {
                res.uploaded += 1;
                res.bytes += size;
                manifest.insert(rel, (size, mt));
                if res.uploaded % 25 == 0 {
                    save_manifest(&mpath, &manifest);
                }
            }
            Err(e) => res.errors.push(e),
        }
    }
    for k in gone {
        if config.mirror_deletes {
            match sftp.remove_file(format!("{base}/{k}")).await {
                Ok(()) => res.deleted += 1,
                Err(e) => {
                    // Already gone on the server is fine.
                    if sftp.try_exists(format!("{base}/{k}")).await.unwrap_or(true) {
                        res.errors.push(format!("{k}: {e}"));
                        continue;
                    }
                }
            }
        }
        manifest.remove(&k);
    }
    save_manifest(&mpath, &manifest);
    progress(Progress { done: total, total, file: String::new() });
    let _ = sftp.close().await;
    Ok(res)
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

    /// End-to-end run against a real SSH server. Set FP_SSH_PORT, FP_SSH_USER, FP_SSH_KEY
    /// (and FP_SSH_PASS for an encrypted key), then: cargo test sftp_e2e -- --ignored
    #[test]
    #[ignore]
    fn sftp_e2e() {
        let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        let tmp = std::env::temp_dir().join(format!("fp-e2e-{}", std::process::id()));
        let vault = tmp.join("vault");
        let state = tmp.join("state");
        let remote = tmp.join("remote");
        fs::create_dir_all(vault.join("notes/deep")).unwrap();
        fs::create_dir_all(vault.join(".versionhistory")).unwrap();
        fs::create_dir_all(vault.join("node_modules")).unwrap();
        fs::write(vault.join("a.md"), "hello").unwrap();
        fs::write(vault.join("notes/deep/b.md"), "deep").unwrap();
        fs::write(vault.join("big.bin"), vec![7u8; 1_200_000]).unwrap();
        fs::write(vault.join(".versionhistory/a_1.gz"), "gz").unwrap();
        fs::write(vault.join("node_modules/x.js"), "x").unwrap();
        fs::write(vault.join("a.md.forgepad-tmp"), "t").unwrap();
        let mut cfg = BackupConfig {
            host: "127.0.0.1".into(),
            port: std::env::var("FP_SSH_PORT").unwrap().parse().unwrap(),
            user: std::env::var("FP_SSH_USER").unwrap(),
            key_path: std::env::var("FP_SSH_KEY").unwrap(),
            remote_dir: remote.to_string_lossy().into(),
            host_key: String::new(),
            max_file_mb: 1.0,
            include_temp: true,
            include_history: false,
            exclude: vec!["node_modules".into()],
            mirror_deletes: true,
        };
        let pass = std::env::var("FP_SSH_PASS").ok();
        let v = vault.to_string_lossy().to_string();
        let st = state.to_string_lossy().to_string();
        let go = |cfg: &BackupConfig, pass: Option<String>| {
            rt.block_on(run(cfg.clone(), v.clone(), st.clone(), pass, false, |_| {}))
        };
        // Unknown server key is reported with its fingerprint.
        let e = rt.block_on(backup_test(cfg.clone(), pass.clone())).unwrap_err();
        assert!(e.starts_with(HOSTKEY_UNKNOWN), "{e}");
        let fp = e[HOSTKEY_UNKNOWN.len()..].to_string();
        // A different stored key is refused.
        cfg.host_key = "SHA256:not-the-key".into();
        let e = rt.block_on(backup_test(cfg.clone(), pass.clone())).unwrap_err();
        assert!(e.starts_with(HOSTKEY_CHANGED), "{e}");
        cfg.host_key = fp.clone();
        if pass.is_some() {
            let e = go(&cfg, None).unwrap_err();
            assert_eq!(e, PASSPHRASE_NEEDED);
            let e = go(&cfg, Some("wrong".into())).unwrap_err();
            assert!(e.starts_with(PASSPHRASE_WRONG), "{e}");
        }
        let r = go(&cfg, pass.clone()).unwrap();
        assert_eq!(r.uploaded, 2, "{r:?}");
        assert_eq!(r.too_big, vec!["big.bin".to_string()]);
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        assert_eq!(fs::read_to_string(remote.join("notes/deep/b.md")).unwrap(), "deep");
        assert!(!remote.join(".versionhistory").exists());
        assert!(!remote.join("node_modules").exists());
        assert!(!remote.join("a.md.forgepad-tmp").exists());
        // Nothing changed: no upload.
        let r = go(&cfg, pass.clone()).unwrap();
        assert_eq!((r.uploaded, r.unchanged), (0, 2));
        // Change one file, delete another.
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(vault.join("a.md"), "hello again").unwrap();
        fs::remove_file(vault.join("notes/deep/b.md")).unwrap();
        let r = go(&cfg, pass.clone()).unwrap();
        assert_eq!((r.uploaded, r.deleted), (1, 1), "{r:?}");
        assert_eq!(fs::read_to_string(remote.join("a.md")).unwrap(), "hello again");
        assert!(!remote.join("notes/deep/b.md").exists());
        let _ = fs::remove_dir_all(&tmp);
    }
}
