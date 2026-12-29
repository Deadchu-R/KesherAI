//! The one writer of the app's `config.json`, as packages/core/src/config.ts saves it (and config-recovery.ts reads
//! it back): secrets sealed with the system's box, two-space JSON and a newline, a safe save with owner-only
//! permissions, and a last-good copy that replaces a damaged file. Change both sides together.
//!
//! Nothing calls it yet (KS1.3): the app writes the file. The schema and the one-time changes of a load are
//! `settings_load`'s; members the schema does not know are kept.

use std::collections::BTreeMap;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::config_keep::parse_as_javascript;
use crate::json::Value;
use crate::owned::patiently;
use crate::personas::indented;
use crate::settings_load::{load_settings, Loaded};

const SEALED: &str = "enc:v1:";
const LAST_GOOD_DIR: &str = "last-good";
const NOTE_FILE: &str = "config-recovery.json";

/// The system's protection for secrets (Electron's `safeStorage`). Both can fail.
pub trait SecretBox: Send + Sync {
    fn seal(&self, text: &str) -> Option<String>;
    fn unseal(&self, sealed: &str) -> Option<String>;
}

/// The settings file of one data folder. Every write takes turns, so make one per folder.
pub struct SettingsStore {
    file: PathBuf,
    secrets: Option<Box<dyn SecretBox>>,
    /// Sealed secrets this run could not read, by slot, so a save does not lose them.
    unreadable: Mutex<BTreeMap<String, String>>,
}

type Members = Vec<(String, Value)>;

fn member<'a>(members: &'a mut Members, key: &str) -> Option<&'a mut Value> {
    members.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn group<'a>(members: &'a mut Members, key: &str) -> Option<&'a mut Members> {
    match member(members, key) {
        Some(Value::Obj(group)) => Some(group),
        _ => None,
    }
}

/// Every place a secret is kept (`secretSlots`): the group, the key in it and the slot's name.
fn secret_slots(config: &mut Value, visit: &mut dyn FnMut(&mut Members, &str, &str)) {
    let Value::Obj(c) = config else { return };
    if let Some(Value::Arr(providers)) = member(c, "providers") {
        for provider in providers {
            let Value::Obj(p) = provider else { continue };
            let id = match member(p, "id") {
                Some(Value::Str(id)) => id.clone(),
                Some(other) => other.write(),
                None => "undefined".into(),
            };
            visit(p, "apiKey", &format!("provider:{id}"));
        }
    }
    visit(c, "huggingFaceToken", "huggingFaceToken");
    if let Some(keys) = group(c, "webKeys") {
        for k in ["tavily", "brave"] {
            visit(keys, k, &format!("webKeys:{k}"));
        }
    }
    for k in ["telegram", "figma", "github", "civitai", "hub"] {
        if let Some(of) = group(c, k) {
            visit(of, "token", k);
        }
    }
    if let Some(hub) = group(c, "hub") {
        visit(hub, "key", "hub:key");
        if let Some(relays) = group(hub, "relays") {
            for k in ["ablyKey", "supabaseKey"] {
                visit(relays, k, &format!("hub:relays:{k}"));
            }
        }
    }
    if let Some(google) = group(c, "google") {
        for k in ["refreshToken", "clientSecret"] {
            visit(google, k, &format!("google:{k}"));
        }
    }
    if let Some(remote) = group(c, "remote") {
        visit(remote, "token", "remote:token");
        if let Some(guest) = group(remote, "guestGoogle") {
            visit(guest, "clientSecret", "remote:guestGoogle:clientSecret");
        }
    }
    if let Some(travel) = group(c, "travel") {
        for k in ["amadeusKey", "amadeusSecret", "duffelToken", "travelpayoutsToken"] {
            visit(travel, k, &format!("travel:{k}"));
        }
    }
    visit(c, "browserKey", "browserKey");
}

fn set(members: &mut Members, key: &str, value: Value) {
    match member(members, key) {
        Some(held) => *held = value,
        None => members.push((key.to_string(), value)),
    }
}

/// `writeFileSafe` with mode 0600: a new file beside, flushed, renamed over the old one; the old content or the new
/// one is there after a crash, never half a file. The folder must exist.
pub(crate) fn write_safe(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let mut name = file.as_os_str().to_owned();
    name.push(format!(".{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let tmp = PathBuf::from(name);
    // A run with the same process id may have left this name behind.
    let _ = fs::remove_file(&tmp);
    let mut open = fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    let written = open.open(&tmp).and_then(|mut f| f.write_all(bytes).and_then(|()| f.sync_all())).and_then(|()| patiently(|| fs::rename(&tmp, file)));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    } else if cfg!(unix) {
        // The folder's own list of names (the rename).
        if let Some(folder) = file.parent() {
            let _ = fs::File::open(folder).and_then(|f| f.sync_all());
        }
    }
    written
}

fn owner_only(path: &Path) {
    #[cfg(unix)]
    let _ = fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o600));
    #[cfg(not(unix))]
    let _ = path;
}

