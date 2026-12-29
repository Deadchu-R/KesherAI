//! kesherd as the one writer of the app's `config.json` (KS-14; docs/KESHERD.md, "The settings file's owner"). The app
//! builds the whole file as it always has, its secrets already sealed, and kesherd only puts that text on the disk
//! under the owner lock ([`crate::group_lock`], as TR11). kesherd has no key to a sealed value and never rewrites the
//! text, so it cannot drop or change one. The other side is packages/core/src/kesherd-settings-owner.ts.
//!
//! - `claim` takes the lock, only while the file itself says the settings are kesherd's. A second owner is refused.
//! - `write` needs the claim's `epoch`, so a write that arrives after the claim ended does nothing.
//! - `release` gives the lock up, after a write in progress. kesherd also gives it up when the asking app is gone.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, Once, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::api::{Host, Json, Request, Response};
use crate::config_keep::parse_as_javascript;
use crate::engines::supervise::pid_alive;
use crate::group_lock::{GroupLock, Owner, Refused};
use crate::json::Value;
use crate::settings_store::{write_safe, SettingsStore};

use super::settings::body_of;
use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "POST", pattern: "/v1/settings-owner/claim", handle: |req, host| claim(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/v1/settings-owner/write", handle: |req, host| write(req, host).unwrap_or_else(Response::declined) },
    Route { method: "POST", pattern: "/v1/settings-owner/release", handle: |_, host| release(host).unwrap_or_else(Response::declined) },
];

/// How often it looks whether the apps it holds the file for are still there.
const WATCH: Duration = Duration::from_secs(10);

struct Held {
    lock: GroupLock,
    epoch: String,
    app_pid: u32,
}

/// The claims of this process, by settings file. Its lock also makes writes and releases take turns.
static HELD: Mutex<BTreeMap<PathBuf, Held>> = Mutex::new(BTreeMap::new());

fn held() -> MutexGuard<'static, BTreeMap<PathBuf, Held>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

fn settings_file(host: &dyn Host) -> Option<PathBuf> {
    Some(host.data_dir()?.join("config.json"))
}

/// Whether the file says the settings are kesherd's: the new engine on and `kesherd.owners.settings` = `kesherd`.
fn chosen(file: &Path) -> bool {
    let Some(config) = fs::read_to_string(file).ok().and_then(|t| parse_as_javascript(t.strip_prefix('\u{feff}').unwrap_or(&t))) else { return false };
    let Some(kesherd) = config.get("kesherd") else { return false };
    kesherd.get("enabled") == Some(&Value::Bool(true)) && kesherd.get("owners").and_then(|o| o.get("settings")).and_then(Value::as_str) == Some("kesherd")
}

fn watch() {
    static WATCHER: Once = Once::new();
    WATCHER.call_once(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(WATCH);
            // Dropping a claim marks its record free.
            held().retain(|_, h| pid_alive(h.app_pid));
        });
    });
}

fn claim(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let file = settings_file(host)?;
    let pid = body_of(req)?.get("appPid")?.as_f64().filter(|p| p.fract() == 0.0 && *p >= 1.0 && *p <= f64::from(u32::MAX))? as u32;
    let mut all = held();
    if !chosen(&file) {
        return None;
    }
    // The same process asked again (its answer was lost): a new epoch, the same lock.
    let kept = all.remove(&file).map(|h| h.lock).filter(GroupLock::held);
    let lock = match kept {
        Some(lock) => lock,
        None => match GroupLock::claim(&file, Owner::Kesherd) {
            Ok(lock) => lock,
            Err(Refused::Held(_)) => return Some(Response::error(409, "another owner has the settings file")),
            Err(Refused::Failed(why)) => return Some(Response::error(500, &why)),
        },
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let epoch = format!("{}-{now}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
    all.insert(file, Held { lock, epoch: epoch.clone(), app_pid: pid });
    drop(all);
    watch();
    Some(Response::ok(&Json::Obj(vec![("epoch".into(), Json::Str(epoch))])))
}

fn write(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let file = settings_file(host)?;
    let body = body_of(req)?;
    let epoch = body.get("epoch")?.as_str()?;
    let text = body.get("text")?.as_str()?;
    // Only a whole settings file: an object, as the app writes it.
    if !matches!(parse_as_javascript(text), Some(Value::Obj(_))) {
        return Some(Response::error(400, "not a settings file"));
    }
    let mut all = held();
    let Some(mine) = all.get_mut(&file).filter(|h| h.epoch == epoch) else { return Some(Response::error(409, "the claim has ended")) };
    if !mine.lock.beat() {
        all.remove(&file);
        return Some(Response::error(409, "the claim has ended"));
    }
    if let Err(e) = write_safe(&file, text.as_bytes()) {
        return Some(Response::error(500, &format!("the settings file: {}", e.kind())));
    }
    // Saved; a copy that cannot be written (full drive) leaves the older one, as in the app.
    let _ = SettingsStore::new(file.parent()?, None).keep_good(text);
    Some(Response::ok(&Json::Obj(vec![("written".into(), Json::Bool(true))])))
}

fn release(host: &dyn Host) -> Option<Response> {
    let file = settings_file(host)?;
    let released = held().remove(&file).is_some();
    Some(Response::ok(&Json::Obj(vec![("released".into(), Json::Bool(released))])))
}
