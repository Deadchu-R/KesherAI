//! Who runs a group that the app and kesherd can both run (docs/KESHERD.md, "The owner lock"; TR11 for the task
//! runner). The other half is packages/core/src/group-lock.ts: the same files, the same rules. Library only.
//!
//! The record of `<file>` is the highest-numbered `<file>.engine.<n>`. A new owner creates number `n + 1` with a hard
//! link of a file it wrote first, so of two that try only one gets the number, and no file is ever removed to make
//! room. An owner is displaced only when its process is gone, or when its last heartbeat is older than this boot of the
//! computer (its process id may be another program's by now). What cannot be read counts as held.

use std::collections::BTreeSet;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::json::Value;

/// How far before the boot a heartbeat must be to count as from an earlier one: room for a clock set forward a little.
const BOOT_MARGIN_MS: u64 = 5 * 60_000;
/// How often a claim starts over when the records change under it.
const TRIES: usize = 20;

/// The tokens this process holds: a record with its own process id and another token is a dead predecessor's.
static HELD: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// The side that runs the group.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Owner {
    /// The app.
    App,
    /// kesherd.
    Kesherd,
}

impl Owner {
    fn word(self) -> &'static str {
        match self {
            Owner::App => "app",
            Owner::Kesherd => "kesherd",
        }
    }
}

/// What a record says about an owner.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holder {
    /// Which side.
    pub owner: Owner,
    /// Its process.
    pub pid: u32,
    /// Its last heartbeat, in ms since 1970.
    pub at: u64,
    token: String,
}

/// Why a claim was not given.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refused {
    /// Another owner has it and lives.
    Held(Holder),
    /// The record cannot be read or written; nothing starts without the lock.
    Failed(String),
}

/// What the lock asks of the computer.
pub trait Probe {
    /// This process.
    fn pid(&self) -> u32;
    /// The time, in ms since 1970.
    fn now(&self) -> u64;
    /// Whether a process is there; true when it cannot be asked.
    fn alive(&self, pid: u32) -> bool;
    /// When the computer started, in ms since 1970; `None` when it cannot be told.
    fn booted(&self) -> Option<u64>;
}

/// This computer.
#[derive(Debug, Default, Clone, Copy)]
pub struct ThisComputer;

impl Probe for ThisComputer {
    fn pid(&self) -> u32 {
        std::process::id()
    }
    fn now(&self) -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
    }
    fn alive(&self, pid: u32) -> bool {
        crate::engines::supervise::pid_alive(pid)
    }
    fn booted(&self) -> Option<u64> {
        uptime_ms().map(|up| self.now().saturating_sub(up))
    }
}

#[cfg(windows)]
fn uptime_ms() -> Option<u64> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount64() -> u64;
    }
    // SAFETY: takes nothing and only reads the system's tick count.
    Some(unsafe { GetTickCount64() })
}

#[cfg(not(windows))]
fn uptime_ms() -> Option<u64> {
    let text = fs::read_to_string("/proc/uptime").ok()?;
    text.split_whitespace().next()?.parse::<f64>().ok().map(|seconds| (seconds * 1000.0) as u64)
}

/// A group held by this process. Dropping it gives it up.
#[derive(Debug)]
pub struct GroupLock {
    file: PathBuf,
    number: u64,
    me: Holder,
    took_over: Option<Holder>,
}

impl GroupLock {
    /// Takes the group whose store is `file` for `owner`.
    ///
    /// # Errors
    /// When another owner lives, or the records cannot be read or written.
    pub fn claim(file: &Path, owner: Owner) -> Result<GroupLock, Refused> {
        Self::claim_with(file, owner, &ThisComputer)
    }

