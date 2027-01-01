//! `/api/plugins/store…` (routes/plugins.ts): the store's list, an install at this computer, and the phone's install
//! requests with their approval at this computer. Library only: nothing mounts it. The network, the disk, the installed
//! plugins and the notification are the caller's.
//!
//! What is kept from the TypeScript, and must stay: installing and approving are for this computer only; both need the
//! entry's permissions accepted; a new install starts off; an update keeps the on/off choice and replaces only a copy in
//! the user's plugin folder.

use std::path::{Component, Path, PathBuf};

use crate::json::Value;
use crate::mcp::Caller;
use crate::plugin_store::{accepted_all, compare_versions, download_release, load_store_index, unpack_verified, Disk, Fetch, InstallRequest, InstallRequests, Remote};
use crate::providers::local::percent_decode;

/// A plugin that is installed here.
#[derive(Debug, Clone)]
pub struct Installed {
    pub id: String,
    pub version: String,
    /// Its folder, absolute.
    pub dir: PathBuf,
}

/// The plugins of this computer and their on/off choices.
pub trait Shelf {
    fn installed(&self) -> Vec<Installed>;
    /// The saved on/off choice, `None` when there is none.
    fn saved_enabled(&self, id: &str) -> Option<bool>;
    /// Saves the on/off choice; the plugin's settings stay.
    ///
    /// # Errors
    /// When it cannot be saved.
    fn save_enabled(&self, id: &str, enabled: bool) -> Result<(), String>;
    /// Whether something is at this path.
    fn exists(&self, path: &Path) -> bool;
    /// With no plugin loaded: removes `to`, renames `from` to it, then loads them again.
    ///
    /// # Errors
    /// When the folder cannot be replaced.
    fn swap_in(&self, from: &Path, to: &Path) -> Result<(), String>;
}

