//! The one-tap install of an optional package and the installer's process mutex (`packages/core/src/dep-install.ts`
//! and `install-lock.ts`). A library nothing calls yet: every disk, download and archive call is behind a small trait
//! ([`DepEnv`], [`LockFs`]), so the decisions, arguments and texts are the TypeScript's and a test needs no network
//! or program.
//!
//! Differences from the TypeScript, on purpose: it is synchronous (a download reports its progress to a callback
//! instead of a 500 ms timer, and a second `install` of a package that runs cannot happen, so there is no joining);
//! a lock path with a `..` part is refused up front, so no folder or delete leaves the package's own folder; the
//! integrity string is matched by hand (`^sha512-(.+)$`: one or more characters, none a line break).

use std::cell::RefCell;
use std::collections::HashMap;
use std::io;

use aws_lc_rs::digest;
use kesher_base::json::Value;

/// The marker file written when an install has finished (`DEP_MARKER`).
pub const DEP_MARKER: &str = ".kesher-dep.json";

/// The system the app runs on, as the lock names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Host {
    /// Operating system (`win32`, `linux`, `darwin`).
    pub os: String,
    /// Processor (`x64`, `arm64`).
    pub cpu: String,
    /// `glibc`, `musl` or `""` (not Linux).
    pub libc: String,
}

/// `currentHost`, with what the TypeScript reads from `process` given: `glibc_runtime` is whether the report names a
/// glibc runtime version.
pub fn current_host(platform: &str, arch: &str, glibc_runtime: bool) -> Host {
    let libc = if platform == "linux" { if glibc_runtime { "glibc" } else { "musl" } } else { "" };
    Host { os: platform.to_string(), cpu: arch.to_string(), libc: libc.to_string() }
}

/// One tarball of the lock.
#[derive(Debug, Clone, PartialEq)]
pub struct LockFile {
    /// Folder, relative to the package's own folder.
    pub path: String,
    /// The npm name.
    pub name: String,
    /// The version.
    pub version: String,
    /// npm's `sha512-…` integrity ("" when unknown).
    pub integrity: String,
    /// Systems it is for (`None`: every system).
    pub os: Option<Vec<String>>,
    /// Processors it is for.
    pub cpu: Option<Vec<String>>,
    /// C libraries it is for.
    pub libc: Option<Vec<String>>,
    /// Tarball size in bytes (0 when unknown).
    pub bytes: u64,
}

/// One optional package and its tarballs.
#[derive(Debug, Clone, PartialEq)]
pub struct LockRoot {
    /// The npm name.
    pub pkg: String,
    /// The version.
    pub version: String,
    /// The tarballs, the package itself first.
    pub files: Vec<LockFile>,
}

fn text_of(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn list_of(v: &Value, key: &str) -> Option<Vec<String>> {
    match v.get(key) {
        Some(Value::Arr(a)) => Some(a.iter().filter_map(Value::as_str).map(str::to_string).collect()),
        _ => None,
    }
}

impl LockFile {
    /// Reads a lock file entry (a missing member is empty / `None` / 0).
    pub fn from_value(v: &Value) -> LockFile {
        LockFile {
            path: text_of(v, "path"),
            name: text_of(v, "name"),
            version: text_of(v, "version"),
            integrity: text_of(v, "integrity"),
            os: list_of(v, "os"),
            cpu: list_of(v, "cpu"),
            libc: list_of(v, "libc"),
            bytes: v.get("bytes").and_then(Value::as_f64).map_or(0, |n| n as u64),
        }
    }

    /// The entry as the lock writes it (key order `path`, `name`, `version`, `integrity`, `os`, `cpu`, `libc`, `bytes`).
    pub fn to_value(&self) -> Value {
        let list = |l: &Vec<String>| Value::Arr(l.iter().map(|s| Value::text(s.as_str())).collect());
        let mut m = vec![
            ("path".to_string(), Value::text(self.path.as_str())),
            ("name".to_string(), Value::text(self.name.as_str())),
            ("version".to_string(), Value::text(self.version.as_str())),
            ("integrity".to_string(), Value::text(self.integrity.as_str())),
        ];
        for (k, l) in [("os", &self.os), ("cpu", &self.cpu), ("libc", &self.libc)] {
            if let Some(l) = l {
                m.push((k.to_string(), list(l)));
            }
        }
        m.push(("bytes".to_string(), Value::number(self.bytes as f64)));
        Value::Obj(m)
    }
}

impl LockRoot {
    /// Reads a lock entry.
    pub fn from_value(v: &Value) -> LockRoot {
        let files = match v.get("files") {
            Some(Value::Arr(a)) => a.iter().map(LockFile::from_value).collect(),
            _ => Vec::new(),
        };
        LockRoot { pkg: text_of(v, "pkg"), version: text_of(v, "version"), files }
    }

    /// The entry as the lock writes it.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("pkg".to_string(), Value::text(self.pkg.as_str())),
            ("version".to_string(), Value::text(self.version.as_str())),
            ("files".to_string(), Value::Arr(self.files.iter().map(LockFile::to_value).collect())),
        ])
    }
}

