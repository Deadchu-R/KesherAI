//! Who runs a work loop, the app or kesherd (UA-28), so that both never feed at once. The app is the owner unless it
//! hands a loop over, and a hand-over is a lease: the app renews it while it runs and does not start that loop itself
//! (packages/core/src/kesherd-work.ts). Without a renewal kesherd stops the loop. A lock file in the data folder keeps a
//! second kesherd out. The lock is behind [`Lock`], so the lead's group lock (W-4) can replace [`FileLock`].

use std::fs::{File, OpenOptions};
use std::path::PathBuf;

/// How long a hand-over holds without a renewal, ms. Shorter than the shortest of the app's loop intervals (one minute),
/// so an app that starts again and keeps a loop finds the lease of the app before it gone.
pub const LEASE_MS: f64 = 45_000.0;

/// The lock file in the data folder.
pub const LOCK_FILE: &str = "work.lock";

/// A lock that at most one holder has.
pub trait Lock: Send {
    /// Takes it, or says it is already this holder's; `false` when another has it.
    fn hold(&mut self) -> bool;
    /// Lets it go.
    fn let_go(&mut self);
}

/// A lock on a file. The system frees it when the process ends, so a crashed holder leaves nothing stale.
#[derive(Debug)]
pub struct FileLock {
    path: PathBuf,
    file: Option<File>,
}

impl FileLock {
    /// The work lock of a data folder; nothing is made until it is taken.
    pub fn new(data: &std::path::Path) -> FileLock {
        FileLock { path: data.join(LOCK_FILE), file: None }
    }
}

impl Lock for FileLock {
    fn hold(&mut self) -> bool {
        if self.file.is_some() {
            return true;
        }
        let Ok(file) = OpenOptions::new().create(true).truncate(false).write(true).open(&self.path) else { return false };
        if file.try_lock().is_err() {
            return false;
        }
        self.file = Some(file);
        true
    }

    fn let_go(&mut self) {
        // Closing the file frees the lock.
        self.file = None;
    }
}

/// Which loops kesherd can run and which of them the app has handed over.
pub struct Owner {
    lock: Box<dyn Lock>,
    can: Vec<&'static str>,
    leases: Vec<(&'static str, f64)>,
    held: bool,
    ready: Box<dyn Fn() -> bool + Send>,
}

impl Owner {
    /// `can` are the loops this kesherd has a real host for.
    pub fn new(lock: Box<dyn Lock>, can: Vec<&'static str>) -> Owner {
        Owner { lock, can, leases: Vec::new(), held: false, ready: Box::new(|| true) }
    }

    /// Offers and runs nothing while `ready` says no.
    #[must_use]
    pub fn gated(mut self, ready: impl Fn() -> bool + Send + 'static) -> Owner {
        self.ready = Box::new(ready);
        self
    }

    /// The loops the app may hand over: none while another holds the lock.
    pub fn offer(&mut self) -> Vec<&'static str> {
        if !(self.ready)() {
            return Vec::new();
        }
        self.held = !self.can.is_empty() && self.lock.hold();
        if self.held { self.can.clone() } else { Vec::new() }
    }

    /// The app hands `names` over, or renews them; answers those kesherd took.
    pub fn release(&mut self, names: &[&str], now: f64) -> Vec<&'static str> {
        let taken: Vec<&'static str> = self.offer().into_iter().filter(|n| names.contains(n)).collect();
        for name in &taken {
            self.leases.retain(|(n, _)| n != name);
            self.leases.push((name, now + LEASE_MS));
        }
        taken
    }

    /// Whether kesherd runs this loop now.
    pub fn may_run(&self, name: &str, now: f64) -> bool {
        self.held && (self.ready)() && self.leases.iter().any(|(n, until)| *n == name && now < *until)
    }

    /// Hands everything back and frees the lock.
    pub fn give_back(&mut self) {
        self.leases.clear();
        self.held = false;
        self.lock.let_go();
    }
}