/// What the routes work with.
pub struct Store<'a> {
    /// The user's plugin folder, absolute.
    pub plugins: PathBuf,
    /// The roots that hold a shipped `index.json`.
    pub roots: &'a [PathBuf],
    /// A newer index from the network; `None` keeps the shipped copy.
    pub remote: Option<Remote<'a>>,
    pub disk: &'a dyn Disk,
    pub net: &'a dyn Fetch,
    pub shelf: &'a dyn Shelf,
    /// A fresh random id for the folder an install is unpacked into.
    pub new_id: &'a dyn Fn() -> String,
    /// Whether the app's language is Hebrew.
    pub hebrew: bool,
    /// Tells the computer and the phone that a request waits (title, body; page `#/plugins`). A failure is ignored.
    pub notify: &'a dyn Fn(&str, &str),
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn error(status: u16, text: impl Into<String>) -> (u16, Value) {
    (status, object(vec![("error", Value::Str(text.into()))]))
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

impl Store<'_> {
    /// The index's entries and where the index came from.
    fn index(&self) -> (Vec<Value>, &'static str) {
        let (index, source) = load_store_index(self.roots, self.remote, self.disk);
        let entries = match index.get("plugins") {
            Some(Value::Arr(entries)) => entries.clone(),
            _ => Vec::new(),
        };
        (entries, source)
    }

    fn entry(&self, id: Option<&str>) -> Option<Value> {
        let id = id?;
        self.index().0.into_iter().find(|p| text(p, "id") == id)
    }

    fn list(&self, requests: &mut InstallRequests) -> Value {
        let (entries, source) = self.index();
        let have = self.shelf.installed();
        let plugins = entries.into_iter().map(|mut entry| {
            let version = have.iter().find(|p| p.id == text(&entry, "id")).map(|p| p.version.as_str());
            let newer = version.is_some_and(|v| !v.is_empty() && compare_versions(text(&entry, "version"), v) > 0.0);
            let version = version.map_or(Value::Null, Value::text);
            if let Value::Obj(members) = &mut entry {
                members.push(("installedVersion".to_string(), version));
                members.push(("updateAvailable".to_string(), Value::Bool(newer)));
            }
            entry
        });
        let waiting = requests.list().iter().map(InstallRequest::to_value).collect();
        object(vec![("source", Value::text(source)), ("plugins", Value::Arr(plugins.collect())), ("requests", Value::Arr(waiting))])
    }

    /// `installStaged`: an installed copy is replaced only by an update, and only inside the user's plugin folder.
    fn place(&self, staged: &Path, id: &str, have: Option<&Installed>) -> Result<(), String> {
        let to = self.plugins.join(id);
        if let Some(have) = have {
            let inside = have.dir != self.plugins && have.dir.starts_with(&self.plugins) && !have.dir.components().any(|c| c == Component::ParentDir);
            if !inside {
                return Err("This plugin ships with KesherAI and is updated with the app.".into());
            }
        } else if self.shelf.exists(&to) {
            return Err(format!("A plugin with the id \"{id}\" is already installed."));
        }
        // Marked off (or with the old choice) before it can load.
        let enabled = have.is_some() && self.shelf.saved_enabled(id).unwrap_or(false);
        self.shelf.save_enabled(id, enabled)?;
        self.shelf.swap_in(staged, &to)
    }

    /// `installEntry`: downloads, checks and installs an entry.
    fn install(&self, entry: &Value) -> Result<Value, String> {
        let (id, version) = (text(entry, "id"), text(entry, "version"));
        let have = self.shelf.installed().into_iter().find(|p| p.id == id);
        if have.as_ref().is_some_and(|h| compare_versions(version, &h.version) <= 0.0) {
            return Err("This version is already installed.".into());
        }
        self.disk.create_dir_all(&self.plugins)?;
        let zip = download_release(entry, self.net)?;
        let (dir, _) = unpack_verified(entry, &zip, &self.plugins, &(self.new_id)(), self.disk)?;
        if let Err(why) = self.place(&dir, id, have.as_ref()) {
            self.disk.remove_dir_all(&dir)?;
            return Err(why);
        }
        Ok(object(vec![("id", Value::text(id)), ("version", Value::text(version)), ("updated", Value::Bool(have.is_some()))]))
    }

    /// The refusal when the request does not accept what the entry asks for.
    fn not_accepted(entry: &Value, body: &Value) -> Option<(u16, Value)> {
        if accepted_all(entry, body.get("accept")) {
            return None;
        }
        let permissions = entry.get("permissions").cloned().unwrap_or(Value::Arr(Vec::new()));
        Some((400, object(vec![("error", Value::text("Accept the permissions the plugin asks for first.")), ("permissions", permissions)])))
    }

    fn install_here(&self, body: &Value) -> (u16, Value) {
        let Some(entry) = self.entry(body.get("id").and_then(Value::as_str)) else { return error(404, "That plugin is not in the store.") };
        if let Some(refused) = Self::not_accepted(&entry, body) {
            return refused;
        }
        self.install(&entry).map_or_else(|e| error(400, e), |done| (200, done))
    }

    fn ask(&self, requests: &mut InstallRequests, body: &Value) -> (u16, Value) {
        let Some(entry) = self.entry(body.get("id").and_then(Value::as_str)) else { return error(404, "That plugin is not in the store.") };
        let request = match requests.create(text(&entry, "id")) {
            Ok(request) => request,
            Err(e) => return error(429, e),
        };
        let name = entry.get("name").cloned().unwrap_or(Value::Null);
        if self.hebrew {
            (self.notify)("בקשה להתקנת פלאגין", &format!("{}: אשרו במחשב", text(&name, "he")));
        } else {
            (self.notify)("Plugin install request", &format!("{}: approve at the computer", text(&name, "en")));
        }
        (200, object(vec![("request", request.to_value()), ("waiting", Value::Bool(true))]))
    }

    fn approve(&self, requests: &mut InstallRequests, rid: &str, body: &Value) -> (u16, Value) {
        let waiting = requests.list().into_iter().find(|r| r.id == rid);
        let found = waiting.and_then(|w| Some((self.entry(Some(&w.plugin_id))?, w)));
        let Some((entry, waiting)) = found else { return error(404, "That request is gone.") };
        if let Some(refused) = Self::not_accepted(&entry, body) {
            return refused;
        }
        // Gone before the install starts: one approval, one install.
        requests.take(&waiting.id);
        self.install(&entry).map_or_else(|e| error(400, e), |done| (200, done))
    }
}

/// Answers a route of this module, or `None` for one it does not serve. `target` is the path with its query; `requests`
/// are the phone's waiting requests, kept by the caller for as long as it runs.
pub fn handle(store: &Store<'_>, requests: &mut InstallRequests, caller: Caller, method: &str, target: &str, body: &Value) -> Option<(u16, Value)> {
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    let parts: Vec<&str> = path.strip_prefix("/api/")?.split('/').collect();
    Some(match (method, parts.as_slice()) {
        ("GET", ["plugins", "store"]) => (200, store.list(requests)),
        ("POST", ["plugins", "store", "install"]) if !caller.local => (
            403,
            object(vec![("error", Value::text("Plugins are installed at the computer that runs KesherAI. Send a request instead.")), ("request", Value::Bool(true))]),
        ),
        ("POST", ["plugins", "store", "install"]) => store.install_here(body),
        ("POST", ["plugins", "store", "requests"]) => store.ask(requests, body),
        ("POST", ["plugins", "store", "requests", _, "approve"]) if !caller.local => error(403, "Only the computer that runs KesherAI can approve an install."),
        ("POST", ["plugins", "store", "requests", rid, "approve"]) => store.approve(requests, &percent_decode(rid), body),
        // From anywhere: it only removes the request.
        ("DELETE", ["plugins", "store", "requests", rid]) => (200, object(vec![("ok", Value::Bool(requests.take(&percent_decode(rid)).is_some()))])),
        _ => return None,
    })
}