/// `fitsHost`: whether the tarball is for that system (no restriction is for every system). A list that is there but
/// empty fits nothing, as an empty array does in the TypeScript.
pub fn fits_host(file: &LockFile, host: &Host) -> bool {
    let has = |l: &Option<Vec<String>>, x: &str| l.as_ref().is_none_or(|l| l.iter().any(|s| s == x));
    has(&file.os, &host.os) && has(&file.cpu, &host.cpu) && (file.libc.is_none() || host.libc.is_empty() || has(&file.libc, &host.libc))
}

/// `lockOf`: the entry of an optional package.
pub fn lock_of<'a>(pkg: &str, lock: &'a [LockRoot]) -> Option<&'a LockRoot> {
    lock.iter().find(|r| r.pkg == pkg)
}

/// The tarballs one package needs on a system.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    /// The files to download, in install order.
    pub files: Vec<LockFile>,
    /// Their total size in bytes.
    pub bytes: u64,
}

/// `planOf`.
pub fn plan_of(pkg: &str, host: &Host, lock: &[LockRoot]) -> Plan {
    let files: Vec<LockFile> = lock_of(pkg, lock).map(|r| r.files.iter().filter(|f| fits_host(f, host)).cloned().collect()).unwrap_or_default();
    let bytes = files.iter().map(|f| f.bytes).sum();
    Plan { files, bytes }
}

/// `tarballUrl`: where npm keeps a tarball.
pub fn tarball_url(name: &str, version: &str) -> String {
    let base = name.rsplit('/').next().unwrap_or_default();
    format!("https://registry.npmjs.org/{name}/-/{base}-{version}.tgz")
}

