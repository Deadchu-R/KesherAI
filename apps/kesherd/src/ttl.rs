//! Just-in-time models with a keep-alive TTL.
//!
//! A model is loaded the first time something asks for it (not when the daemon starts), stays while it is used, and is
//! unloaded when it has been idle for its TTL, so a PC that is not chatting gives its memory back. A TTL of 0 unloads
//! on the next sweep. The loader is a trait, so a real runtime (llama.cpp, ONNX) plugs in without touching the pool.

use std::any::Any;
use std::collections::HashMap;
use std::fs::File;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

/// A loaded model: what it holds in memory, and the runtime's own handle (dropped on unload).
pub struct Loaded {
    pub bytes: u64,
    pub handle: Box<dyn Any + Send>,
}

pub trait Loader: Send + Sync {
    fn load(&self, name: &str) -> Result<Loaded, String>;
}

/// The default loader: a model is a file in the models folder, held open while loaded.
pub struct FileLoader {
    pub dir: PathBuf,
}

impl Loader for FileLoader {
    fn load(&self, name: &str) -> Result<Loaded, String> {
        if name.is_empty() || name.contains(['/', '\\', ':']) || name.contains("..") {
            return Err(format!("not a model name: {name}"));
        }
        let path = self.dir.join(name);
        let file = File::open(&path).map_err(|err| format!("{name}: {err}"))?;
        let bytes = file.metadata().map(|m| m.len()).unwrap_or(0);
        Ok(Loaded { bytes, handle: Box::new(file) })
    }
}

struct Slot {
    loaded: Loaded,
    last_used: Instant,
    ttl: Duration,
    uses: u64,
}

/// One row of `Pool::list`.
pub struct ModelInfo {
    pub name: String,
    pub bytes: u64,
    pub idle: Duration,
    pub ttl: Duration,
    pub uses: u64,
}

pub struct Pool {
    loader: Box<dyn Loader>,
    default_ttl: Duration,
    slots: Mutex<HashMap<String, Slot>>,
}

impl Pool {
    pub fn new(loader: Box<dyn Loader>, default_ttl: Duration) -> Self {
        Pool { loader, default_ttl, slots: Mutex::new(HashMap::new()) }
    }

    /// Uses a model: loads it when it is not loaded (returns true = a cold start), and restarts its idle clock.
    /// `ttl` changes how long it stays after this use (like Ollama's keep_alive).
    pub fn acquire(&self, name: &str, ttl: Option<Duration>) -> Result<bool, String> {
        let mut slots = self.slots.lock().unwrap_or_else(|p| p.into_inner());
        let now = Instant::now();
        if let Some(slot) = slots.get_mut(name) {
            slot.last_used = now;
            slot.uses += 1;
            if let Some(t) = ttl {
                slot.ttl = t;
            }
            return Ok(false);
        }
        let loaded = self.loader.load(name)?;
        slots.insert(name.to_string(), Slot { loaded, last_used: now, ttl: ttl.unwrap_or(self.default_ttl), uses: 1 });
        Ok(true)
    }

    /// Unloads now. False when it was not loaded.
    pub fn unload(&self, name: &str) -> bool {
        self.slots.lock().unwrap_or_else(|p| p.into_inner()).remove(name).is_some()
    }

    /// Unloads every model idle for at least its TTL at `now`; returns their names.
    pub fn reap(&self, now: Instant) -> Vec<String> {
        let mut slots = self.slots.lock().unwrap_or_else(|p| p.into_inner());
        let expired: Vec<String> =
            slots.iter().filter(|(_, s)| now.saturating_duration_since(s.last_used) >= s.ttl).map(|(n, _)| n.clone()).collect();
        for n in &expired {
            slots.remove(n);
        }
        expired
    }

    pub fn list(&self, now: Instant) -> Vec<ModelInfo> {
        let slots = self.slots.lock().unwrap_or_else(|p| p.into_inner());
        let mut out: Vec<ModelInfo> = slots
            .iter()
            .map(|(n, s)| ModelInfo { name: n.clone(), bytes: s.loaded.bytes, idle: now.saturating_duration_since(s.last_used), ttl: s.ttl, uses: s.uses })
            .collect();
        out.sort_by(|a, b| a.name.cmp(&b.name));
        out
    }
}

/// Sweeps the pool every `every` on its own thread, for the daemon's whole life.
pub fn spawn_reaper(pool: Arc<Pool>, every: Duration) {
    thread::spawn(move || loop {
        thread::sleep(every);
        for name in pool.reap(Instant::now()) {
            eprintln!("kesherd: unloaded {name} (idle past its TTL)");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Counting(Arc<AtomicUsize>);
    impl Loader for Counting {
        fn load(&self, name: &str) -> Result<Loaded, String> {
            if name == "missing" {
                return Err("no such model".into());
            }
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(Loaded { bytes: 10, handle: Box::new(()) })
        }
    }

    #[test]
    fn loads_on_first_use_and_unloads_after_the_ttl() {
        let loads = Arc::new(AtomicUsize::new(0));
        let pool = Pool::new(Box::new(Counting(loads.clone())), Duration::from_secs(60));
        assert!(pool.list(Instant::now()).is_empty(), "nothing is loaded at start");
        assert!(pool.acquire("small", None).unwrap());
        assert!(!pool.acquire("small", None).unwrap(), "a second use is warm");
        assert_eq!(loads.load(Ordering::SeqCst), 1);
        assert!(pool.acquire("missing", None).is_err());
        let now = Instant::now();
        assert!(pool.reap(now + Duration::from_secs(30)).is_empty());
        assert_eq!(pool.reap(now + Duration::from_secs(61)), vec!["small".to_string()]);
        assert!(pool.acquire("small", Some(Duration::ZERO)).unwrap(), "after unloading it loads again");
        assert_eq!(pool.reap(Instant::now()), vec!["small".to_string()], "TTL 0 goes on the next sweep");
    }

    #[test]
    fn the_file_loader_refuses_paths() {
        let l = FileLoader { dir: std::env::temp_dir() };
        assert!(l.load("../x").is_err());
        assert!(l.load("a/b").is_err());
    }
}
