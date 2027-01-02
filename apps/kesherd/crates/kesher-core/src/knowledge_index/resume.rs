//! Old-format indexes, checkpoints and resuming (SD1.2): the TypeScript's `migrateLegacyIndex`, `legacyEntries`,
//! `IndexWriter.checkpoint` and `IndexWriter.resume`. Library only, like the rest of the indexer.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use crate::json::Value;

use super::store::{write_manifest, Entry, Manifest, Writer};

/// New vectors between two checkpoints of a reindex.
pub const CHECKPOINT_VECTORS: usize = 3200;

/// A base id that names files in the knowledge folder only.
fn plain_id(id: &str) -> bool {
    !id.is_empty() && !id.contains(['/', '\\', ':', '\0']) && id != "." && id != ".."
}

fn part_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.part.json"))
}

fn generation(dir: &Path, id: &str, gen: u64, ext: &str) -> PathBuf {
    dir.join(format!("{id}.{gen}.{ext}"))
}

fn whole(v: Option<&Value>) -> Option<u64> {
    let x = v?.as_f64()?;
    (x >= 0.0 && x.fract() == 0.0 && x <= 9_007_199_254_740_991.0).then_some(x as u64)
}

/// `<id>.part.json`.
struct Part {
    gen: u64,
    dim: usize,
    count: usize,
    off: u64,
    vec_model: Option<String>,
    files: Vec<(String, Entry)>,
}

fn read_part(dir: &Path, id: &str) -> Option<Part> {
    let p = Value::parse(&std::fs::read_to_string(part_path(dir, id)).ok()?)?;
    if p.get("v")?.as_f64()? != 2.0 {
        return None;
    }
    let off = whole(p.get("off"))?;
    let count = whole(p.get("count"))? as usize;
    let Value::Arr(entries) = p.get("files")? else { return None };
    let files = entries
        .iter()
        .map(|e| {
            let Value::Arr(e) = e else { return None };
            let entry = Entry { mtime: e.get(1)?.as_f64()?, size: whole(e.get(2))?, n: whole(e.get(3))? as usize, nvec: whole(e.get(4))? as usize, off: whole(e.get(5))?, len: whole(e.get(6))? };
            // A line beyond what the checkpoint covers cannot be trusted.
            (entry.off.checked_add(entry.len)? <= off).then_some((e.first()?.as_str()?.to_string(), entry))
        })
        .collect::<Option<Vec<_>>>()?;
    Some(Part { gen: whole(p.get("gen"))?, dim: whole(p.get("dim"))? as usize, count, off, vec_model: p.get("vecModel").and_then(Value::as_str).map(str::to_string), files })
}

/// The generation a checkpoint names: a run to resume, not a leftover.
pub fn checkpoint_generation(dir: &Path, id: &str) -> Option<u64> {
    read_part(dir, id).map(|p| p.gen)
}

impl Writer {
    /// The files and pages this generation holds so far.
    pub fn written(&self) -> &[(String, Entry)] {
        &self.files
    }

    /// Whether a checkpoint holds this generation: a run that stops then leaves its files for the next one.
    pub fn checkpointed(&self) -> bool {
        self.checkpointed
    }

    /// Drops a key's entry, before a resumed file that changed or went is written again or left out.
    pub fn forget(&mut self, keep: impl Fn(&str) -> bool) {
        self.files.retain(|(k, _)| keep(k));
    }

    /// Vectors written since the last checkpoint.
    pub fn since_checkpoint(&self) -> usize {
        self.count - self.saved
    }

    /// Saves what is written so far (both files synced first), so that a stopped run can [`Writer::resume`].
    pub fn checkpoint(&mut self, vec_model: Option<&str>) -> io::Result<()> {
        self.idx.sync_data()?;
        self.vec.sync_data()?;
        let number = |x: u64| Value::number(x as f64);
        let mut members = vec![("v".to_string(), number(2)), ("gen".to_string(), number(self.gen)), ("dim".to_string(), number(self.dim as u64)), ("count".to_string(), number(self.count as u64)), ("off".to_string(), number(self.off))];
        if let Some(model) = vec_model.filter(|m| !m.is_empty()) {
            members.push(("vecModel".to_string(), Value::text(model)));
        }
        let files = self.files.iter().map(|(k, e)| Value::Arr(vec![Value::text(k), Value::number(e.mtime), number(e.size), number(e.n as u64), number(e.nvec as u64), number(e.off), number(e.len)])).collect();
        members.push(("files".to_string(), Value::Arr(files)));
        let tmp = self.dir.join(format!("{}.part.json.{}.tmp", self.id, std::process::id()));
        std::fs::write(&tmp, Value::Obj(members).write())?;
        std::fs::rename(&tmp, part_path(&self.dir, &self.id))?;
        self.saved = self.count;
        self.checkpointed = true;
        Ok(())
    }