/// The base64 text of a SHA-512 digest of the bytes (what npm's integrity holds after `sha512-`).
pub fn sha512_base64(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let d = digest::digest(&digest::SHA512, bytes);
    let mut out = String::new();
    for c in d.as_ref().chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        out.push(A[(n >> 18) as usize & 63] as char);
        out.push(A[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { A[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { A[n as usize & 63] as char } else { '=' });
    }
    out
}

/// `matchesIntegrity`: whether the file's SHA-512 (given by `hash`, the base64 text of its digest) matches an npm
/// integrity string. A string that is not `sha512-<one or more characters>` is false without reading the file.
///
/// # Errors
/// What `hash` says when the file cannot be read.
pub fn matches_integrity(path: &str, integrity: &str, hash: &dyn Fn(&str) -> Result<String, String>) -> Result<bool, String> {
    let Some(want) = integrity.strip_prefix("sha512-") else { return Ok(false) };
    if want.is_empty() || want.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
        return Ok(false);
    }
    Ok(hash(path)? == want)
}

/// How an install stands.
#[derive(Debug, Clone, PartialEq)]
pub struct DepInstallState {
    /// `running` or `failed`.
    pub phase: &'static str,
    /// 0 to 1, over the whole package.
    pub progress: f64,
    /// Why it failed (a short sentence).
    pub error: Option<String>,
}

/// One download the installer asks for.
#[derive(Debug, Clone, PartialEq)]
pub struct DownloadRequest {
    /// Where from.
    pub url: String,
    /// Where to.
    pub dest: String,
    /// The size in bytes, when known.
    pub size: Option<u64>,
    /// What the downloads circle shows.
    pub label: String,
}

/// Everything the installer does to the world.
pub trait DepEnv {
    /// `depFolder`: the package's own folder, or `None` when no deps folder is set.
    fn dep_folder(&self, pkg: &str) -> Option<String>;
    /// `installedDep`: whether a finished install of it is there.
    fn installed(&self, pkg: &str) -> bool;
    /// Downloads and waits; `got` is told the bytes received so far. `Err` is the short reason.
    fn download(&self, req: &DownloadRequest, got: &mut dyn FnMut(u64)) -> Result<(), String>;
    /// The base64 text of the SHA-512 digest of a file.
    fn sha512_base64(&self, path: &str) -> Result<String, String>;
    /// Unpacks an archive into a folder (made if missing).
    fn extract(&self, archive: &str, dest: &str) -> Result<(), String>;
    /// `mkdir -p`.
    fn mkdir_all(&self, path: &str) -> Result<(), String>;
    /// Moves a file or folder.
    fn rename(&self, from: &str, to: &str) -> Result<(), String>;
    /// `rm -rf` (a missing path is fine). Only called with a path inside the package's own folder or its work folder.
    fn remove_all(&self, path: &str) -> Result<(), String>;
    /// Writes a file.
    fn write_file(&self, path: &str, text: &str) -> Result<(), String>;
    /// Reads a text file (`None` when it cannot be read).
    fn read_file(&self, path: &str) -> Option<String>;
    /// The time now as `toISOString` writes it.
    fn now_iso(&self) -> String;
    /// Eight random hex characters.
    fn random8(&self) -> String;
}

fn join(base: &str, rest: &str) -> String {
    format!("{base}/{rest}")
}

/// The file name of a downloaded tarball: every UTF-16 unit outside `[A-Za-z0-9_.-]` becomes `_`.
fn safe_name(name: &str) -> String {
    name.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-') { c.to_string() } else { "_".repeat(c.len_utf16()) }).collect()
}

/// Installs optional packages and remembers how each stands for the interface.
pub struct DepInstaller {
    host: Host,
    lock: Vec<LockRoot>,
    states: RefCell<HashMap<String, DepInstallState>>,
}

impl DepInstaller {
    /// A installer for a system and a list of what can be installed.
    pub fn new(host: Host, lock: Vec<LockRoot>) -> DepInstaller {
        DepInstaller { host, lock, states: RefCell::new(HashMap::new()) }
    }

    /// The running or failed state, or `None` when nothing is going on.
    pub fn state(&self, pkg: &str) -> Option<DepInstallState> {
        self.states.borrow().get(pkg).cloned()
    }

    fn set(&self, pkg: &str, phase: &'static str, progress: f64, error: Option<String>) {
        self.states.borrow_mut().insert(pkg.to_string(), DepInstallState { phase, progress, error });
    }

    /// Installs a package: `Ok` when it is installed, `Err` with a short, calm reason when not.
    pub fn install(&self, env: &dyn DepEnv, pkg: &str) -> Result<(), String> {
        if env.installed(pkg) {
            return Ok(());
        }
        self.set(pkg, "running", 0.0, None);
        match self.run(env, pkg) {
            Ok(()) => {
                self.states.borrow_mut().remove(pkg);
                Ok(())
            }
            Err(e) => {
                self.set(pkg, "failed", 0.0, Some(e.clone()));
                Err(e)
            }
        }
    }

    fn run(&self, env: &dyn DepEnv, pkg: &str) -> Result<(), String> {
        let folder = env.dep_folder(pkg);
        let root = lock_of(pkg, &self.lock);
        let (Some(folder), Some(root)) = (folder, root) else { return Err("This part cannot be installed here.".into()) };
        let Plan { files, bytes } = plan_of(pkg, &self.host, &self.lock);
        if files.is_empty() || files.iter().any(|f| f.integrity.is_empty()) {
            return Err("This part has no install list.".into());
        }
        if files.iter().any(|f| f.path.split('/').any(|s| s == "..")) {
            return Err("This part cannot be installed here.".into());
        }
        // Built next to the final folder and moved in at the end, so a stop halfway never leaves a half package that looks installed.
        let work = format!("{folder}.installing-{}", env.random8());
        let cache = join(&work, ".download");
        env.remove_all(&work)?;
        env.mkdir_all(&cache)?;
        let built = self.build(env, pkg, root, &files, bytes, &folder, &work, &cache);
        if built.is_err() {
            let _ = env.remove_all(&work);
        }
        built
    }

    #[allow(clippy::too_many_arguments)]
    fn build(&self, env: &dyn DepEnv, pkg: &str, root: &LockRoot, files: &[LockFile], bytes: u64, folder: &str, work: &str, cache: &str) -> Result<(), String> {
        let mut done = 0u64;
        for f in files {
            let tgz = join(cache, &format!("{}-{}.tgz", safe_name(&f.name), f.version));
            let req = DownloadRequest { url: tarball_url(&f.name, &f.version), dest: tgz.clone(), size: (f.bytes != 0).then_some(f.bytes), label: format!("{} · {}", root.pkg, f.name) };
            env.download(&req, &mut |got| {
                let progress = if bytes != 0 { ((done + got) as f64 / bytes as f64).min(0.99) } else { 0.0 };
                self.set(pkg, "running", progress, None);
            })?;
            if !matches_integrity(&tgz, &f.integrity, &|p| env.sha512_base64(p))? {
                env.remove_all(&tgz)?;
                return Err(format!("{} did not match its checksum, so it was not installed. Try again.", f.name));
            }
            let out = join(work, &format!(".unpack-{}", env.random8()));
            env.extract(&tgz, &out)?;
            let parts: Vec<&str> = f.path.split('/').filter(|s| !s.is_empty()).collect();
            let target = parts.iter().fold(work.to_string(), |a, p| join(&a, p));
            let parent = parts.iter().take(parts.len().saturating_sub(1)).fold(work.to_string(), |a, p| join(&a, p));
            env.mkdir_all(&parent)?;
            env.rename(&join(&out, "package"), &target)?;
            env.remove_all(&out)?;
            env.remove_all(&tgz)?;
            done += f.bytes;
        }
        env.remove_all(cache)?;
        let marker = Value::Obj(vec![("pkg".to_string(), Value::text(pkg)), ("version".to_string(), Value::text(root.version.as_str())), ("at".to_string(), Value::text(env.now_iso()))]);
        env.write_file(&join(work, DEP_MARKER), &marker.write())?;
        env.remove_all(folder)?;
        let parent = folder.rsplit_once('/').map_or(folder, |(p, _)| p);
        env.mkdir_all(parent)?;
        env.rename(work, folder)
    }

    /// Removes an installed package: only its own folder, and only when it is in the lock.
    pub fn remove(&self, env: &dyn DepEnv, pkg: &str) -> Result<(), String> {
        match env.dep_folder(pkg) {
            Some(folder) if lock_of(pkg, &self.lock).is_some() => env.remove_all(&folder),
            _ => Ok(()),
        }
    }

    /// The installed version, when installed: the marker's `version` member as it is (the TypeScript does not check
    /// its type).
    pub fn installed_version(&self, env: &dyn DepEnv, pkg: &str) -> Option<Value> {
        let folder = env.dep_folder(pkg)?;
        let marker = Value::parse(&env.read_file(&join(&folder, DEP_MARKER))?)?;
        marker.get("version").cloned()
    }
}

// ---- install-lock.ts ----

/// What the lock file holds.
#[derive(Debug, Clone, PartialEq)]
pub struct InstallLockRecord {
    /// The process that started the installer.
    pub pid: f64,
    /// When the installer was started (ms).
    pub started_at: f64,
    /// The version that was running.
    pub from: String,
    /// The version the installer was meant to bring ("" when unknown).
    pub to: String,
}

impl InstallLockRecord {
    /// `JSON.stringify` order: `pid`, `startedAt`, `from`, `to`.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![
            ("pid".to_string(), Value::number(self.pid)),
            ("startedAt".to_string(), Value::number(self.started_at)),
            ("from".to_string(), Value::text(self.from.as_str())),
            ("to".to_string(), Value::text(self.to.as_str())),
        ])
    }
}