/// A settings file as found on disk.
enum Found {
    Good(String, Value),
    Bad(&'static str),
}

fn look(file: &Path) -> Result<Found, String> {
    let mut tries = 0;
    let bytes = loop {
        match fs::read(file) {
            Ok(bytes) => break bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Found::Bad("missing")),
            // Held by a scanner, or not ours to read: the file may be fine, so it is never replaced.
            Err(e) if matches!(e.kind(), ErrorKind::PermissionDenied | ErrorKind::ResourceBusy) => {
                if tries >= 10 {
                    return Err(format!("the settings file: {e}"));
                }
                tries += 1;
                thread::sleep(Duration::from_millis(50 * tries));
            }
            Err(_) => return Ok(Found::Bad("damaged")),
        }
    };
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if text.replace('\0', "").trim().is_empty() {
        return Ok(Found::Bad("empty"));
    }
    Ok(match parse_as_javascript(text.strip_prefix('\u{feff}').unwrap_or(&text)) {
        Some(value @ Value::Obj(_)) => Found::Good(text, value),
        _ => Found::Bad("damaged"),
    })
}

fn move_aside(file: &Path, folder: &Path) -> std::io::Result<()> {
    fs::create_dir_all(folder)?;
    let to = folder.join(file.file_name().unwrap_or_default());
    fs::rename(file, &to)?;
    owner_only(&to);
    Ok(())
}

impl SettingsStore {
    /// `secrets`: none in a run without the desktop app; secrets then stay as they are.
    pub fn new(data: &Path, secrets: Option<Box<dyn SecretBox>>) -> Self {
        SettingsStore { file: data.join("config.json"), secrets, unreadable: Mutex::default() }
    }

    fn turn(&self) -> MutexGuard<'_, BTreeMap<String, String>> {
        self.unreadable.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn copy(&self) -> PathBuf {
        let data = self.file.parent().unwrap_or(Path::new("."));
        data.join(LAST_GOOD_DIR).join("config.json")
    }

    /// The stored settings with their secrets readable; `None` on a first run or when nothing good is left. A damaged
    /// file is moved to `damaged/<time>/` and the last-good copy put back (a missing one is put back too), with a note
    /// for the owner in `config-recovery.json`.
    ///
    /// # Errors
    /// The file cannot be read for a reason that says nothing about its content, or cannot be moved or written.
    pub fn load(&self) -> Result<Option<Value>, String> {
        let mut unreadable = self.turn();
        Ok(self.stored()?.map(|value| self.unsealed(value, &mut unreadable)))
    }

