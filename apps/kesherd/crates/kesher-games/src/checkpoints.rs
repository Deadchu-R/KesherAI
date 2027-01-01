//! Checkpoints around engine writes (K146), as game-checkpoints.ts keeps them: `index.json` and `blobs/ab/<sha256>`
//! in the same layout, so both servers read one store. Capture, list, restore, compare, usage and prune. The caller
//! gives ids and the time, and runs one change at a time. Library only, no endpoint.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_core::hash::sha256;
use kesher_core::engines::js::head;
use kesher_core::json::Value;
use kesher_core::sessions_usage::iso_ms;

/// A single file bigger than this is listed but not copied.
pub const MAX_FILE: u64 = 2 * 1024 * 1024 * 1024;
const MAX_DIFF: u64 = 1024 * 1024;
const MAX_CHECKPOINTS: usize = 2000;

/// How long and how much the store keeps.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Checkpoints older than this many days are removed.
    pub days: f64,
    /// The store's size limit.
    pub max_mb: f64,
}

/// What is kept when nothing was chosen.
pub const DEFAULT_LIMITS: Limits = Limits { days: 30.0, max_mb: 4096.0 };

/// What capture needs to know about the write.
pub struct Meta<'a> {
    /// `unity`, `unreal` or `godot`.
    pub engine: &'a str,
    /// The project folder.
    pub project: &'a str,
    /// Its name.
    pub name: &'a str,
    /// What is writing.
    pub source: &'a str,
    /// What it is before.
    pub label: &'a str,
    /// Groups the writes of one turn or batch.
    pub group: &'a str,
    /// The chat.
    pub chat_id: Option<&'a str>,
}

/// The store.
pub struct Checkpoints<'a> {
    /// Its folder.
    pub dir: PathBuf,
    /// The limits.
    pub limits: Limits,
    /// A new unique id.
    pub id: &'a dyn Fn() -> String,
    /// The time now: ISO 8601 and milliseconds since 1970.
    pub now: &'a dyn Fn() -> (String, f64),
}

/// `path.resolve`.
fn resolve(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf()).components() {
        match part {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            part => out.push(part),
        }
    }
    out
}

/// A file's place in its project: the full path and the relative one with `/`.
pub fn inside_project(project: &str, file: &str) -> Result<(PathBuf, String), String> {
    let root = resolve(Path::new(project));
    let abs = resolve(&root.join(file));
    let rel = abs.strip_prefix(&root).ok().map(|r| r.to_string_lossy().replace('\\', "/")).filter(|r| !r.is_empty() && !r.starts_with(".."));
    rel.map(|rel| (abs, rel)).ok_or_else(|| "The file is not inside the project.".to_string())
}

/// The file is not a link and its nearest folder that exists is really inside the project.
pub fn real_inside(project: &str, abs: &Path) -> Result<(), String> {
    let link = fs::symlink_metadata(abs);
    if link.as_ref().is_ok_and(|m| m.is_symlink()) {
        return Err("The file is a link: not used here.".to_string());
    }
    let mut probe = if link.is_ok() { abs.parent().unwrap_or(abs) } else { abs };
    // A dangling link counts as there: it leads nowhere that could be checked, so it is refused.
    while probe.symlink_metadata().is_err() {
        let Some(up) = probe.parent() else { break };
        probe = up;
    }
    let real = |p: &Path| fs::canonicalize(p).map_err(|e| e.to_string());
    if real(probe)?.starts_with(real(Path::new(project))?) {
        Ok(())
    } else {
        Err("The file leads outside the project.".to_string())
    }
}

/// A restore writes into and deletes from a whole project folder: never a drive's root or a path relative to wherever
/// kesherd happens to run, whatever the index says.
fn restorable(project: &str) -> Result<(), String> {
    let path = Path::new(project);
    if path.is_absolute() && resolve(path).parent().is_some() {
        Ok(())
    } else {
        Err("This checkpoint's project folder is not one to restore into.".to_string())
    }
}