/// What [`install_lock_stale`] needs to know about now.
pub struct LockNow<'a> {
    /// The time now (ms).
    pub now: f64,
    /// The version that runs now.
    pub running: &'a str,
    /// Whether a process id is still alive.
    pub alive: &'a dyn Fn(f64) -> bool,
    /// How long a lock holds at most (ms).
    pub lock_ms: f64,
    /// How long after the start a lock of a process that is gone still holds (ms).
    pub grace_ms: f64,
}

/// `installLockStale`: whether a lock record no longer blocks a new install (`None` or broken: stale).
pub fn install_lock_stale(r: Option<&Value>, n: &LockNow) -> bool {
    let Some(r) = r else { return true };
    let (Some(Value::Num(_)), Some(Value::Num(_))) = (r.get("startedAt"), r.get("pid")) else { return true };
    let age = n.now - r.get("startedAt").and_then(Value::as_f64).unwrap_or(0.0);
    if age < 0.0 || age >= n.lock_ms {
        return true;
    }
    // The new version runs: the install worked.
    if matches!(r.get("to"), Some(Value::Str(to)) if !to.is_empty() && to == n.running) {
        return true;
    }
    // The process that started it is gone and the old version runs again after the grace.
    !(n.alive)(r.get("pid").and_then(Value::as_f64).unwrap_or(0.0)) && age >= n.grace_ms
}