    /// Opens a half-written generation at its last checkpoint; `None` when there is nothing to resume (then
    /// [`Writer::create`] one). A checkpoint of another generation or model is deleted, with its files.
    pub fn resume(dir: &Path, id: &str, gen: u64, vec_model: Option<&str>) -> Option<Writer> {
        if !plain_id(id) {
            return None;
        }
        let drop_part = || {
            // A file left behind is removed with the next generation.
            let _ = std::fs::remove_file(part_path(dir, id));
        };
        let Some(part) = read_part(dir, id) else {
            drop_part();
            return None;
        };
        let discard = || {
            drop_part();
            // Never the current generation (`gen - 1`): a checkpoint left after its commit names it.
            if part.gen != gen && part.gen.checked_add(1) != Some(gen) {
                for ext in ["idx", "vec"] {
                    let _ = std::fs::remove_file(generation(dir, id, part.gen, ext));
                }
            }
        };
        let open = |ext: &str, keep: u64| -> Option<File> {
            let mut file = OpenOptions::new().read(true).write(true).open(generation(dir, id, gen, ext)).ok()?;
            // Shorter than the checkpoint says: it cannot be trusted.
            if file.metadata().ok()?.len() < keep {
                return None;
            }
            file.set_len(keep).ok()?;
            file.seek(SeekFrom::Start(keep)).ok()?;
            Some(file)
        };
        let bytes = (part.count as u64).checked_mul(part.dim as u64).and_then(|n| n.checked_mul(4));
        let files = (part.gen == gen && part.vec_model.as_deref() == vec_model).then(|| Some((open("idx", part.off)?, open("vec", bytes?)?))).flatten();
        let Some((idx, vec)) = files else {
            discard();
            return None;
        };
        Some(Writer { dir: dir.to_path_buf(), id: id.to_string(), gen, idx, vec, off: part.off, count: part.count, saved: part.count, dim: part.dim, files: part.files, checkpointed: true })
    }
}

/// What the old-format scanner finds: a top-level field or one file's entry.
enum Item {
    Meta(String, Value),
    File(String, Value),
}

fn bad() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "old index cannot be read")
}

fn parse(bytes: &[u8]) -> io::Result<Value> {
    std::str::from_utf8(bytes).ok().and_then(|t| Value::parse(t.trim())).ok_or_else(bad)
}

/// Reads `{"files":{key:{...},...},"dim":..}` member by member, never holding the whole text: it follows strings and
/// depth, and parses each file's entry alone. The structural characters are ASCII, so it works on bytes.
fn legacy_entries(path: &Path, mut each: impl FnMut(Item) -> io::Result<()>) -> io::Result<()> {
    let mut input = File::open(path)?;
    let mut chunk = vec![0u8; 1024 * 1024];
    let (mut depth, mut cap_level) = (0i64, 0i64);
    let (mut in_str, mut esc, mut expect_key, mut files_pending, mut in_files) = (false, false, false, false, false);
    let mut key_buf: Option<Vec<u8>> = None;
    let mut key = String::new();
    let mut cap: Option<Vec<u8>> = None;
    loop {
        let read = input.read(&mut chunk)?;
        if read == 0 {
            return Ok(());
        }
        for &c in &chunk[..read] {
            if in_str {
                if let Some(value) = cap.as_mut() {
                    value.push(c);
                }
                if esc {
                    esc = false;
                } else if c == b'\\' {
                    esc = true;
                } else if c == b'"' {
                    in_str = false;
                    if let Some(mut raw) = key_buf.take() {
                        raw.insert(0, b'"');
                        raw.push(b'"');
                        key = parse(&raw)?.as_str().ok_or_else(bad)?.to_string();
                        continue;
                    }
                }
                if let Some(raw) = key_buf.as_mut() {
                    raw.push(c);
                }
                continue;
            }
            if c == b'"' {
                in_str = true;
                match cap.as_mut() {
                    Some(value) => value.push(c),
                    None if expect_key => key_buf = Some(Vec::new()),
                    None => {}
                }
                continue;
            }
            if let Some(mut value) = cap.take() {
                if matches!(c, b',' | b'}' | b']') && depth == cap_level {
                    let value = parse(&value)?;
                    let name = key.clone();
                    each(if cap_level == 1 { Item::Meta(name, value) } else { Item::File(name, value) })?;
                } else {
                    if matches!(c, b'{' | b'[') {
                        depth += 1;
                    } else if matches!(c, b'}' | b']') {
                        depth -= 1;
                    }
                    value.push(c);
                    cap = Some(value);
                    continue;
                }
            }
            let member = depth == 1 || (in_files && depth == 2);
            match c {
                b'{' => {
                    depth += 1;
                    if files_pending && depth == 2 {
                        in_files = true;
                        files_pending = false;
                    }
                    if depth == 1 || (in_files && depth == 2) {
                        expect_key = true;
                    }
                }
                b'[' => depth += 1,
                b'}' | b']' => {
                    if in_files && depth == 2 {
                        in_files = false;
                    }
                    depth -= 1;
                }
                b',' if member => expect_key = true,
                b':' if member => {
                    expect_key = false;
                    if depth == 1 && key == "files" {
                        files_pending = true;
                    } else {
                        cap = Some(Vec::new());
                        cap_level = depth;
                    }
                }
                _ => {}
            }
        }
    }
}