    fn stored(&self) -> Result<Option<Value>, String> {
        let why = match look(&self.file)? {
            Found::Good(_, value) => return Ok(Some(value)),
            Found::Bad(why) => why,
        };
        let copy = look(&self.copy())?;
        if why == "missing" && matches!(copy, Found::Bad("missing")) {
            return Ok(None);
        }
        let failed = |e: std::io::Error| format!("the settings file: {e}");
        let data = self.file.parent().unwrap_or(Path::new("."));
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64);
        let at = crate::local_time::iso(now);
        let aside = data.join("damaged").join(at.replace([':', '.'], "-"));
        let outcome = if matches!(copy, Found::Good(..)) { "restored" } else { "defaults" };
        let mut note = vec![("at".to_string(), Value::Str(at)), ("outcome".into(), Value::text(outcome)), ("why".into(), Value::text(why))];
        if why != "missing" {
            note.push(("kept".into(), Value::Str(aside.join("config.json").to_string_lossy().into_owned())));
        }
        // Noted before anything moves, so a second power cut in the middle still tells the owner.
        write_safe(&data.join(NOTE_FILE), Value::Obj(note).write().as_bytes()).map_err(failed)?;
        if why != "missing" {
            move_aside(&self.file, &aside).map_err(failed)?;
        }
        match copy {
            Found::Good(text, value) => {
                write_safe(&self.file, text.as_bytes()).map_err(failed)?;
                Ok(Some(value))
            }
            Found::Bad(state) => {
                if state != "missing" {
                    move_aside(&self.copy(), &aside.join(LAST_GOOD_DIR)).map_err(failed)?;
                }
                Ok(None)
            }
        }
    }

    fn unsealed(&self, mut config: Value, unreadable: &mut BTreeMap<String, String>) -> Value {
        secret_slots(&mut config, &mut |of, key, slot| {
            let Some(sealed) = member(of, key).and_then(|v| v.as_str()).filter(|v| v.starts_with(SEALED)).map(str::to_string) else { return };
            match self.secrets.as_ref().and_then(|b| b.unseal(&sealed[SEALED.len()..])) {
                Some(open) => set(of, key, Value::Str(open)),
                None => {
                    of.retain(|(k, _)| k != key);
                    unreadable.insert(slot.to_string(), sealed);
                }
            }
        });
        config
    }

    fn sealed(&self, config: &Value, unreadable: &mut BTreeMap<String, String>) -> Value {
        let mut copy = config.clone();
        secret_slots(&mut copy, &mut |of, key, slot| {
            let value = member(of, key).and_then(|v| v.as_str()).filter(|v| !v.is_empty()).map(str::to_string);
            let Some(value) = value else {
                // A secret this run could not read: written back unchanged.
                if let Some(held) = unreadable.get(slot) {
                    set(of, key, Value::Str(held.clone()));
                }
                return;
            };
            unreadable.remove(slot);
            if value.starts_with(SEALED) {
                return;
            }
            // The system cannot encrypt right now: kept as it is rather than lost.
            if let Some(sealed) = self.secrets.as_ref().and_then(|b| b.seal(&value)) {
                set(of, key, Value::Str(format!("{SEALED}{sealed}")));
            }
        });
        copy
    }

    /// `saveConfig`: the whole settings.
    ///
    /// # Errors
    /// The file cannot be written; the old one is then as it was.
    pub fn save(&self, config: &Value) -> Result<(), String> {
        let mut unreadable = self.turn();
        self.write(config, &mut unreadable)
    }

    /// Reads, changes and saves in one turn, so two changes at once both stay. Members `change` does not touch are kept,
    /// known or not.
    ///
    /// # Errors
    /// As [`SettingsStore::load`] and [`SettingsStore::save`].
    pub fn update(&self, change: impl FnOnce(&mut Value)) -> Result<(), String> {
        let mut unreadable = self.turn();
        let stored = self.stored()?.unwrap_or_else(|| Value::Obj(Vec::new()));
        let mut config = self.unsealed(stored, &mut unreadable);
        change(&mut config);
        self.write(&config, &mut unreadable)
    }

    /// `loadConfig`: the stored settings with every default, after the one-time changes, written back when one was made.
    /// `token` makes the two tokens ([`crate::settings_load::random_token`]).
    ///
    /// # Errors
    /// As [`SettingsStore::load`] and [`SettingsStore::save`], or a setting does not fit: the file then stays as it is.
    pub fn load_settings(&self, token: &mut dyn FnMut(usize) -> String) -> Result<Loaded, String> {
        let mut unreadable = self.turn();
        let loaded = self.loaded(token, &mut unreadable)?;
        if loaded.save {
            self.write(&loaded.config, &mut unreadable)?;
        }
        Ok(loaded)
    }

    /// Loads, changes and saves in one turn (`saveConfig` after a change in memory). Returns the settings as saved.
    ///
    /// # Errors
    /// As [`SettingsStore::load_settings`], or `change` refuses: its change is then not written.
    pub fn change_settings(&self, token: &mut dyn FnMut(usize) -> String, change: impl FnOnce(&mut Value) -> Result<(), String>) -> Result<Value, String> {
        let mut unreadable = self.turn();
        let mut loaded = self.loaded(token, &mut unreadable)?;
        let before = loaded.config.clone();
        if let Err(refused) = change(&mut loaded.config) {
            if loaded.save {
                self.write(&before, &mut unreadable)?;
            }
            return Err(refused);
        }
        self.write(&loaded.config, &mut unreadable)?;
        Ok(loaded.config)
    }

    fn loaded(&self, token: &mut dyn FnMut(usize) -> String, unreadable: &mut BTreeMap<String, String>) -> Result<Loaded, String> {
        let stored = self.stored()?.map(|value| self.unsealed(value, unreadable));
        let found = stored.is_some();
        let sealed: Vec<&str> = unreadable.keys().map(String::as_str).collect();
        let loaded = load_settings(stored, &sealed, token)?;
        if found {
            // Accepted by the schema, so this is a copy worth going back to (also for a file no save has rewritten).
            if let Ok(text) = fs::read_to_string(&self.file) {
                let _ = self.keep_good(&text);
            }
        } else if let Some(folder) = self.file.parent() {
            fs::create_dir_all(folder).map_err(|e| format!("the settings file: {e}"))?;
        }
        Ok(loaded)
    }

    fn write(&self, config: &Value, unreadable: &mut BTreeMap<String, String>) -> Result<(), String> {
        let mut text = String::new();
        indented(&self.sealed(config, unreadable), 0, &mut text);
        text.push('\n');
        write_safe(&self.file, text.as_bytes()).map_err(|e| format!("the settings file: {e}"))?;
        owner_only(&self.file);
        // The settings are saved; a copy that cannot be written (full drive) leaves the older one.
        let _ = self.keep_good(&text);
        Ok(())
    }

    /// Saves the last-good copy. Only with a text that is a whole, accepted settings file.
    ///
    /// # Errors
    /// The copy cannot be written.
    pub fn keep_good(&self, text: &str) -> std::io::Result<()> {
        let copy = self.copy();
        if fs::read(&copy).is_ok_and(|held| held == text.as_bytes()) {
            return Ok(());
        }
        if let Some(folder) = copy.parent() {
            let mut make = fs::DirBuilder::new();
            make.recursive(true);
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut make, 0o700);
            make.create(folder)?;
        }
        write_safe(&copy, text.as_bytes())
    }
}
