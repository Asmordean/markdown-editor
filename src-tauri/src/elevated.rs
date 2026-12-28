//! Files only an administrator may read or change, such as those in /etc or in C:\Windows.
//!
//! ForgePad never runs with more rights itself. For one file at a time it asks the system to run
//! something small as administrator, and the system asks the person: on Linux polkit (`pkexec`) runs
//! `tee` or `cat` with the file's name, on Windows UAC runs ForgePad's own `helper`, which writes the
//! file and ends. The page asks first too (writeFile and readFile in src/main.js).
use crate::encoding::{encode, Encoding};
use crate::{opened, secure, Opened};
use std::path::Path;

/// The password was refused or the question closed. The page knows this word (src/platform.js).
#[cfg(any(target_os = "linux", windows))]
const CANCELLED: &str = "ADMIN_CANCELLED";

#[tauri::command]
pub async fn write_text_as_admin(path: String, contents: String, secure: Option<bool>, encoding: Option<Encoding>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = encode(&contents, encoding.unwrap_or_default())?;
        let data = secure::for_disk(Path::new(&path), &bytes, secure.unwrap_or(false))?;
        system::write(&real(&path)?, &data)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn open_file_as_admin(path: String) -> Result<Opened, String> {
    tauri::async_runtime::spawn_blocking(move || opened(&path, system::read(&real(&path)?)?))
        .await
        .map_err(|e| e.to_string())?
}

/// The full path with links followed, so that the system's question names the file that is meant.
fn real(path: &str) -> Result<String, String> {
    if !Path::new(path).is_absolute() {
        return Err(format!("{path}: not a full path"));
    }
    // A folder that can't be looked into can't be followed either.
    Ok(std::fs::canonicalize(path).ok().and_then(|p| p.to_str().map(plain)).unwrap_or_else(|| path.to_string()))
}

/// Windows gives full paths as \\?\C:\…, which people don't know.
fn plain(path: &str) -> String {
    match path.strip_prefix(r"\\?\") {
        Some(p) if !p.starts_with(r"UNC\") => p.to_string(),
        _ => path.to_string(),
    }
}

/// For the copy of ForgePad that UAC started: writes the file and gives the exit code. None: a normal start.
pub fn helper() -> Option<i32> {
    #[cfg(windows)]
    return system::helper();
    #[cfg(not(windows))]
    None
}

#[cfg(target_os = "linux")]
mod system {
    use super::CANCELLED;
    use std::io::Write;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Output, Stdio};

    /// `tee` writes into the file that is there, so it keeps its owner, permissions and labels (as sudoedit does).
    pub fn write(path: &str, data: &[u8]) -> Result<(), String> {
        run("tee", path, Some(data)).map(|_| ())
    }

    pub fn read(path: &str) -> Result<Vec<u8>, String> {
        run("cat", path, None).map(|o| o.stdout)
    }

    /// Not looked up in PATH, which other programs can change.
    fn tool(name: &str) -> Result<PathBuf, String> {
        ["/usr/bin", "/bin", "/run/current-system/sw/bin"]
            .iter()
            .map(|dir| Path::new(dir).join(name))
            .find(|p| p.exists())
            .ok_or_else(|| format!("{name} wasn’t found on this system."))
    }

    fn run(name: &str, path: &str, input: Option<&[u8]>) -> Result<Output, String> {
        let mut child = Command::new("pkexec")
            .arg("--disable-internal-agent") // its own question would be in a terminal nobody sees
            .arg(tool(name)?)
            .arg("--")
            .arg(path)
            .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
            .stdout(if input.is_some() { Stdio::null() } else { Stdio::piped() })
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| match e.kind() {
                std::io::ErrorKind::NotFound => "This needs polkit (the pkexec command), which isn’t installed.".to_string(),
                _ => format!("pkexec: {e}"),
            })?;
        // This fails when nothing was started; the exit code then says why.
        let sent = match (child.stdin.take(), input) {
            (Some(mut pipe), Some(data)) => pipe.write_all(data),
            _ => Ok(()),
        };
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
        match out.status.code() {
            Some(0) => sent.map(|()| out).map_err(|e| format!("{path}: {e}")),
            Some(126) => Err(CANCELLED.into()),
            Some(127) if said.contains("No authentication agent") => {
                Err("Your desktop has no window that asks for an administrator’s password (a polkit agent), so this can’t be done from here.".into())
            }
            Some(127) => Err(if said.is_empty() { "You weren’t given permission.".into() } else { said }),
            _ => Err(if said.is_empty() { format!("{path}: {}", out.status) } else { said }),
        }
    }
}

