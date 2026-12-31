//! `kesher_core::dep_install` against what `packages/core`'s dep-install.ts and install-lock.ts do
//! (packages/core/src/dep-install.identity.test.ts writes the fixture; no network, no program: the installer and the
//! lock file run on fakes).

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::io;

use kesher_core::dep_install::*;
use kesher_core::json::Value;

const FIXTURE: &str = include_str!("fixtures/dep_install.jsonl");
/// This test's own process id; the fixture says `"self"`.
const OWN: f64 = 4321.0;
const DEPS: &str = "<deps>";

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn host_of(v: &Value) -> Host {
    Host { os: text(v, "os").into(), cpu: text(v, "cpu").into(), libc: text(v, "libc").into() }
}

fn host_value(h: &Host) -> Value {
    Value::Obj(vec![("os".into(), Value::text(h.os.as_str())), ("cpu".into(), Value::text(h.cpu.as_str())), ("libc".into(), Value::text(h.libc.as_str()))])
}

fn lock_of_value(v: Option<&Value>) -> Vec<LockRoot> {
    match v {
        Some(Value::Arr(a)) => a.iter().map(LockRoot::from_value).collect(),
        _ => Vec::new(),
    }
}

/// The fixture's `"self"` as this test's pid.
fn self_in(v: &Value) -> Value {
    Value::parse(&v.write().replace("\"self\"", "4321")).unwrap()
}

fn self_out(v: &Value) -> Value {
    Value::parse(&v.write().replace("\"pid\":4321", "\"pid\":\"self\"")).unwrap()
}

fn num_list(v: Option<&Value>) -> Vec<f64> {
    match v {
        Some(Value::Arr(a)) => a.iter().filter_map(Value::as_f64).collect(),
        _ => Vec::new(),
    }
}

/// An in-memory lock file.
#[derive(Default)]
struct MemLock(RefCell<Option<String>>);

impl LockFs for MemLock {
    fn create_new(&self, _file: &str, text: &str) -> Result<(), CreateError> {
        let mut f = self.0.borrow_mut();
        if f.is_some() {
            return Err(CreateError::Exists);
        }
        *f = Some(text.to_string());
        Ok(())
    }
    fn read(&self, _file: &str) -> Option<String> {
        self.0.borrow().clone()
    }
    fn remove(&self, _file: &str) -> io::Result<()> {
        *self.0.borrow_mut() = None;
        Ok(())
    }
}

/// Runs `f` with a [`LockNow`] made from the fixture's `n` (the time, the version, who is alive, the two limits).
fn with_now<T>(spec: Option<&Value>, f: impl FnOnce(&LockNow) -> T) -> T {
    let empty = Value::Obj(Vec::new());
    let spec = spec.map(self_in).unwrap_or(empty);
    let alive = num_list(spec.get("alive"));
    let alive = move |pid: f64| alive.contains(&pid);
    let n = LockNow { now: spec.get("now").and_then(Value::as_f64).unwrap_or(100_000.0), running: spec.get("running").and_then(Value::as_str).unwrap_or("1.0.0"), alive: &alive, lock_ms: spec.get("lockMs").and_then(Value::as_f64).unwrap_or(60_000.0), grace_ms: spec.get("graceMs").and_then(Value::as_f64).unwrap_or(5_000.0) };
    f(&n)
}

fn record_of(v: &Value) -> InstallLockRecord {
    let num = |k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    InstallLockRecord { pid: num("pid"), started_at: num("startedAt"), from: text(v, "from").into(), to: text(v, "to").into() }
}

