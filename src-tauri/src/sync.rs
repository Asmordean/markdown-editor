// Two-way vault sync with the user's own server over SFTP.
//
// The server folder holds the files plus .forgepad-sync/:
//   state.json  what the server holds: per file a content hash, size, which computer
//               wrote it and when; and each computer's last sync and whether it's open
//   lock.json   held for the few seconds a sync runs, so two computers never sync at
//               once; it expires on its own if a computer dies mid-sync
//   trash/      files deleted on one computer are moved here on the server, not erased
// Each computer keeps a "base" (what it last agreed with the server) in its config
// folder. Comparing local, base and server per file says who changed what:
//   changed here only       -> upload
//   changed on server only  -> download (deleted there -> to this computer's trash)
//   changed on both         -> keep both: the server's copy is saved beside it as
//                              "name (from LAPTOP, 2026-12-17 21-40).ext"
// Unsaved drafts (.temp) and this computer's origins.json never sync.

use crate::backup::{collect, connect, ensure_dir, glob_to_regex, manifest_path, mtime_ms, BackupConfig, Progress, Rules};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use russh_sftp::client::SftpSession;
use russh_sftp::protocol::OpenFlags;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

const META: &str = ".forgepad-sync";
const LOCK_SECS: u64 = 120;
/// The lock is renewed this often during a sync, so it never runs out mid-sync.
const LOCK_RENEW_SECS: u64 = 30;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct RemoteFile {
    hash: String,
    size: u64,
    #[serde(default)]
    by: String,
    #[serde(default)]
    time: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub name: String,
    #[serde(default)]
    pub last_sync: u64,
    #[serde(default)]
    pub open: bool,
}

#[derive(Serialize, Deserialize, Default)]
struct RemoteState {
    #[serde(default)]
    files: BTreeMap<String, RemoteFile>,
    #[serde(default)]
    devices: BTreeMap<String, DeviceInfo>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct BaseFile {
    hash: String,
    size: u64,
    mtime: u64,
}

#[derive(Serialize, Deserialize, Default)]
struct Base {
    #[serde(default)]
    files: BTreeMap<String, BaseFile>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    /// Local time for conflict-copy names, e.g. "2026-12-17 21-40".
    #[serde(default)]
    pub stamp: String,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub uploaded: usize,
    pub downloaded: usize,
    pub deleted_here: usize,
    pub deleted_there: usize,
    pub unchanged: usize,
    pub bytes: u64,
    pub conflicts: Vec<String>,
    pub changed_here: Vec<String>,
    pub too_big: Vec<String>,
    pub errors: Vec<String>,
    pub host_key: String,
    pub others: Vec<DeviceInfo>,
}

fn now_s() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub(crate) fn hash_bytes(b: &[u8]) -> String {
    let d = ring::digest::digest(&ring::digest::SHA256, b);
    d.as_ref()[..16].iter().map(|x| format!("{x:02x}")).collect()
}

/// A server path is only used when it is a plain relative path: '/'-separated names,
/// none empty, "." or "..", and no '\\', ':' or control characters (which Windows would
/// read as a folder separator, a drive or a stream). Anything else could reach outside the vault.
pub(crate) fn safe_rel(rel: &str) -> bool {
    !rel.is_empty()
        && rel.len() < 4096
        && !rel.chars().any(|c| c == '\\' || c == ':' || c.is_control())
        && rel.split('/').all(|c| !c.is_empty() && c != "." && c != "..")
}

/// The local file for a server path; refuses any path that would leave `root`.
fn local_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    if !safe_rel(rel) {
        return Err(format!("Refused an unsafe path from the server: {rel:?}"));
    }
    let p = rel.split('/').fold(root.to_path_buf(), |p, c| p.join(c));
    if !p.starts_with(root) {
        return Err(format!("Refused an unsafe path from the server: {rel:?}"));
    }
    Ok(p)
}

/// Which vault files take part in sync at all (same rules on every computer).
fn syncable(rel: &str) -> bool {
    if rel.starts_with(".temp/") || rel.starts_with(".forgepad-sync/") || rel.ends_with(".forgepad-upload") {
        return false;
    }
    if let Some(rest) = rel.strip_prefix(".forgepad/").or_else(|| rel.strip_prefix(".forgenotes/")) {
        return rest == "secure-key.age" || rest == "colours.json"; // needed everywhere; origins are per computer
    }
    true
}

fn rules_of(cfg: &BackupConfig) -> Rules {
    Rules {
        pats: cfg.exclude.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).filter_map(glob_to_regex).collect(),
        include_history: cfg.include_history,
    }
}