/// Puts `blob` at `abs` as a new file moved into place: a link or a second name (hard link) that is there is replaced,
/// never written through.
fn replace_with(blob: &Path, abs: &Path) -> std::io::Result<()> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let tmp = abs.with_file_name(format!(".kesher-restore-{}-{}.tmp", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    // `create_new`: a link already under the temporary name is not followed (`fs::copy` would write through it).
    let mut to = fs::File::options().write(true).create_new(true).open(&tmp)?;
    let done = fs::File::open(blob).and_then(|mut from| {
        std::io::copy(&mut from, &mut to)?;
        to.set_permissions(from.metadata()?.permissions())
    });
    drop(to);
    let done = done.and_then(|()| fs::rename(&tmp, abs));
    if done.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    done
}

/// Whether bytes look like text (no NUL in the first 8 KB).
pub fn looks_text(data: &[u8]) -> bool {
    !data[..data.len().min(8192)].contains(&0)
}

fn blob_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(v)) => v,
        _ => &[],
    }
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn size_of(file: &Value) -> f64 {
    file.get("size").and_then(Value::as_f64).unwrap_or(0.0)
}

fn blob_of(file: &Value) -> Option<&str> {
    Some(word(file, "blob")).filter(|b| !b.is_empty())
}

/// Each content's size, once per content.
fn sizes_of(list: &[Value]) -> HashMap<&str, f64> {
    list.iter().flat_map(|c| items(c.get("files"))).filter_map(|f| Some((blob_of(f)?, size_of(f)))).collect()
}

/// The size of the contents a list keeps.
pub fn blob_bytes(list: &[Value]) -> f64 {
    sizes_of(list).values().sum()
}

/// How many of the oldest checkpoints go, and which stay: by age, then until the size fits.
pub fn prune_list(list: &[Value], limits: Limits, now: f64) -> Vec<Value> {
    let days = limits.days.max(1.0);
    let mut keep: Vec<Value> = list.iter().filter(|c| iso_ms(word(c, "at").as_bytes()).is_some_and(|at| now - at <= days * 86_400_000.0)).cloned().collect();
    let max = limits.max_mb.max(1.0) * 1024.0 * 1024.0;
    let mut uses: HashMap<&str, usize> = HashMap::new();
    for blob in keep.iter().flat_map(|c| items(c.get("files"))).filter_map(blob_of) {
        *uses.entry(blob).or_default() += 1;
    }
    let sizes = sizes_of(&keep);
    let mut bytes: f64 = sizes.values().sum();
    let mut drop = 0;
    // The newest one always stays.
    while keep.len() - drop > 1 && bytes > max {
        for blob in items(keep[drop].get("files")).iter().filter_map(blob_of) {
            if let Some(n) = uses.get_mut(blob) {
                *n -= 1;
                if *n == 0 {
                    bytes -= sizes.get(blob).copied().unwrap_or(0.0);
                }
            }
        }
        drop += 1;
    }
    keep.split_off(drop)
}