/// `pidAlive`: `probe` is `process.kill(pid, 0)`; its `Err` holds the error code. `EPERM` means it exists.
pub fn pid_alive(pid: f64, probe: &dyn Fn(f64) -> Result<(), String>) -> bool {
    match probe(pid) {
        Ok(()) => true,
        Err(code) => code == "EPERM",
    }
}

/// Why a create failed.
#[derive(Debug)]
pub enum CreateError {
    /// The file is there (`EEXIST`).
    Exists,
    /// Anything else.
    Other(io::Error),
}

/// The lock file's disk.
pub trait LockFs {
    /// Creates the file with that text, only when it is not there (an exclusive create).
    fn create_new(&self, file: &str, text: &str) -> Result<(), CreateError>;
    /// Reads the file (`None` when it cannot be read).
    fn read(&self, file: &str) -> Option<String>;
    /// Removes the file (a missing file is fine).
    fn remove(&self, file: &str) -> io::Result<()>;
}

/// The real disk.
pub struct DiskLock;

impl LockFs for DiskLock {
    fn create_new(&self, file: &str, text: &str) -> Result<(), CreateError> {
        use std::io::Write;
        match std::fs::OpenOptions::new().write(true).create_new(true).open(file) {
            Ok(mut h) => h.write_all(text.as_bytes()).map_err(CreateError::Other),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Err(CreateError::Exists),
            Err(e) => Err(CreateError::Other(e)),
        }
    }

    fn read(&self, file: &str) -> Option<String> {
        std::fs::read_to_string(file).ok()
    }

    fn remove(&self, file: &str) -> io::Result<()> {
        match std::fs::remove_file(file) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

/// `readInstallLock`: the record (any JSON object or array), or `None` when there is none or it cannot be read.
pub fn read_install_lock(fs: &dyn LockFs, file: &str) -> Option<Value> {
    let v = Value::parse(&fs.read(file)?)?;
    matches!(v, Value::Obj(_) | Value::Arr(_)).then_some(v)
}

/// `acquireInstallLock`: writes the record with an exclusive create; a stale lock is removed first.
///
/// # Errors
/// A create that fails for another reason than the file being there, or a remove that fails.
pub fn acquire_install_lock(fs: &dyn LockFs, file: &str, rec: &InstallLockRecord, n: &LockNow) -> io::Result<Option<Value>> {
    for _ in 0..2 {
        match fs.create_new(file, &rec.to_value().write()) {
            Ok(()) => return Ok(None),
            Err(CreateError::Other(e)) => return Err(e),
            Err(CreateError::Exists) => {
                let held = read_install_lock(fs, file);
                if !install_lock_stale(held.as_ref(), n) {
                    return Ok(held);
                }
                fs.remove(file)?;
            }
        }
    }
    // Someone took it again between the remove and the create.
    Ok(Some(read_install_lock(fs, file).unwrap_or_else(|| rec.to_value())))
}

/// `installLockHeld`: the blocking record, or `None` (a stale lock is removed).
pub fn install_lock_held(fs: &dyn LockFs, file: &str, n: &LockNow) -> Option<Value> {
    let r = read_install_lock(fs, file)?;
    if !install_lock_stale(Some(&r), n) {
        return Some(r);
    }
    let _ = fs.remove(file);
    None
}

/// `releaseInstallLock`: frees the lock, but only when this process (`own_pid`) holds it (the record's pid and start match).
pub fn release_install_lock(fs: &dyn LockFs, file: &str, own_pid: f64, started_at: f64) {
    if let Some(r) = read_install_lock(fs, file) {
        let same = |key: &str, want: f64| matches!(r.get(key), Some(Value::Num(_))) && r.get(key).and_then(Value::as_f64) == Some(want);
        if !(same("pid", own_pid) && same("startedAt", started_at)) {
            return;
        }
    }
    let _ = fs.remove(file);
}