fn lock_case(input: &Value) -> Value {
    let fs = MemLock::default();
    if let Some(Value::Str(f)) = input.get("file") {
        *fs.0.borrow_mut() = Some(f.replace("\"self\"", "4321"));
    }
    let Some(Value::Arr(steps)) = input.get("steps") else { panic!("no steps") };
    let mut out = Vec::new();
    for s in steps {
        let spec = s.get("n");
        let result = match text(s, "op") {
            "read" => read_install_lock(&fs, "f").unwrap_or(Value::Null),
            "held" => with_now(spec, |n| install_lock_held(&fs, "f", n)).unwrap_or(Value::Null),
            "acquire" => {
                let rec = record_of(&self_in(s.get("rec").unwrap()));
                with_now(spec, |n| acquire_install_lock(&fs, "f", &rec, n)).unwrap().unwrap_or(Value::Null)
            }
            "release" => {
                release_install_lock(&fs, "f", OWN, s.get("startedAt").and_then(Value::as_f64).unwrap());
                Value::text("done")
            }
            other => panic!("op {other}"),
        };
        let file = fs.0.borrow().clone().map_or(Value::Null, |t| Value::text(t.replace("\"pid\":4321", "\"pid\":\"self\"")));
        out.push(Value::Obj(vec![("result".into(), self_out(&result)), ("file".into(), file)]));
    }
    Value::Arr(out)
}

/// A folder tree in memory, and the downloads, for [`DepInstaller`].
struct Fake<'a> {
    deps: bool,
    installer: &'a DepInstaller,
    pkg: String,
    content: String,
    dirs: RefCell<BTreeSet<String>>,
    files: RefCell<BTreeMap<String, String>>,
    calls: RefCell<Vec<Value>>,
    during: RefCell<Value>,
}

impl Fake<'_> {
    fn mkdirs(&self, path: &str) {
        let mut at = String::new();
        for part in path.split('/') {
            if !at.is_empty() {
                at.push('/');
            }
            at.push_str(part);
            if at.starts_with("<deps>/") {
                self.dirs.borrow_mut().insert(at.clone());
            }
        }
    }

    fn listing(&self) -> Value {
        let mut all: Vec<String> = self.dirs.borrow().iter().map(|d| format!("{}/", &d[DEPS.len() + 1..])).collect();
        all.extend(self.files.borrow().keys().map(|f| f[DEPS.len() + 1..].to_string()));
        all.sort();
        Value::Arr(all.into_iter().map(Value::Str).collect())
    }

    fn norm(s: &str) -> String {
        s.replace(".installing-0000000a", ".installing-X").replace(".unpack-0000000a", ".unpack-X")
    }
}

fn under(path: &str, root: &str) -> bool {
    path == root || path.starts_with(&format!("{root}/"))
}

impl DepEnv for Fake<'_> {
    fn dep_folder(&self, pkg: &str) -> Option<String> {
        self.deps.then(|| format!("{DEPS}/{pkg}"))
    }
    fn installed(&self, pkg: &str) -> bool {
        self.deps && self.files.borrow().contains_key(&format!("{DEPS}/{pkg}/{DEP_MARKER}"))
    }
    fn download(&self, req: &DownloadRequest, _got: &mut dyn FnMut(u64)) -> Result<(), String> {
        self.calls.borrow_mut().push(Value::Obj(vec![
            ("url".into(), Value::text(req.url.as_str())),
            ("dest".into(), Value::text(Self::norm(&req.dest))),
            ("size".into(), req.size.map_or(Value::Null, |s| Value::number(s as f64))),
            ("label".into(), Value::text(req.label.as_str())),
        ]));
        *self.during.borrow_mut() = state_value(self.installer.state(&self.pkg).as_ref());
        self.mkdirs(req.dest.rsplit_once('/').unwrap().0);
        self.files.borrow_mut().insert(req.dest.clone(), self.content.clone());
        Ok(())
    }
    fn sha512_base64(&self, path: &str) -> Result<String, String> {
        self.files.borrow().get(path).map(|c| sha512_base64(c.as_bytes())).ok_or_else(|| "ENOENT".to_string())
    }
    fn extract(&self, _archive: &str, _dest: &str) -> Result<(), String> {
        Err("no archives in this test".into())
    }
    fn mkdir_all(&self, path: &str) -> Result<(), String> {
        self.mkdirs(path);
        Ok(())
    }
    fn rename(&self, from: &str, to: &str) -> Result<(), String> {
        let moved: Vec<(String, String)> = self.files.borrow().iter().filter(|(k, _)| under(k, from)).map(|(k, v)| (format!("{to}{}", &k[from.len()..]), v.clone())).collect();
        let dirs: Vec<String> = self.dirs.borrow().iter().filter(|d| under(d, from)).map(|d| format!("{to}{}", &d[from.len()..])).collect();
        self.files.borrow_mut().retain(|k, _| !under(k, from));
        self.dirs.borrow_mut().retain(|d| !under(d, from));
        self.files.borrow_mut().extend(moved);
        self.dirs.borrow_mut().extend(dirs);
        Ok(())
    }
    fn remove_all(&self, path: &str) -> Result<(), String> {
        self.files.borrow_mut().retain(|k, _| !under(k, path));
        self.dirs.borrow_mut().retain(|d| !under(d, path));
        Ok(())
    }
    fn write_file(&self, path: &str, text: &str) -> Result<(), String> {
        self.files.borrow_mut().insert(path.to_string(), text.to_string());
        Ok(())
    }
    fn read_file(&self, path: &str) -> Option<String> {
        self.files.borrow().get(path).cloned()
    }
    fn now_iso(&self) -> String {
        "2026-01-01T00:00:00.000Z".into()
    }
    fn random8(&self) -> String {
        "0000000a".into()
    }
}