    /// [`claim`](Self::claim) on a given computer (tests).
    ///
    /// # Errors
    /// As [`claim`](Self::claim).
    pub fn claim_with(file: &Path, owner: Owner, probe: &dyn Probe) -> Result<GroupLock, Refused> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let failed = |e: std::io::Error| Refused::Failed(format!("the owner record could not be written: {}", e.kind()));
        for _ in 0..TRIES {
            let Some((number, last)) = newest(file).map_err(Refused::Failed)? else { continue };
            if let Some(holder) = last.as_ref().filter(|h| lives(h, probe)) {
                return Err(Refused::Held(holder.clone()));
            }
            let token = format!("k{}-{}-{}", probe.pid(), probe.now(), NEXT.fetch_add(1, Ordering::Relaxed));
            let me = Holder { owner, pid: probe.pid(), at: probe.now(), token };
            let tmp = beside(file, &format!(".engine.tmp-{}", me.token));
            write_synced(&tmp, &text(&me, false)).map_err(failed)?;
            tokens().insert(me.token.clone());
            let made = fs::hard_link(&tmp, record(file, number + 1));
            let _ = fs::remove_file(&tmp);
            let lock = GroupLock { file: file.to_path_buf(), number: number + 1, me, took_over: last };
            match made {
                // A number that was freed while this claim looked elsewhere is not the newest: start over.
                Ok(()) if numbers(file).map_err(Refused::Failed)?.last() == Some(&lock.number) => {
                    for old in numbers(file).map_err(Refused::Failed)?.into_iter().filter(|n| *n < lock.number) {
                        let _ = fs::remove_file(record(file, old));
                    }
                    return Ok(lock);
                }
                Ok(()) => {
                    let _ = fs::remove_file(record(file, lock.number));
                }
                Err(e) if matches!(e.kind(), ErrorKind::AlreadyExists | ErrorKind::PermissionDenied) => {}
                Err(e) => return Err(failed(e)),
            }
            // Dropping `lock` here forgets its token and changes no record: it does not hold the newest one.
        }
        Err(Refused::Failed("the owner record keeps changing".into()))
    }

    /// The dead owner this claim took over from, so the caller can say so.
    pub fn took_over(&self) -> Option<&Holder> {
        self.took_over.as_ref()
    }

    /// Whether the group is still this process's: asked before anything is started. False when it cannot be told.
    pub fn held(&self) -> bool {
        matches!(newest(&self.file), Ok(Some((n, Some(holder)))) if n == self.number && holder.token == self.me.token)
    }

    /// Writes a new heartbeat. False when the group is no longer this process's or the record cannot be written.
    pub fn beat(&mut self) -> bool {
        if !self.held() {
            return false;
        }
        self.me.at = ThisComputer.now();
        self.replace(false)
    }

    fn replace(&self, free: bool) -> bool {
        let tmp = beside(&self.file, &format!(".engine.tmp-{}", self.me.token));
        let done = write_synced(&tmp, &text(&self.me, free))
            .and_then(|()| kesher_base::owned::patiently(|| fs::rename(&tmp, record(&self.file, self.number))));
        if done.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        done.is_ok()
    }
}

impl Drop for GroupLock {
    /// The record stays, marked free, so the numbers never start again.
    fn drop(&mut self) {
        if self.held() {
            self.replace(true);
        }
        tokens().remove(&self.me.token);
    }
}

/// Who has the group of `file` now; `None` when nobody living does.
///
/// # Errors
/// When the records cannot be read.
pub fn holder(file: &Path) -> Result<Option<Holder>, String> {
    for _ in 0..TRIES {
        if let Some((_, last)) = newest(file)? {
            return Ok(last.filter(|h| lives(h, &ThisComputer)));
        }
    }
    Err("the owner record keeps changing".into())
}

fn tokens() -> std::sync::MutexGuard<'static, BTreeSet<String>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

fn lives(holder: &Holder, probe: &dyn Probe) -> bool {
    if holder.pid == probe.pid() {
        return tokens().contains(&holder.token);
    }
    let earlier_boot = probe.booted().is_some_and(|boot| holder.at.saturating_add(BOOT_MARGIN_MS) < boot);
    !earlier_boot && probe.alive(holder.pid)
}