/// Applies the exclude patterns and history setting to a server path.
fn wanted(rel: &str, rules: &Rules) -> bool {
    if !syncable(rel) {
        return false;
    }
    let parts: Vec<&str> = rel.split('/').collect();
    let last = parts.len() - 1;
    !parts.iter().enumerate().any(|(i, p)| rules.skip(p, i < last, i))
}

fn base_path(state_dir: &str, vault: &str, cfg: &BackupConfig) -> PathBuf {
    let p = manifest_path(state_dir, vault, cfg);
    p.with_file_name(format!("sync-{}", p.file_name().unwrap().to_string_lossy()))
}

fn read_json<T: for<'de> Deserialize<'de> + Default>(p: &Path) -> T {
    fs::read_to_string(p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn write_json<T: Serialize>(p: &Path, v: &T) {
    if let Some(d) = p.parent() {
        let _ = fs::create_dir_all(d);
    }
    if let Ok(s) = serde_json::to_string(v) {
        let tmp = p.with_extension("tmp");
        if fs::write(&tmp, s).is_ok() {
            let _ = fs::rename(&tmp, p);
        }
    }
}

fn write_local(path: &Path, data: &[u8]) -> Result<u64, String> {
    if let Some(d) = path.parent() {
        fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
    }
    crate::write_atomic(path, data)?;
    Ok(fs::metadata(path).map(|m| mtime_ms(&m)).unwrap_or(0))
}

// ------------------------------------------------------------------ server helpers

pub(crate) async fn put(sftp: &SftpSession, remote: &str, data: &[u8]) -> Result<(), String> {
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
    // SFTP v3 rename won't replace a file; try the atomic OpenSSH extension first.
    if sftp.posix_rename(tmp.clone(), remote.to_string()).await.unwrap_or(false) {
        return Ok(());
    }
    if sftp.try_exists(remote.to_string()).await.unwrap_or(false) {
        let _ = sftp.remove_file(remote.to_string()).await;
    }
    sftp.rename(tmp, remote.to_string()).await.map_err(|e| format!("{remote}: {e}"))
}

pub(crate) async fn get(sftp: &SftpSession, remote: &str) -> Result<Vec<u8>, String> {
    sftp.read(remote.to_string()).await.map_err(|e| format!("{remote}: {e}"))
}

async fn parent_dir(sftp: &SftpSession, remote: &str, made: &mut HashSet<String>) -> Result<(), String> {
    match remote.rsplit_once('/') {
        Some((d, _)) => ensure_dir(sftp, d, made).await,
        None => Ok(()),
    }
}

#[derive(Serialize, Deserialize)]
struct LockFile {
    device: String,
    name: String,
    until: u64,
}

async fn take_lock(sftp: &SftpSession, base: &str, me: &Device) -> Result<(), String> {
    let path = format!("{base}/{META}/lock.json");
    if let Ok(b) = sftp.read(path.clone()).await {
        if let Ok(l) = serde_json::from_slice::<LockFile>(&b) {
            if l.device != me.id && l.until > now_s() {
                return Err(format!("BUSY:{}", l.name));
            }
        }
    }
    let l = LockFile { device: me.id.clone(), name: me.name.clone(), until: now_s() + LOCK_SECS };
    put(sftp, &path, &serde_json::to_vec(&l).unwrap()).await?;
    // Two computers starting at the same instant: the last writer wins; the other backs off.
    let b = sftp.read(path).await.map_err(|e| e.to_string())?;
    match serde_json::from_slice::<LockFile>(&b) {
        Ok(l) if l.device == me.id => Ok(()),
        Ok(l) => Err(format!("BUSY:{}", l.name)),
        Err(_) => Ok(()),
    }
}

async fn drop_lock(sftp: &SftpSession, base: &str) {
    let _ = sftp.remove_file(format!("{base}/{META}/lock.json")).await;
}

/// The server's record. Missing (a first sync) gives an empty record; any other failure
/// is an error, never an empty record, because an empty one would read as "every file
/// was deleted on the server".
async fn read_state(sftp: &SftpSession, base: &str) -> Result<RemoteState, String> {
    let path = format!("{base}/{META}/state.json");
    match sftp.read(path.clone()).await {
        Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("The server's sync record ({path}) is damaged: {e}")),
        Err(e) => match sftp.try_exists(path.clone()).await {
            Ok(false) => Ok(RemoteState::default()),
            _ => Err(format!("Could not read the server's sync record ({path}): {e}")),
        },
    }
}

/// Error code for a sync that would delete many local files; the front end asks first.
pub const MANY_DELETES: &str = "MANY_DELETES:";

/// True when `n` local deletions out of `total` files is enough to ask first.
fn too_many_deletes(n: usize, total: usize) -> bool {
    n > 20 || (n >= 5 && n * 10 > total)
}

async fn write_state(sftp: &SftpSession, base: &str, st: &RemoteState) -> Result<(), String> {
    put(sftp, &format!("{base}/{META}/state.json"), &serde_json::to_vec(st).unwrap()).await
}

/// "notes.md" -> "notes (from LAPTOP, 2026-12-17 21-40).md"
fn conflict_name(rel: &str, who: &str, stamp: &str) -> String {
    let (dir, file) = match rel.rsplit_once('/') {
        Some((d, f)) => (format!("{d}/"), f),
        None => (String::new(), rel),
    };
    let who: String = who.chars().map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c }).collect();
    let tag = if stamp.is_empty() { format!("from {who}") } else { format!("from {who}, {stamp}") };
    match file.rfind('.').filter(|&i| i > 0) {
        Some(i) => format!("{dir}{} ({tag}){}", &file[..i], &file[i..]),
        None => format!("{dir}{file} ({tag})"),
    }
}