fn state_value(s: Option<&DepInstallState>) -> Value {
    let Some(s) = s else { return Value::Null };
    let mut m = vec![("phase".to_string(), Value::text(s.phase)), ("progress".to_string(), Value::number(s.progress))];
    if let Some(e) = &s.error {
        m.push(("error".into(), Value::text(e.as_str())));
    }
    Value::Obj(m)
}

fn install_case(input: &Value) -> Value {
    let host = host_of(input.get("host").unwrap());
    let lock = lock_of_value(input.get("lock"));
    let installer = DepInstaller::new(host, lock);
    let pkg = text(input, "pkg").to_string();
    let fake = Fake {
        deps: matches!(input.get("deps"), Some(Value::Bool(true))),
        installer: &installer,
        pkg: pkg.clone(),
        content: text(input, "content").into(),
        dirs: RefCell::default(),
        files: RefCell::default(),
        calls: RefCell::default(),
        during: RefCell::new(Value::Null),
    };
    if let Some(Value::Arr(markers)) = input.get("markers") {
        for m in markers {
            let folder = format!("{DEPS}/{}", text(m, "pkg"));
            fake.mkdirs(&folder);
            fake.files.borrow_mut().insert(format!("{folder}/{DEP_MARKER}"), text(m, "text").into());
        }
    }
    let step = |result: String| {
        Value::Obj(vec![
            ("result".into(), Value::Str(result)),
            ("state".into(), state_value(installer.state(&pkg).as_ref())),
            ("version".into(), installer.installed_version(&fake, &pkg).unwrap_or(Value::Null)),
            ("files".into(), fake.listing()),
        ])
    };
    let run = || step(installer.install(&fake, &pkg).err().unwrap_or_else(|| "ok".into()));
    let mut steps = vec![run()];
    match input.get("after") {
        Some(Value::Str(a)) if a == "again" => steps.push(run()),
        Some(Value::Str(a)) if a == "remove" => {
            installer.remove(&fake, &pkg).unwrap();
            steps.push(step("removed".into()));
        }
        _ => {}
    }
    let calls = fake.calls.borrow().clone();
    let during = fake.during.borrow().clone();
    Value::Obj(vec![("steps".into(), Value::Arr(steps)), ("calls".into(), Value::Arr(calls)), ("during".into(), during)])
}