fn beside(file: &Path, suffix: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn record(file: &Path, number: u64) -> PathBuf {
    beside(file, &format!(".engine.{number}"))
}

/// The numbers of the records there are, in order.
fn numbers(file: &Path) -> Result<Vec<u64>, String> {
    let unreadable = |_| "the owner records cannot be listed".to_string();
    let folder = file.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let prefix = format!("{}.engine.", file.file_name().and_then(|n| n.to_str()).ok_or("no file name")?);
    let mut all = Vec::new();
    for entry in fs::read_dir(folder).map_err(unreadable)? {
        let name = entry.map_err(unreadable)?.file_name();
        let number = name.to_str().and_then(|n| n.strip_prefix(&prefix));
        all.extend(number.filter(|n| n.bytes().all(|b| b.is_ascii_digit())).and_then(|n| n.parse::<u64>().ok()));
    }
    all.sort_unstable();
    Ok(all)
}

/// The newest record's number (0: none) and the owner it names (`None`: given up). The outer `None`: it went away
/// while being read.
#[allow(clippy::type_complexity)]
fn newest(file: &Path) -> Result<Option<(u64, Option<Holder>)>, String> {
    let Some(number) = numbers(file)?.last().copied() else { return Ok(Some((0, None))) };
    let text = match kesher_base::owned::patiently(|| fs::read_to_string(record(file, number))) {
        Ok(text) => text,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(format!("the owner record {number} cannot be read")),
    };
    parse(&text).map(|holder| Some((number, holder))).ok_or_else(|| format!("the owner record {number} cannot be read"))
}

fn parse(text: &str) -> Option<Option<Holder>> {
    let value = Value::parse(text)?;
    let whole = |key: &str| value.get(key).and_then(Value::as_f64).filter(|n| *n >= 0.0 && n.fract() == 0.0);
    let owner = match value.get("owner")?.as_str()? {
        "app" => Owner::App,
        "kesherd" => Owner::Kesherd,
        _ => return None,
    };
    let pid = u32::try_from(whole("pid")? as u64).ok()?;
    let holder = Holder { owner, pid, at: whole("at")? as u64, token: value.get("token")?.as_str()?.to_string() };
    Some((value.get("free") != Some(&Value::Bool(true))).then_some(holder))
}

fn text(holder: &Holder, free: bool) -> String {
    let free = if free { ",\"free\":true" } else { "" };
    format!(
        "{{\"owner\":\"{}\",\"pid\":{},\"at\":{},\"token\":{}{free}}}",
        holder.owner.word(),
        holder.pid,
        holder.at,
        Value::Str(holder.token.clone()).write()
    )
}

fn write_synced(file: &Path, text: &str) -> std::io::Result<()> {
    let mut out = fs::File::create(file)?;
    out.write_all(text.as_bytes())?;
    out.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Fake<'a> {
        pid: u32,
        now: u64,
        booted: u64,
        living: &'a [u32],
        /// Runs once, when the lock asks about a process: another claim in the middle of this one.
        meanwhile: RefCell<Option<Box<dyn FnOnce()>>>,
    }

    impl<'a> Fake<'a> {
        fn new(pid: u32, living: &'a [u32]) -> Self {
            Fake { pid, now: 10_000_000, booted: 1_000_000, living, meanwhile: RefCell::new(None) }
        }
    }

    impl Probe for Fake<'_> {
        fn pid(&self) -> u32 {
            self.pid
        }
        fn now(&self) -> u64 {
            self.now
        }
        fn alive(&self, pid: u32) -> bool {
            if let Some(other) = self.meanwhile.borrow_mut().take() {
                other();
            }
            self.living.contains(&pid)
        }
        fn booted(&self) -> Option<u64> {
            Some(self.booted)
        }
    }

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesherd-group-lock-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn one_owner_until_it_gives_the_group_up_or_dies() {
        let dir = folder("one");
        let file = dir.join("task-inbox.json");
        let app = GroupLock::claim_with(&file, Owner::App, &Fake::new(11, &[11, 22])).unwrap();
        assert!(app.held() && app.took_over().is_none());
        let kesherd = Fake::new(22, &[11, 22]);
        assert!(matches!(GroupLock::claim_with(&file, Owner::Kesherd, &kesherd), Err(Refused::Held(h)) if h.owner == Owner::App && h.pid == 11));
        drop(app);
        let mine = GroupLock::claim_with(&file, Owner::Kesherd, &kesherd).unwrap();
        assert!(mine.held() && mine.took_over().is_none(), "given up, not taken over");
        // The process is gone: the group is recovered, and the old holder no longer has it.
        let next = GroupLock::claim_with(&file, Owner::App, &Fake::new(33, &[33])).unwrap();
        assert_eq!(next.took_over().map(|h| (h.owner, h.pid)), Some((Owner::Kesherd, 22)));
        assert!(next.held() && !mine.held());
        drop(mine);
        assert!(next.held(), "giving up a lost group changes nothing");
        assert_eq!(numbers(&file).unwrap().len(), 1);
        drop(next);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_heartbeat_from_before_the_boot_is_stale_and_a_reused_own_id_too() {
        let dir = folder("boot");
        let file = dir.join("q.json");
        fs::write(record(&file, 4), r#"{"owner":"app","pid":11,"at":1000,"token":"old"}"#).unwrap();
        let lock = GroupLock::claim_with(&file, Owner::Kesherd, &Fake::new(22, &[11, 22])).unwrap();
        assert_eq!((lock.number, lock.took_over().map(|h| h.pid)), (5, Some(11)));
        drop(lock);
        // A record with this process's id that this process does not hold is a dead one's.
        fs::write(record(&file, 9), r#"{"owner":"app","pid":22,"at":9000000,"token":"old"}"#).unwrap();
        let lock = GroupLock::claim_with(&file, Owner::Kesherd, &Fake::new(22, &[22])).unwrap();
        assert_eq!(lock.number, 10);
        assert!(matches!(GroupLock::claim_with(&file, Owner::App, &Fake::new(22, &[22])), Err(Refused::Held(_))));
        drop(lock);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_claim_that_another_one_overtakes_is_refused() {
        let dir = folder("race");
        let file = dir.join("q.json");
        fs::write(record(&file, 1), r#"{"owner":"app","pid":11,"at":9000000,"token":"dead"}"#).unwrap();
        let slow = Fake::new(22, &[22, 33]);
        let other = std::sync::Arc::new(Mutex::new(None));
        let (kept, path) = (std::sync::Arc::clone(&other), file.clone());
        *slow.meanwhile.borrow_mut() = Some(Box::new(move || {
            *kept.lock().unwrap() = Some(GroupLock::claim_with(&path, Owner::App, &Fake::new(33, &[22, 33])).unwrap());
        }));
        assert!(matches!(GroupLock::claim_with(&file, Owner::Kesherd, &slow), Err(Refused::Held(h)) if h.pid == 33));
        assert!(other.lock().unwrap().as_ref().unwrap().held());
        other.lock().unwrap().take();
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn of_many_claims_at_once_one_wins() {
        let dir = folder("many");
        let file = dir.join("q.json");
        for _ in 0..20 {
            let gate = std::sync::Arc::new(std::sync::Barrier::new(8));
            let claims: Vec<_> = (0..8)
                .map(|_| {
                    let (gate, file) = (std::sync::Arc::clone(&gate), file.clone());
                    std::thread::spawn(move || {
                        gate.wait();
                        GroupLock::claim(&file, Owner::Kesherd)
                    })
                })
                .collect();
            let claims: Vec<_> = claims.into_iter().map(|t| t.join().unwrap()).collect();
            assert_eq!(claims.iter().filter(|c| c.is_ok()).count(), 1);
            assert!(claims.iter().flatten().all(GroupLock::held));
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn what_cannot_be_read_counts_as_held_and_the_apps_record_is_read() {
        let dir = folder("bad");
        let file = dir.join("q.json");
        for bad in ["", "{", r#"{"owner":"other","pid":1,"at":1,"token":"t"}"#, r#"{"owner":"app","pid":-1,"at":1,"token":"t"}"#] {
            fs::write(record(&file, 1), bad).unwrap();
            assert!(matches!(GroupLock::claim(&file, Owner::Kesherd), Err(Refused::Failed(_))), "{bad}");
            assert!(holder(&file).is_err());
        }
        // As group-lock.ts writes it.
        fs::write(record(&file, 1), r#"{"owner":"app","pid":11,"at":9000000,"token":"a11-x"}"#).unwrap();
        assert!(matches!(GroupLock::claim_with(&file, Owner::Kesherd, &Fake::new(22, &[11])), Err(Refused::Held(h)) if h.owner == Owner::App));
        fs::write(record(&file, 1), r#"{"owner":"app","pid":11,"at":9000000,"token":"a11-x","free":true}"#).unwrap();
        assert!(GroupLock::claim_with(&file, Owner::Kesherd, &Fake::new(22, &[11])).is_ok());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn this_computer_tells_its_processes_and_its_boot() {
        assert!(ThisComputer.alive(std::process::id()));
        assert!(!ThisComputer.alive(u32::MAX - 1));
        if let Some(boot) = ThisComputer.booted() {
            assert!(boot <= ThisComputer.now());
        }
    }
}