// ------------------------------------------------------------------ the sync

#[derive(Debug, PartialEq)]
enum Act {
    Up,
    Down,
    DelHere,
    DelThere,
    Conflict,
    Agree, // same content both sides, base just catches up
}

fn decide(l: Option<&String>, b: Option<&String>, r: Option<&String>) -> Option<Act> {
    let lc = l != b;
    let rc = r != b;
    match (lc, rc) {
        (false, false) => None,
        (true, false) => Some(if l.is_some() { Act::Up } else if r.is_some() { Act::DelThere } else { Act::Agree }),
        (false, true) => Some(if r.is_some() { Act::Down } else { Act::DelHere }),
        (true, true) => Some(if l == r {
            Act::Agree
        } else if l.is_none() {
            Act::Down // deleted here but changed there: keep their version
        } else if r.is_none() {
            Act::Up // deleted there but changed here: keep ours
        } else {
            Act::Conflict
        }),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run(
    cfg: &BackupConfig,
    vault: &str,
    state_dir: &str,
    passphrase: Option<String>,
    me: &Device,
    closing: bool,
    allow_deletes: bool,
    progress: impl Fn(Progress),
) -> Result<SyncResult, String> {
    let root = PathBuf::from(vault);
    if !root.is_dir() {
        return Err(format!("The vault folder {vault} is missing."));
    }
    let rules = rules_of(cfg);
    let limit = if cfg.max_file_mb > 0.0 { (cfg.max_file_mb * 1024.0 * 1024.0) as u64 } else { u64::MAX };
    let bpath = base_path(state_dir, vault, cfg);
    let mut base: Base = read_json(&bpath);

    // Local files and their hashes (re-hashed only when size or time changed).
    let mut res = SyncResult::default();
    let local: BTreeMap<String, BaseFile> = {
        let root = root.clone();
        let known = base.files.clone();
        let walk_rules = rules_of_clone(&rules);
        let (files, big) = tokio::task::spawn_blocking(move || {
            let mut list = Vec::new();
            collect(&root, "", &walk_rules, 0, &mut list);
            let mut out = BTreeMap::new();
            let mut big = Vec::new();
            for (rel, abs, size, mt) in list {
                if !syncable(&rel) {
                    continue;
                }
                if size > limit {
                    big.push(rel);
                    continue;
                }
                let hash = match known.get(&rel) {
                    Some(k) if k.size == size && k.mtime == mt => k.hash.clone(),
                    _ => match fs::read(&abs) {
                        Ok(b) => hash_bytes(&b),
                        Err(_) => continue,
                    },
                };
                out.insert(rel, BaseFile { hash, size, mtime: mt });
            }
            (out, big)
        })
        .await
        .map_err(|e| e.to_string())?;
        res.too_big = big;
        files
    };
    let ignored: BTreeSet<String> = res.too_big.iter().cloned().collect();

    let (sftp, fp) = connect(cfg, passphrase).await?;
    res.host_key = fp;
    let rbase = cfg.remote_root();
    let mut made = HashSet::new();
    ensure_dir(&sftp, &format!("{rbase}/{META}"), &mut made).await?;
    if let Err(e) = take_lock(&sftp, &rbase, me).await {
        let _ = sftp.close().await;
        return Err(e);
    }
    let out = sync_locked(&sftp, &rbase, &root, &rules, limit, &ignored, &local, &mut base, me, closing, allow_deletes, &mut made, &mut res, &progress).await;
    write_json(&bpath, &base);
    drop_lock(&sftp, &rbase).await;
    let _ = sftp.close().await;
    out.map(|_| res)
}

fn rules_of_clone(r: &Rules) -> Rules {
    Rules { pats: r.pats.clone(), include_history: r.include_history }
}

#[allow(clippy::too_many_arguments)]
async fn sync_locked(
    sftp: &SftpSession,
    rbase: &str,
    root: &Path,
    rules: &Rules,
    limit: u64,
    ignored: &BTreeSet<String>,
    local: &BTreeMap<String, BaseFile>,
    base: &mut Base,
    me: &Device,
    closing: bool,
    allow_deletes: bool,
    made: &mut HashSet<String>,
    res: &mut SyncResult,
    progress: &impl Fn(Progress),
) -> Result<(), String> {
    let mut state = read_state(sftp, rbase).await?;
    // Paths that could leave the vault ("../", "C:\\", ...) are never acted on.
    for k in state.files.keys().filter(|k| !safe_rel(k)) {
        res.errors.push(format!("Refused an unsafe path from the server: {k:?}"));
    }
    base.files.retain(|k, _| safe_rel(k));
    let remote: BTreeMap<String, RemoteFile> = state
        .files
        .iter()
        .filter(|(k, v)| safe_rel(k) && wanted(k, rules) && v.size <= limit && !ignored.contains(*k))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();

    let mut rels: BTreeSet<&String> = BTreeSet::new();
    rels.extend(local.keys());
    rels.extend(remote.keys());
    rels.extend(base.files.keys().filter(|k| wanted(k, rules) && !ignored.contains(*k)));

    let mut plan = Vec::new();
    for rel in rels {
        let l = local.get(rel).map(|f| &f.hash);
        let b = base.files.get(rel).map(|f| &f.hash);
        let r = remote.get(rel).map(|f| &f.hash);
        match decide(l, b, r) {
            None => res.unchanged += 1,
            Some(a) => plan.push((rel.clone(), a)),
        }
    }

    // Safety brake: a sync that would delete many files here asks first.
    let dels = plan.iter().filter(|(_, a)| *a == Act::DelHere).count();
    if !allow_deletes && too_many_deletes(dels, local.len()) {
        return Err(format!("{MANY_DELETES}{dels}"));
    }

    let total = plan.len();
    let now = now_s();
    let mut renewed = std::time::Instant::now();
    for (i, (rel, act)) in plan.into_iter().enumerate() {
        progress(Progress { done: i, total, file: rel.clone() });
        let rpath = format!("{rbase}/{rel}");
        let step: Result<(), String> = async {
            let lpath = local_path(root, &rel)?;
            match act {
                Act::Agree => {
                    match local.get(&rel) {
                        Some(f) => {
                            base.files.insert(rel.clone(), f.clone());
                        }
                        None => {
                            base.files.remove(&rel);
                        }
                    }
                    Ok(())
                }
                Act::Up => {
                    let f = &local[&rel];
                    let data = fs::read(&lpath).map_err(|e| format!("{rel}: {e}"))?;
                    parent_dir(sftp, &rpath, made).await?;
                    put(sftp, &rpath, &data).await?;
                    // The file may have changed while we read it; record what we sent.
                    let h = crate::sync::hash_bytes(&data);
                    state.files.insert(rel.clone(), RemoteFile { hash: h.clone(), size: data.len() as u64, by: me.name.clone(), time: now });
                    base.files.insert(rel.clone(), BaseFile { hash: h, size: f.size, mtime: f.mtime });
                    res.uploaded += 1;
                    res.bytes += data.len() as u64;
                    Ok(())
                }
                Act::Down => {
                    let data = get(sftp, &rpath).await?;
                    let mt = write_local(&lpath, &data)?;
                    base.files.insert(rel.clone(), BaseFile { hash: hash_bytes(&data), size: data.len() as u64, mtime: mt });
                    res.downloaded += 1;
                    res.bytes += data.len() as u64;
                    res.changed_here.push(lpath.to_string_lossy().into_owned());
                    Ok(())
                }
                Act::DelHere => {
                    if lpath.exists() {
                        trash::delete(&lpath).map_err(|e| format!("{rel}: {e}"))?;
                    }
                    base.files.remove(&rel);
                    res.deleted_here += 1;
                    res.changed_here.push(lpath.to_string_lossy().into_owned());
                    Ok(())
                }
                Act::DelThere => {
                    // Kept in the server's trash folder rather than erased.
                    let t = format!("{rbase}/{META}/trash/{rel}");
                    parent_dir(sftp, &t, made).await?;
                    if sftp.try_exists(t.clone()).await.unwrap_or(false) {
                        let _ = sftp.remove_file(t.clone()).await;
                    }
                    if sftp.try_exists(rpath.clone()).await.unwrap_or(false) {
                        sftp.rename(rpath.clone(), t).await.map_err(|e| format!("{rel}: {e}"))?;
                    }
                    state.files.remove(&rel);
                    base.files.remove(&rel);
                    res.deleted_there += 1;
                    Ok(())
                }
                Act::Conflict => {
                    // Keep both: theirs beside ours under a new name, then ours as the main copy.
                    let theirs = get(sftp, &rpath).await?;
                    let who = remote.get(&rel).map(|f| f.by.clone()).filter(|s| !s.is_empty()).unwrap_or_else(|| "server".into());
                    let crel = conflict_name(&rel, &who, &me.stamp);
                    let cpath = local_path(root, &crel)?;
                    let cmt = write_local(&cpath, &theirs)?;
                    let ch = hash_bytes(&theirs);
                    let rc = format!("{rbase}/{crel}");
                    parent_dir(sftp, &rc, made).await?;
                    put(sftp, &rc, &theirs).await?;
                    state.files.insert(crel.clone(), RemoteFile { hash: ch.clone(), size: theirs.len() as u64, by: who, time: now });
                    base.files.insert(crel.clone(), BaseFile { hash: ch, size: theirs.len() as u64, mtime: cmt });
                    let ours = fs::read(&lpath).map_err(|e| format!("{rel}: {e}"))?;
                    put(sftp, &rpath, &ours).await?;
                    let oh = hash_bytes(&ours);
                    state.files.insert(rel.clone(), RemoteFile { hash: oh.clone(), size: ours.len() as u64, by: me.name.clone(), time: now });
                    let f = &local[&rel];
                    base.files.insert(rel.clone(), BaseFile { hash: oh, size: f.size, mtime: f.mtime });
                    res.conflicts.push(crel);
                    res.changed_here.push(cpath.to_string_lossy().into_owned());
                    res.bytes += (theirs.len() + ours.len()) as u64;
                    Ok(())
                }
            }
        }
        .await;
        if let Err(e) = step {
            res.errors.push(e);
        }
        if renewed.elapsed() >= std::time::Duration::from_secs(LOCK_RENEW_SECS) {
            // Long syncs: renew the lock well before it runs out, and checkpoint the server's record.
            let _ = take_lock(sftp, rbase, me).await;
            let _ = write_state(sftp, rbase, &state).await;
            renewed = std::time::Instant::now();
        }
    }
    progress(Progress { done: total, total, file: String::new() });
    state.devices.insert(me.id.clone(), DeviceInfo { name: me.name.clone(), last_sync: now, open: !closing });
    res.others = state.devices.iter().filter(|(k, _)| **k != me.id).map(|(_, d)| d.clone()).collect();
    write_state(sftp, rbase, &state).await
}

// ------------------------------------------------------------------ commands

/// Syncs the vault with the server. `closing` marks this computer as no longer open.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn backup_run(
    app: AppHandle,
    config: BackupConfig,
    vault: String,
    state_dir: String,
    passphrase: Option<String>,
    full: Option<bool>,
    device: Device,
    closing: Option<bool>,
    allow_deletes: Option<bool>,
) -> Result<SyncResult, String> {
    // Two windows may ask at once; the second waits, then finds little left to do.
    static ONE_AT_A_TIME: std::sync::LazyLock<tauri::async_runtime::Mutex<()>> = std::sync::LazyLock::new(Default::default);
    let _turn = ONE_AT_A_TIME.lock().await;
    if full.unwrap_or(false) {
        // "Check everything again": forget the base so every file is compared by content.
        let _ = fs::remove_file(base_path(&state_dir, &vault, &config));
    }
    run(&config, &vault, &state_dir, passphrase, &device, closing.unwrap_or(false), allow_deletes.unwrap_or(false), |p| {
        let _ = app.emit("backup-progress", p);
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEntry {
    rel: String,
    size: u64,
    by: String,
    time: u64,
    trashed: bool,
}

async fn list_trash(sftp: &SftpSession, dir: String, rel: String, out: &mut Vec<RemoteEntry>, depth: usize) {
    if depth > 12 {
        return;
    }
    let Ok(rd) = sftp.read_dir(dir.clone()).await else { return };
    for e in rd {
        let name = e.file_name();
        if name == "." || name == ".." || name.ends_with(".forgepad-upload") {
            continue;
        }
        let r = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
        let md = e.metadata();
        if md.is_dir() {
            Box::pin(list_trash(sftp, format!("{dir}/{name}"), r, out, depth + 1)).await;
        } else {
            out.push(RemoteEntry { rel: r, size: md.size.unwrap_or(0), by: String::new(), time: md.mtime.unwrap_or(0) as u64, trashed: true });
        }
    }
}

/// What's on the server: synced files plus the server's trash.
#[tauri::command]
pub async fn backup_list_remote(config: BackupConfig, passphrase: Option<String>) -> Result<Vec<RemoteEntry>, String> {
    let (sftp, _) = connect(&config, passphrase).await?;
    let rbase = config.remote_root();
    let st = match read_state(&sftp, &rbase).await {
        Ok(st) => st,
        Err(e) => {
            let _ = sftp.close().await;
            return Err(e);
        }
    };
    let mut out: Vec<RemoteEntry> =
        st.files.into_iter().map(|(rel, f)| RemoteEntry { rel, size: f.size, by: f.by, time: f.time, trashed: false }).collect();
    list_trash(&sftp, format!("{rbase}/{META}/trash"), String::new(), &mut out, 0).await;
    let _ = sftp.close().await;
    Ok(out)
}

fn remote_of(cfg: &BackupConfig, rel: &str, trashed: bool) -> Result<String, String> {
    if !safe_rel(rel) {
        return Err(format!("Refused an unsafe path: {rel:?}"));
    }
    let b = cfg.remote_root();
    Ok(if trashed { format!("{b}/{META}/trash/{rel}") } else { format!("{b}/{rel}") })
}

/// One server file as text (decrypted if it's from a secure folder and unlocked).
#[tauri::command]
pub async fn backup_fetch(config: BackupConfig, passphrase: Option<String>, rel: String, trashed: bool) -> Result<String, String> {
    let (sftp, _) = connect(&config, passphrase).await?;
    let data = get(&sftp, &remote_of(&config, &rel, trashed)?).await;
    let _ = sftp.close().await;
    let plain = crate::secure::open_bytes(data?)?;
    Ok(String::from_utf8_lossy(&plain).into_owned())
}

/// Copies server files into `dest` (the vault, or a new folder for a full restore).
/// A local file in the way goes to this computer's trash first. Returns the paths written.
#[tauri::command]
pub async fn backup_restore(
    config: BackupConfig,
    passphrase: Option<String>,
    dest: String,
    rels: Vec<String>,
    trashed: bool,
    all: Option<bool>,
) -> Result<Vec<String>, String> {
    let (sftp, _) = connect(&config, passphrase).await?;
    let rbase = config.remote_root();
    let list: Vec<String> = if all.unwrap_or(false) {
        match read_state(&sftp, &rbase).await {
            Ok(st) => st.files.into_keys().collect(),
            Err(e) => {
                let _ = sftp.close().await;
                return Err(e);
            }
        }
    } else {
        rels
    };
    let root = PathBuf::from(&dest);
    let mut written = Vec::new();
    let mut errors = Vec::new();
    for rel in list {
        let r = async {
            let data = get(&sftp, &remote_of(&config, &rel, trashed)?).await?;
            let lp = local_path(&root, &rel)?;
            if lp.exists() && !all.unwrap_or(false) {
                trash::delete(&lp).map_err(|e| format!("{rel}: {e}"))?;
            }
            write_local(&lp, &data)?;
            Ok::<_, String>(lp.to_string_lossy().into_owned())
        }
        .await;
        match r {
            Ok(p) => written.push(p),
            Err(e) => errors.push(e),
        }
    }
    let _ = sftp.close().await;
    if !errors.is_empty() && written.is_empty() {
        return Err(errors.join("\n"));
    }
    Ok(written)
}

/// This computer's name, for "from LAPTOP" conflict copies and the status bar.
#[tauri::command]
pub fn device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .or_else(|| fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_string()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "this computer".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decisions() {
        let a = "a".to_string();
        let b = "b".to_string();
        let c = "c".to_string();
        assert_eq!(decide(Some(&a), Some(&a), Some(&a)), None);
        assert_eq!(decide(Some(&b), Some(&a), Some(&a)), Some(Act::Up));
        assert_eq!(decide(Some(&a), Some(&a), Some(&b)), Some(Act::Down));
        assert_eq!(decide(None, Some(&a), Some(&a)), Some(Act::DelThere));
        assert_eq!(decide(Some(&a), Some(&a), None), Some(Act::DelHere));
        assert_eq!(decide(Some(&b), Some(&a), Some(&c)), Some(Act::Conflict));
        assert_eq!(decide(Some(&b), Some(&a), Some(&b)), Some(Act::Agree));
        assert_eq!(decide(None, Some(&a), Some(&b)), Some(Act::Down));
        assert_eq!(decide(Some(&b), Some(&a), None), Some(Act::Up));
        assert_eq!(decide(Some(&a), None, None), Some(Act::Up));
        assert_eq!(decide(Some(&a), None, Some(&b)), Some(Act::Conflict));
        assert_eq!(decide(None, None, Some(&b)), Some(Act::Down));
    }

    #[test]
    fn unsafe_paths_refused() {
        for bad in ["", "../x", "a/../../x", "/etc/passwd", "a//b", "./a", "..\\..\\x.bat", "C:\\Users\\x", "C:x", "a\nb", "a/.."] {
            assert!(!safe_rel(bad), "{bad:?}");
            assert!(local_path(Path::new("/v"), bad).is_err(), "{bad:?}");
        }
        for good in ["a.md", "notes/a b.md", ".forgepad/secure-key.age", "x/..y/z..md"] {
            assert!(safe_rel(good), "{good:?}");
        }
        assert_eq!(local_path(Path::new("/v"), "a/b.md").unwrap(), Path::new("/v/a/b.md"));
        assert!(!too_many_deletes(3, 10));
        assert!(too_many_deletes(5, 40));
        assert!(!too_many_deletes(5, 100));
        assert!(too_many_deletes(21, 100000));
    }

    #[test]
    fn names_and_rules() {
        assert_eq!(conflict_name("notes/a.md", "LAPTOP", "2026-12-17 21-40"), "notes/a (from LAPTOP, 2026-12-17 21-40).md");
        assert_eq!(conflict_name("README", "PC", ""), "README (from PC)");
        let r = Rules { pats: vec![glob_to_regex("node_modules").unwrap()], include_history: false };
        assert!(wanted("a/b.md", &r));
        assert!(!wanted(".temp/x.md", &r));
        assert!(wanted(".forgepad/colours.json", &r) && !wanted(".forgepad/origins.json", &r));
        assert!(!wanted(".versionhistory/a_1.gz", &r));
        assert!(!wanted("x/node_modules/y.js", &r));
        assert!(wanted(".forgepad/secure-key.age", &r));
        assert!(!wanted(".forgepad/origins.json", &r));
    }

    /// Two computers against a real SSH server. Set FP_SSH_PORT, FP_SSH_USER, FP_SSH_KEY,
    /// then: cargo test sync_e2e -- --ignored
    #[test]
    #[ignore]
    fn sync_e2e() {
        let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        let tmp = std::env::temp_dir().join(format!("fp-sync-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let (va, vb, remote) = (tmp.join("A"), tmp.join("B"), tmp.join("remote"));
        let (sa, sb) = (tmp.join("stateA"), tmp.join("stateB"));
        fs::create_dir_all(va.join("notes")).unwrap();
        fs::create_dir_all(&vb).unwrap();
        fs::create_dir_all(va.join(".temp")).unwrap();
        fs::write(va.join("notes/a.md"), "one").unwrap();
        fs::write(va.join("b.md"), "bee").unwrap();
        fs::write(va.join(".temp/draft.md"), "draft").unwrap();
        let mut cfg = BackupConfig {
            host: "127.0.0.1".into(),
            port: std::env::var("FP_SSH_PORT").unwrap().parse().unwrap(),
            user: std::env::var("FP_SSH_USER").unwrap(),
            key_path: std::env::var("FP_SSH_KEY").unwrap(),
            remote_dir: remote.to_string_lossy().into(),
            host_key: String::new(),
            max_file_mb: 0.0,
            include_history: true,
            exclude: vec![],
        };
        let fp = rt.block_on(crate::backup::backup_test(cfg.clone(), None)).unwrap_err();
        cfg.host_key = fp.trim_start_matches(crate::backup::HOSTKEY_UNKNOWN).to_string();
        let a = Device { id: "A".into(), name: "DESKTOP".into(), stamp: "s1".into() };
        let b = Device { id: "B".into(), name: "LAPTOP".into(), stamp: "s2".into() };
        let go = |v: &PathBuf, s: &PathBuf, d: &Device| {
            rt.block_on(run(&cfg, &v.to_string_lossy(), &s.to_string_lossy(), None, d, false, true, |_| {})).unwrap()
        };
        // A uploads; B (empty) downloads; drafts never travel.
        let r = go(&va, &sa, &a);
        assert_eq!(r.uploaded, 2, "{r:?}");
        let r = go(&vb, &sb, &b);
        assert_eq!(r.downloaded, 2, "{r:?}");
        assert_eq!(r.others.len(), 1);
        assert_eq!(fs::read_to_string(vb.join("notes/a.md")).unwrap(), "one");
        assert!(!vb.join(".temp").exists());
        // Edit on B -> reaches A.
        fs::write(vb.join("b.md"), "bee two").unwrap();
        go(&vb, &sb, &b);
        let r = go(&va, &sa, &a);
        assert_eq!(r.downloaded, 1, "{r:?}");
        assert_eq!(fs::read_to_string(va.join("b.md")).unwrap(), "bee two");
        // Both edit the same file -> conflict copy, nothing lost.
        fs::write(va.join("notes/a.md"), "from A").unwrap();
        fs::write(vb.join("notes/a.md"), "from B").unwrap();
        go(&va, &sa, &a);
        let r = go(&vb, &sb, &b);
        assert_eq!(r.conflicts, vec!["notes/a (from DESKTOP, s2).md".to_string()], "{r:?}");
        assert_eq!(fs::read_to_string(vb.join("notes/a.md")).unwrap(), "from B");
        assert_eq!(fs::read_to_string(vb.join("notes/a (from DESKTOP, s2).md")).unwrap(), "from A");
        let r = go(&va, &sa, &a);
        assert_eq!(fs::read_to_string(va.join("notes/a.md")).unwrap(), "from B", "{r:?}");
        assert!(va.join("notes/a (from DESKTOP, s2).md").exists());
        // Delete on A -> server trash, and gone on B (to B's trash can).
        fs::remove_file(va.join("b.md")).unwrap();
        let r = go(&va, &sa, &a);
        assert_eq!(r.deleted_there, 1, "{r:?}");
        assert!(remote.join(".forgepad-sync/trash/b.md").exists());
        // B's trash can is the system one, so just check the decision on B.
        let r = rt.block_on(run(&cfg, &vb.to_string_lossy(), &sb.to_string_lossy(), None, &b, true, true, |_| {}));
        match r {
            Ok(r) => assert!(r.deleted_here == 1 || !r.errors.is_empty(), "{r:?}"),
            Err(e) => panic!("{e}"),
        }
        // A server record naming a path outside the vault is refused, never written.
        let st_path = remote.join(".forgepad-sync/state.json");
        let good = fs::read(&st_path).unwrap();
        let mut st: serde_json::Value = serde_json::from_slice(&good).unwrap();
        let evil = RemoteFile { hash: "x".into(), size: 1, by: "EVIL".into(), time: 0 };
        st["files"]["../escaped.md"] = serde_json::to_value(&evil).unwrap();
        fs::write(&st_path, serde_json::to_vec(&st).unwrap()).unwrap();
        let r = go(&va, &sa, &a);
        assert!(r.errors.iter().any(|e| e.contains("unsafe path")), "{r:?}");
        assert!(!tmp.join("escaped.md").exists(), "wrote outside the vault");
        fs::write(&st_path, &good).unwrap();
        // A damaged server record stops the sync instead of deleting everything here.
        fs::write(&st_path, b"{ not json").unwrap();
        let e = rt.block_on(run(&cfg, &va.to_string_lossy(), &sa.to_string_lossy(), None, &a, false, true, |_| {})).unwrap_err();
        assert!(e.contains("damaged"), "{e}");
        assert!(va.join("notes/a.md").exists());
        fs::write(&st_path, &good).unwrap();
        // Many deletions at once need the user's OK first; nothing is touched until then.
        for i in 0..30 {
            fs::write(va.join(format!("bulk{i}.md")), format!("{i}")).unwrap();
        }
        go(&va, &sa, &a);
        go(&vb, &sb, &b);
        for i in 0..30 {
            fs::remove_file(va.join(format!("bulk{i}.md"))).unwrap();
        }
        go(&va, &sa, &a);
        let e = rt.block_on(run(&cfg, &vb.to_string_lossy(), &sb.to_string_lossy(), None, &b, false, false, |_| {})).unwrap_err();
        assert_eq!(e, format!("{MANY_DELETES}30"));
        assert!(vb.join("bulk0.md").exists());

        // A lock held by another computer blocks a sync.
        let lock = LockFile { device: "Z".into(), name: "OTHER".into(), until: now_s() + 60 };
        fs::write(remote.join(".forgepad-sync/lock.json"), serde_json::to_vec(&lock).unwrap()).unwrap();
        let e = rt.block_on(run(&cfg, &va.to_string_lossy(), &sa.to_string_lossy(), None, &a, false, true, |_| {})).unwrap_err();
        assert_eq!(e, "BUSY:OTHER");
        let _ = fs::remove_dir_all(&tmp);
    }
}