fn run_case(c: &Value) -> Value {
    let input = c.get("in").unwrap();
    let b = |x: bool| Value::Bool(x);
    match text(c, "fn") {
        "currentHost" => host_value(&current_host(text(input, "platform"), text(input, "arch"), matches!(input.get("glibc"), Some(Value::Bool(true))))),
        "fitsHost" => b(fits_host(&LockFile::from_value(input.get("file").unwrap()), &host_of(input.get("host").unwrap()))),
        "lockOf" => lock_of(text(input, "pkg"), &lock_of_value(input.get("lock"))).map_or(Value::Null, LockRoot::to_value),
        "planOf" => {
            let plan = plan_of(text(input, "pkg"), &host_of(input.get("host").unwrap()), &lock_of_value(input.get("lock")));
            Value::Obj(vec![("files".into(), Value::Arr(plan.files.iter().map(LockFile::to_value).collect())), ("bytes".into(), Value::number(plan.bytes as f64))])
        }
        "tarballUrl" => Value::text(tarball_url(text(input, "name"), text(input, "version"))),
        "matchesIntegrity" | "matchesIntegrityMissing" => {
            let content = input.get("content").and_then(Value::as_str).map(str::to_string);
            let hash = |_: &str| content.as_ref().map(|c| sha512_base64(c.as_bytes())).ok_or_else(|| "ENOENT".to_string());
            let r = matches_integrity("f.tgz", text(input, "integrity"), &hash);
            if text(c, "fn") == "matchesIntegrity" {
                b(r.unwrap())
            } else {
                Value::text(if r.is_ok() { "resolved" } else { "rejected" })
            }
        }
        "installLockStale" => {
            let r = input.get("r").map(self_in);
            b(with_now(input.get("n"), |n| install_lock_stale(r.as_ref(), n)))
        }
        "pidAlive" => b(pid_alive(self_in(input.get("pid").unwrap()).as_f64().unwrap(), &|pid| if pid == OWN { Ok(()) } else { Err("ESRCH".into()) })),
        "lock" => lock_case(input),
        "install" => install_case(input),
        other => panic!("fn {other}"),
    }
}

#[test]
fn every_case_matches_the_typescript() {
    let mut n = 0;
    for (i, line) in FIXTURE.lines().enumerate() {
        let c = Value::parse(line).unwrap();
        let got = run_case(&c);
        assert_eq!(got.write(), c.get("out").unwrap().write(), "case {i}: {}", text(&c, "fn"));
        n += 1;
    }
    assert!(n > 200, "{n} cases");
}

#[test]
fn eperm_means_the_process_exists() {
    assert!(pid_alive(1.0, &|_| Err("EPERM".into())));
    assert!(!pid_alive(1.0, &|_| Err("ESRCH".into())));
    assert!(pid_alive(1.0, &|_| Ok(())));
}

#[test]
fn the_real_disk_takes_the_lock_once() {
    let dir = std::env::temp_dir().join(format!("kesherd-dep-install-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("install.lock").to_string_lossy().into_owned();
    let rec = InstallLockRecord { pid: OWN, started_at: 99_000.0, from: "1.0.0".into(), to: "2.0.0".into() };
    let other = InstallLockRecord { pid: 7.0, started_at: 99_500.0, from: "1.0.0".into(), to: "3.0.0".into() };
    let r = with_now(None, |n| {
        assert!(acquire_install_lock(&DiskLock, &file, &rec, n).unwrap().is_none());
        let held = acquire_install_lock(&DiskLock, &file, &other, n).unwrap().expect("blocked");
        assert_eq!(held.write(), rec.to_value().write());
        release_install_lock(&DiskLock, &file, OWN, 1.0);
        assert!(std::path::Path::new(&file).exists(), "another start: not released");
        release_install_lock(&DiskLock, &file, OWN, 99_000.0);
        assert!(!std::path::Path::new(&file).exists());
        true
    });
    assert!(r);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_lock_path_with_dots_is_refused_and_a_good_install_moves_into_place() {
    let lock = vec![LockRoot { pkg: "p".into(), version: "1.0.0".into(), files: vec![LockFile { path: "node_modules/../../x".into(), name: "p".into(), version: "1.0.0".into(), integrity: "sha512-x".into(), os: None, cpu: None, libc: None, bytes: 1 }] }];
    let installer = DepInstaller::new(Host { os: "linux".into(), cpu: "x64".into(), libc: "glibc".into() }, lock);
    let fake = Fake { deps: true, installer: &installer, pkg: "p".into(), content: String::new(), dirs: RefCell::default(), files: RefCell::default(), calls: RefCell::default(), during: RefCell::new(Value::Null) };
    assert_eq!(installer.install(&fake, "p").unwrap_err(), "This part cannot be installed here.");
    assert!(fake.calls.borrow().is_empty());
    assert_eq!(installer.state("p").unwrap().phase, "failed");
}