/// One old file entry into the new generation: vectors in the JSON are written out (format 0); vectors already in
/// `<id>.vec` keep their places (format 1).
fn add_old(w: &mut Writer, key: &str, value: &Value, by_place: &mut bool) -> io::Result<()> {
    let mtime = value.get("mtime").and_then(Value::as_f64).ok_or_else(bad)?;
    let size = value.get("size").and_then(Value::as_f64).ok_or_else(bad)?;
    let Some(Value::Arr(passages)) = value.get("passages") else { return Err(bad()) };
    let inline = passages.iter().any(|p| matches!(p.get("vec"), Some(Value::Arr(_))));
    *by_place |= !inline;
    let mut bytes = Vec::new();
    let mut nvec = 0;
    let mut list = Vec::new();
    for p in passages {
        let Value::Obj(members) = p else { return Err(bad()) };
        let vector = match p.get("vec") {
            Some(Value::Arr(v)) => Some(v),
            _ => None,
        };
        let mut kept: Vec<(String, Value)> = members.iter().filter(|(k, _)| k != "vec" && !(vector.is_some() && k == "vi")).cloned().collect();
        if let Some(v) = vector.filter(|v| !v.is_empty()) {
            if w.dim == 0 {
                w.dim = v.len();
            }
            if v.len() == w.dim {
                kept.push(("vi".to_string(), Value::number((w.count + nvec) as f64)));
                nvec += 1;
                bytes.extend(v.iter().flat_map(|x| (x.as_f64().unwrap_or(f64::NAN) as f32).to_le_bytes()));
            }
        }
        if !inline && p.get("vi").and_then(Value::as_f64).is_some() {
            nvec += 1;
        }
        list.push(Value::Obj(kept));
    }
    if inline {
        w.vec.write_all(&bytes)?;
        w.count += nvec;
    }
    let count = list.len();
    let mut line = Value::Obj(vec![("k".to_string(), Value::text(key)), ("mtime".to_string(), Value::number(mtime)), ("size".to_string(), Value::number(size)), ("passages".to_string(), Value::Arr(list))]).write();
    line.push('\n');
    w.idx.write_all(line.as_bytes())?;
    let entry = Entry { mtime, size: size as u64, n: count, nvec, off: w.off, len: line.len() as u64 - 1 };
    w.files.retain(|f| f.0 != key);
    w.files.push((key.to_string(), entry));
    w.off += line.len() as u64;
    Ok(())
}

fn migrate(dir: &Path, id: &str, w: &mut Writer) -> io::Result<Manifest> {
    let legacy = dir.join(format!("{id}.json"));
    let legacy_vec = dir.join(format!("{id}.vec"));
    let mut meta: Vec<(String, Value)> = Vec::new();
    let mut by_place = false;
    legacy_entries(&legacy, |item| match item {
        Item::Meta(key, value) => {
            meta.push((key, value));
            Ok(())
        }
        Item::File(key, value) => add_old(w, &key, &value, &mut by_place),
    })?;
    let field = |k: &str| meta.iter().rev().find(|m| m.0 == k).map(|m| &m.1);
    let text = |k: &str| field(k).and_then(Value::as_str).map(str::to_string);
    w.idx.sync_data()?;
    w.vec.sync_data()?;
    if let Some(dim) = whole(field("dim")).filter(|d| *d > 0) {
        if by_place && legacy_vec.exists() {
            std::fs::rename(&legacy_vec, generation(dir, id, w.gen, "vec"))?;
            w.dim = dim as usize;
        }
    }
    let m = Manifest { gen: w.gen, dim: w.dim, vec_model: text("vecModel"), indexed_at: text("indexedAt"), error: text("error"), files: std::mem::take(&mut w.files) };
    write_manifest(dir, id, &m)?;
    Ok(m)
}

/// Moves an old-format index (`<id>.json`, format 0 or 1) to format 2, one file entry at a time. The old files are
/// removed once the new generation is in place. `Ok(None)` when there is no old index.
pub fn migrate_legacy_index(dir: &Path, id: &str) -> io::Result<Option<Manifest>> {
    // `bases.json` is the list of bases, never an index.
    if !plain_id(id) || id == "bases" || !dir.join(format!("{id}.json")).is_file() {
        return Ok(None);
    }
    let mut w = Writer::create(dir, id, 1)?;
    match migrate(dir, id, &mut w) {
        Ok(m) => {
            for name in [format!("{id}.json"), format!("{id}.vec"), format!("{id}.part.json")] {
                let _ = std::fs::remove_file(dir.join(name));
            }
            Ok(Some(m))
        }
        Err(e) => {
            w.abort();
            Err(e)
        }
    }
}