impl Checkpoints<'_> {
    fn read(&self) -> Vec<Value> {
        let text = fs::read(self.dir.join("index.json")).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        match Value::parse(&text) {
            Some(Value::Arr(list)) => list,
            _ => Vec::new(),
        }
    }

    fn write(&self, list: &[Value]) -> Result<(), String> {
        let run = || -> std::io::Result<()> {
            fs::create_dir_all(&self.dir)?;
            let tmp = self.dir.join(format!("index.json.{}.{}.tmp", std::process::id(), (self.id)()));
            fs::write(&tmp, Value::Arr(list[list.len().saturating_sub(MAX_CHECKPOINTS)..].to_vec()).write())?;
            fs::rename(&tmp, self.dir.join("index.json"))
        };
        run().map_err(|e| e.to_string())
    }

    fn blob_path(&self, hash: &str) -> PathBuf {
        self.dir.join("blobs").join(hash.get(..2).unwrap_or(hash)).join(hash)
    }

    /// Copies a file into the blobs, once per content.
    fn keep(&self, abs: &Path) -> Result<String, String> {
        let data = fs::read(abs).map_err(|e| e.to_string())?;
        let id = sha256(&data);
        let dest = self.blob_path(&id);
        if !dest.exists() {
            let tmp = self.dir.join("blobs/tmp").join((self.id)());
            let run = || -> std::io::Result<()> {
                fs::create_dir_all(self.dir.join("blobs/tmp"))?;
                fs::write(&tmp, &data)?;
                if let Some(parent) = dest.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::rename(&tmp, &dest)
            };
            run().map_err(|e| e.to_string())?;
        }
        Ok(id)
    }

    /// Keeps the files as they are now in the group's checkpoint: the checkpoint and whether it was made now.
    pub fn capture(&self, meta: &Meta<'_>, files: &[String]) -> Result<Option<(Value, bool)>, String> {
        let mut wanted: Vec<(PathBuf, String)> = Vec::new();
        for file in files {
            if let Ok(p) = inside_project(meta.project, file) {
                if !wanted.iter().any(|w| w.1 == p.1) {
                    wanted.push(p);
                }
            }
        }
        if wanted.is_empty() {
            return Ok(None);
        }
        let mut list = self.read();
        let project = resolve(Path::new(meta.project));
        let at = list.iter().position(|c| word(c, "group") == meta.group && resolve(Path::new(word(c, "project"))) == project);
        let created = at.is_none();
        let mut cp = match at {
            Some(i) => list[i].clone(),
            None => {
                let mut fields = vec![
                    ("id", (self.id)()),
                    ("engine", meta.engine.to_string()),
                    ("project", project.to_string_lossy().into_owned()),
                    ("name", meta.name.to_string()),
                    ("source", meta.source.to_string()),
                    ("label", head(meta.label, 200).to_string()),
                    ("group", meta.group.to_string()),
                ];
                if let Some(chat) = meta.chat_id.filter(|c| !c.is_empty()) {
                    fields.push(("chatId", chat.to_string()));
                }
                fields.push(("at", (self.now)().0));
                let mut all: Vec<(String, Value)> = fields.into_iter().map(|(k, v)| (k.to_string(), Value::Str(v))).collect();
                all.push(("files".to_string(), Value::Arr(Vec::new())));
                Value::Obj(all)
            }
        };
        let mut kept = items(cp.get("files")).to_vec();
        let mut added = false;
        for (abs, rel) in wanted {
            if kept.iter().any(|f| word(f, "rel") == rel) || real_inside(meta.project, &abs).is_err() {
                continue;
            }
            let meta = fs::metadata(&abs).ok().filter(fs::Metadata::is_file);
            let size = meta.as_ref().map_or(0, fs::Metadata::len);
            let mut file = vec![("rel".to_string(), Value::Str(rel)), ("size".to_string(), Value::number(size as f64))];
            if size > MAX_FILE {
                file.push(("skipped".to_string(), Value::Bool(true)));
            } else if meta.is_some() {
                file.push(("blob".to_string(), Value::Str(self.keep(&abs)?)));
            }
            kept.push(Value::Obj(file));
            added = true;
        }
        if let Value::Obj(fields) = &mut cp {
            if let Some(f) = fields.iter_mut().find(|f| f.0 == "files") {
                f.1 = Value::Arr(kept);
            }
        }
        match at {
            Some(i) => list[i] = cp.clone(),
            None => list.push(cp.clone()),
        }
        if added || created {
            self.write(&list)?;
        }
        let _ = self.prune_read(&list);
        Ok(Some((cp, created)))
    }

    /// The checkpoints, newest first, of one project or of all.
    pub fn list(&self, project: Option<&str>) -> Vec<Value> {
        let want = project.map(|p| resolve(Path::new(p)).to_string_lossy().to_lowercase());
        let mut all = self.read();
        all.retain(|c| want.as_ref().is_none_or(|w| word(c, "project").to_lowercase() == *w));
        all.reverse();
        all
    }

    /// One checkpoint.
    pub fn get(&self, id: &str) -> Option<Value> {
        self.read().into_iter().find(|c| word(c, "id") == id)
    }

    /// Puts a checkpoint's files back: how many, how many skipped, and the checkpoint taken just before.
    pub fn restore(&self, id: &str) -> Result<(usize, usize, Option<Value>), String> {
        let cp = self.get(id).ok_or("No such checkpoint.")?;
        let files = items(cp.get("files"));
        let project = word(&cp, "project");
        restorable(project)?;
        // Every path is checked before anything is written: one bad path in the index must not leave a half restore.
        for file in files {
            inside_project(project, word(file, "rel"))?;
        }
        let label = format!("Before restoring: {}", word(&cp, "label"));
        let group = format!("restore:{}", (self.id)());
        let meta = Meta { engine: word(&cp, "engine"), project, name: word(&cp, "name"), source: "restore", label: &label, group: &group, chat_id: None };
        let names: Vec<String> = files.iter().map(|f| word(f, "rel").to_string()).collect();
        let before = self.capture(&meta, &names)?.map(|c| c.0);
        let (mut restored, mut skipped) = (0, 0);
        for file in files {
            let (abs, _) = inside_project(project, word(file, "rel"))?;
            let blob = blob_of(file);
            // A folder where the file was is left as it is: nothing is deleted with its content.
            if abs.is_dir() || file.get("skipped") == Some(&Value::Bool(true)) || blob.is_some_and(|b| !blob_id(b)) || real_inside(project, &abs).is_err() {
                skipped += 1;
                continue;
            }
            let Some(blob) = blob else {
                match fs::remove_file(&abs) {
                    Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
                    _ => restored += 1,
                }
                continue;
            };
            let blob = self.blob_path(blob);
            if !blob.exists() {
                skipped += 1;
                continue;
            }
            if let Some(parent) = abs.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            replace_with(&blob, &abs).map_err(|e| e.to_string())?;
            restored += 1;
        }
        Ok((restored, skipped, before))
    }

    /// One file of a checkpoint against the file now.
    pub fn compare(&self, id: &str, rel: &str) -> Result<Value, String> {
        let cp = self.get(id);
        let found = cp.as_ref().and_then(|c| Some((c, items(c.get("files")).iter().find(|f| word(f, "rel") == rel)?)));
        let (cp, file) = found.ok_or("No such file in this checkpoint.")?;
        let (abs, _) = inside_project(word(cp, "project"), rel)?;
        real_inside(word(cp, "project"), &abs)?;
        if blob_of(file).is_some_and(|b| !blob_id(b)) {
            return Err("No such file in this checkpoint.".to_string());
        }
        let now = fs::metadata(&abs).ok().filter(fs::Metadata::is_file);
        let size_now = now.as_ref().map_or(0, fs::Metadata::len);
        let answer = |binary: bool, before: Value, after: Value| {
            Value::Obj(vec![
                ("rel".to_string(), Value::Str(rel.to_string())),
                ("sizeBefore".to_string(), Value::number(size_of(file))),
                ("sizeNow".to_string(), Value::number(size_now as f64)),
                ("binary".to_string(), Value::Bool(binary)),
                ("before".to_string(), before),
                ("now".to_string(), after),
            ])
        };
        let binary = || answer(true, Value::Null, Value::Null);
        if file.get("skipped") == Some(&Value::Bool(true)) || size_of(file) > MAX_DIFF as f64 || size_now > MAX_DIFF {
            return Ok(binary());
        }
        let before = blob_of(file).map_or(Some(Vec::new()), |b| fs::read(self.blob_path(b)).ok());
        let after = if now.is_some() { fs::read(&abs).map_err(|e| e.to_string())? } else { Vec::new() };
        let Some(before) = before.filter(|b| looks_text(b) && looks_text(&after)) else { return Ok(binary()) };
        let text = |some: bool, b: &[u8]| if some { Value::Str(String::from_utf8_lossy(b).into_owned()) } else { Value::Null };
        Ok(answer(false, text(blob_of(file).is_some(), &before), text(now.is_some(), &after)))
    }

    /// The number of checkpoints and the store's size.
    pub fn usage(&self) -> (usize, f64) {
        let list = self.read();
        (list.len(), blob_bytes(&list))
    }

    /// Removes checkpoints past the limits: how many, and the size after.
    pub fn prune(&self) -> Result<(usize, f64), String> {
        self.prune_read(&self.read())
    }

    fn prune_read(&self, list: &[Value]) -> Result<(usize, f64), String> {
        let keep = prune_list(list, self.limits, (self.now)().1);
        let removed = list.len() - keep.len();
        if removed > 0 {
            self.write(&keep)?;
            let used: HashSet<&str> = keep.iter().flat_map(|c| items(c.get("files"))).filter_map(blob_of).collect();
            let root = self.dir.join("blobs");
            let names = |d: &Path| fs::read_dir(d).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect::<Vec<_>>()).unwrap_or_default();
            for sub in names(&root).iter().filter(|s| *s != "tmp") {
                for name in names(&root.join(sub)).iter().filter(|n| !used.contains(n.as_str())) {
                    let _ = fs::remove_file(root.join(sub).join(name));
                }
            }
        }
        Ok((removed, blob_bytes(&keep)))
    }
}