#[cfg(windows)]
mod system {
    use super::CANCELLED;
    use std::ffi::OsStr;
    use std::io::{Error, Write};
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, WAIT_OBJECT_0};
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject, INFINITE};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    const ARG: &str = "--write-as-admin";
    const CHANGED: i32 = -2; // the text handed over isn't what ForgePad wrote
    const FAILED: i32 = -3; // no error number from the system

    fn hash(data: &[u8]) -> String {
        ring::digest::digest(&ring::digest::SHA256, data).as_ref().iter().map(|b| format!("{b:02x}")).collect()
    }

    /// The text goes through a file in the temp folder. Its hash is on the command line, which other
    /// programs can't change, so the helper writes only what was really in the editor.
    pub fn write(path: &str, data: &[u8]) -> Result<(), String> {
        if path.contains('"') {
            return Err(format!("{path}: not a file name"));
        }
        let when = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let tmp = std::env::temp_dir().join(format!("forgepad-{}-{when}.tmp", std::process::id()));
        std::fs::write(&tmp, data).map_err(|e| format!("{}: {e}", tmp.display()))?;
        let done = ask(&format!("{ARG} \"{}\" {} \"{path}\"", tmp.display(), hash(data)));
        let _ = std::fs::remove_file(&tmp);
        match done? {
            0 => Ok(()),
            CHANGED => Err("The text was changed by another program on its way, so nothing was written.".into()),
            FAILED => Err(format!("{path}: it could not be written")),
            code => Err(format!("{path}: {}", Error::from_raw_os_error(code))),
        }
    }

    pub fn read(_path: &str) -> Result<Vec<u8>, String> {
        Err("Reading files as administrator isn’t possible on Windows.".into())
    }

    /// Runs ForgePad as administrator, once Windows has asked, and waits for its exit code.
    fn ask(params: &str) -> Result<i32, String> {
        let wide = |s: &OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
        let exe = wide(std::env::current_exe().map_err(|e| e.to_string())?.as_os_str());
        let params = wide(OsStr::new(params));
        // SAFETY: the strings outlive the call, and the process handle is closed once.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let mut info = SHELLEXECUTEINFOW {
                cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
                fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
                lpVerb: w!("runas"),
                lpFile: PCWSTR(exe.as_ptr()),
                lpParameters: PCWSTR(params.as_ptr()),
                nShow: SW_HIDE.0,
                ..Default::default()
            };
            if let Err(e) = ShellExecuteExW(&mut info) {
                return Err(if e.code() == ERROR_CANCELLED.to_hresult() { CANCELLED.into() } else { e.to_string() });
            }
            let mut code = 0;
            let ended = WaitForSingleObject(info.hProcess, INFINITE) == WAIT_OBJECT_0 && GetExitCodeProcess(info.hProcess, &mut code).is_ok();
            let _ = CloseHandle(info.hProcess);
            Ok(if ended { code as i32 } else { FAILED })
        }
    }

    pub fn helper() -> Option<i32> {
        let args: Vec<_> = std::env::args_os().skip(1).collect();
        let [arg, tmp, wanted, path] = args.as_slice() else { return None };
        if arg != ARG {
            return None;
        }
        let write = || -> std::io::Result<i32> {
            let data = std::fs::read(tmp)?;
            if wanted.to_str() != Some(&hash(&data)) {
                return Ok(CHANGED);
            }
            // Into the file that's there, so it keeps its owner and permissions.
            let mut f = std::fs::File::create(path)?;
            f.write_all(&data)?;
            f.sync_all()?;
            Ok(0)
        };
        Some(write().unwrap_or_else(|e| e.raw_os_error().unwrap_or(FAILED)))
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
mod system {
    const NO: &str = "Saving as administrator isn’t possible on this system.";
    pub fn write(_path: &str, _data: &[u8]) -> Result<(), String> {
        Err(NO.into())
    }
    pub fn read(_path: &str) -> Result<Vec<u8>, String> {
        Err(NO.into())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn paths_for_the_question() {
        assert_eq!(super::plain(r"\\?\C:\Windows\x.ini"), r"C:\Windows\x.ini");
        assert_eq!(super::plain(r"\\?\UNC\server\share\x"), r"\\?\UNC\server\share\x");
        assert!(super::real("etc/hosts").is_err());
        #[cfg(unix)]
        {
            let dir = std::env::temp_dir().join(format!("forgepad-real-{}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("file"), "x").unwrap();
            let _ = std::os::unix::fs::symlink(dir.join("file"), dir.join("link"));
            let real = std::fs::canonicalize(dir.join("file")).unwrap();
            assert_eq!(super::real(dir.join("link").to_str().unwrap()).unwrap(), real.to_str().unwrap());
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}
