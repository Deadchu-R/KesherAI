//! A base's index on disk, format 2 of knowledge-store.ts: one JSON line per file in `<id>.<gen>.idx`, float32
//! vectors in `<id>.<gen>.vec`, and `<id>.man.json`, whose rename over the old one switches to the new generation.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use crate::json::Value;

/// A file's line in the manifest.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Entry {
    /// When it changed (or was fetched), in milliseconds.
    pub mtime: f64,
    /// Its size.
    pub size: u64,
    /// Passages.
    pub n: usize,
    /// Passages with a vector.
    pub nvec: usize,
    pub(super) off: u64,
    pub(super) len: u64,
}

/// What of an index stays in memory.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Manifest {
    /// The generation; 0 was never written.
    pub gen: u64,
    /// The vectors' length; 0 for none.
    pub dim: usize,
    /// The model the vectors came from.
    pub vec_model: Option<String>,
    /// When it was last written.
    pub indexed_at: Option<String>,
    /// The last pass's error.
    pub error: Option<String>,
    /// The files and pages, in the order they were written.
    pub files: Vec<(String, Entry)>,
}

impl Manifest {
    /// The files' lines by their key.
    pub fn by_key(&self) -> HashMap<&str, &Entry> {
        self.files.iter().map(|f| (f.0.as_str(), &f.1)).collect()
    }
}

/// A passage to write.
#[derive(Debug, Clone)]
pub struct Passage {
    /// The file or address it is from.
    pub source: String,
    /// The page or part, from 1.
    pub page: f64,
    /// Its text.
    pub text: String,
    /// Its vector, when it has one.
    pub vec: Option<Vec<f32>>,
}

/// A passage as stored.
#[derive(Debug, Clone)]
pub struct Stored {
    /// The file or address it is from.
    pub source: String,
    /// The page or part, from 1.
    pub page: f64,
    /// Its text.
    pub text: String,
    /// Its vector's place in the `.vec` file.
    pub vi: Option<usize>,
}

fn part(dir: &Path, id: &str, gen: u64, ext: &str) -> PathBuf {
    dir.join(format!("{id}.{gen}.{ext}"))
}

/// A base's manifest; `None` when it has none or it cannot be read.
pub fn read_manifest(dir: &Path, id: &str) -> Option<Manifest> {
    let m = Value::parse(&std::fs::read_to_string(dir.join(format!("{id}.man.json"))).ok()?)?;
    if m.get("v")?.as_f64()? != 2.0 {
        return None;
    }
    let text = |k: &str| m.get(k).and_then(Value::as_str).map(str::to_string);
    let Value::Arr(entries) = m.get("files")? else { return None };
    let files = entries
        .iter()
        .map(|e| {
            let Value::Arr(e) = e else { return None };
            let num = |i: usize| e.get(i).and_then(Value::as_f64).filter(|x| *x >= 0.0);
            Some((e.first()?.as_str()?.to_string(), Entry { mtime: num(1)?, size: num(2)? as u64, n: num(3)? as usize, nvec: num(4)? as usize, off: num(5)? as u64, len: num(6)? as u64 }))
        })
        .collect::<Option<Vec<_>>>()?;
    Some(Manifest { gen: m.get("gen")?.as_f64()? as u64, dim: m.get("dim").and_then(Value::as_f64).map_or(0, |d| d as usize), vec_model: text("vecModel"), indexed_at: text("indexedAt"), error: text("error"), files })
}

/// Writes the manifest to a temporary name and renames it over the old one.
pub fn write_manifest(dir: &Path, id: &str, m: &Manifest) -> io::Result<()> {
    let number = |x: u64| Value::number(x as f64);
    let mut members = vec![("v".to_string(), number(2)), ("gen".to_string(), number(m.gen))];
    if m.dim > 0 {
        members.push(("dim".to_string(), number(m.dim as u64)));
    }
    for (key, value) in [("vecModel", &m.vec_model), ("indexedAt", &m.indexed_at), ("error", &m.error)] {
        if let Some(v) = value {
            members.push((key.to_string(), Value::text(v)));
        }
    }
    let files = m.files.iter().map(|(k, e)| Value::Arr(vec![Value::text(k), Value::number(e.mtime), number(e.size), number(e.n as u64), number(e.nvec as u64), number(e.off), number(e.len)])).collect();
    members.push(("files".to_string(), Value::Arr(files)));
    let tmp = dir.join(format!("{id}.man.json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, Value::Obj(members).write())?;
    std::fs::rename(&tmp, dir.join(format!("{id}.man.json")))
}

fn record(idx: &mut File, e: &Entry) -> Option<Vec<Stored>> {
    idx.seek(SeekFrom::Start(e.off)).ok()?;
    let mut line = Vec::new();
    idx.take(e.len).read_to_end(&mut line).ok()?;
    if (line.len() as u64) < e.len {
        return None;
    }
    let value = Value::parse(std::str::from_utf8(&line).ok()?)?;
    let Value::Arr(passages) = value.get("passages")? else { return None };
    passages
        .iter()
        .map(|p| Some(Stored { source: p.get("source")?.as_str()?.to_string(), page: p.get("page")?.as_f64()?, text: p.get("text")?.as_str()?.to_string(), vi: p.get("vi").and_then(Value::as_f64).map(|v| v as usize) }))
        .collect()
}

/// The passages of the file at this place in the manifest.
pub fn passages_at(dir: &Path, id: &str, m: &Manifest, file: usize) -> Option<Vec<Stored>> {
    record(&mut File::open(part(dir, id, m.gen, "idx")).ok()?, &m.files.get(file)?.1)
}

/// Each file's passages, in the manifest's order, one line in memory at a time; `file` is its place there.
pub fn records(dir: &Path, id: &str, m: &Manifest, mut each: impl FnMut(usize, Vec<Stored>)) {
    let Ok(mut idx) = File::open(part(dir, id, m.gen, "idx")) else { return };
    for (i, (_, e)) in m.files.iter().enumerate() {
        if let Some(passages) = record(&mut idx, e) {
            each(i, passages);
        }
    }
}

fn read_vector(vec: &mut File, buffer: &mut [u8]) -> Option<Vec<f32>> {
    vec.read_exact(buffer).ok()?;
    Some(buffer.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect())
}

/// Each stored vector with its place.
pub fn vectors(dir: &Path, id: &str, m: &Manifest, mut each: impl FnMut(usize, &[f32])) {
    let Ok(file) = File::open(part(dir, id, m.gen, "vec")) else { return };
    if m.dim == 0 {
        return;
    }
    let mut reader = io::BufReader::with_capacity(1 << 20, file);
    let mut buffer = vec![0; m.dim * 4];
    let mut at = 0;
    while reader.read_exact(&mut buffer).is_ok() {
        let v: Vec<f32> = buffer.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect();
        each(at, &v);
        at += 1;
    }
}

/// The current generation, to copy unchanged files from.
#[derive(Debug)]
pub struct Reader {
    manifest: Manifest,
    places: HashMap<String, usize>,
    idx: Option<File>,
    vec: Option<File>,
}

impl Reader {
    /// Opens it; the vectors only when they are from the active model.
    pub fn open(dir: &Path, id: &str, manifest: Manifest, same_model: bool) -> Reader {
        let idx = File::open(part(dir, id, manifest.gen, "idx")).ok();
        let vec = (manifest.dim > 0 && same_model).then(|| File::open(part(dir, id, manifest.gen, "vec")).ok()).flatten();
        let places = manifest.files.iter().enumerate().map(|(i, f)| (f.0.clone(), i)).collect();
        Reader { manifest, places, idx, vec }
    }

    /// A file's line and passages, each with its vector when it is still good.
    pub fn with_vectors(&mut self, key: &str) -> Option<(Entry, Vec<Passage>)> {
        let entry = self.manifest.files[*self.places.get(key)?].1;
        let stored = record(self.idx.as_mut()?, &entry)?;
        let dim = self.manifest.dim;
        let mut buffer = vec![0; dim * 4];
        let passages = stored
            .into_iter()
            .map(|p| {
                let vec = p.vi.zip(self.vec.as_mut()).and_then(|(vi, file)| {
                    file.seek(SeekFrom::Start((vi * dim * 4) as u64)).ok()?;
                    read_vector(file, &mut buffer)
                });
                Passage { source: p.source, page: p.page, text: p.text, vec }
            })
            .collect();
        Some((entry, passages))
    }
}

/// Writes a new generation one file at a time.
#[derive(Debug)]
pub struct Writer {
    pub(super) dir: PathBuf,
    pub(super) id: String,
    pub(super) gen: u64,
    pub(super) idx: File,
    pub(super) vec: File,
    pub(super) off: u64,
    pub(super) count: usize,
    /// Vectors written at the last checkpoint.
    pub(super) saved: usize,
    pub(super) dim: usize,
    pub(super) files: Vec<(String, Entry)>,
    /// A checkpoint names this generation.
    pub(super) checkpointed: bool,
}

impl Writer {
    /// Opens the new generation's files.
    pub fn create(dir: &Path, id: &str, gen: u64) -> io::Result<Writer> {
        let idx = File::create(part(dir, id, gen, "idx"))?;
        let vec = File::create(part(dir, id, gen, "vec"))?;
        Ok(Writer { dir: dir.to_path_buf(), id: id.to_string(), gen, idx, vec, off: 0, count: 0, saved: 0, dim: 0, files: Vec::new(), checkpointed: false })
    }

    /// Adds one file's passages, and the vectors that have the index's length. Each key is added once.
    pub fn add(&mut self, key: &str, mtime: f64, size: u64, passages: &[Passage]) -> io::Result<()> {
        let mut bytes = Vec::new();
        let mut nvec = 0;
        let list = passages
            .iter()
            .map(|p| {
                let mut members = vec![("source".to_string(), Value::text(&p.source)), ("page".to_string(), Value::number(p.page)), ("text".to_string(), Value::text(&p.text))];
                if let Some(v) = p.vec.as_ref().filter(|v| !v.is_empty()) {
                    if self.dim == 0 {
                        self.dim = v.len();
                    }
                    if v.len() == self.dim {
                        members.push(("vi".to_string(), Value::number((self.count + nvec) as f64)));
                        nvec += 1;
                        bytes.extend(v.iter().flat_map(|x| x.to_le_bytes()));
                    }
                }
                Value::Obj(members)
            })
            .collect();
        self.vec.write_all(&bytes)?;
        self.count += nvec;
        let mut line = Value::Obj(vec![("k".to_string(), Value::text(key)), ("mtime".to_string(), Value::number(mtime)), ("size".to_string(), Value::number(size as f64)), ("passages".to_string(), Value::Arr(list))]).write();
        line.push('\n');
        self.idx.write_all(line.as_bytes())?;
        let entry = Entry { mtime, size, n: passages.len(), nvec, off: self.off, len: line.len() as u64 - 1 };
        self.files.push((key.to_string(), entry));
        self.off += line.len() as u64;
        Ok(())
    }

    /// Switches the base to this generation.
    pub fn commit(&mut self, vec_model: Option<String>, indexed_at: String) -> io::Result<Manifest> {
        self.idx.sync_data()?;
        self.vec.sync_data()?;
        let m = Manifest { gen: self.gen, dim: self.dim, vec_model, indexed_at: Some(indexed_at), error: None, files: std::mem::take(&mut self.files) };
        write_manifest(&self.dir, &self.id, &m)?;
        let _ = std::fs::remove_file(self.dir.join(format!("{}.part.json", self.id)));
        Ok(m)
    }

    /// Deletes this generation's files: the base keeps its current one.
    pub fn abort(&self) {
        for ext in ["idx", "vec"] {
            // A file left behind is removed with the next generation.
            let _ = std::fs::remove_file(part(&self.dir, &self.id, self.gen, ext));
        }
        let _ = std::fs::remove_file(self.dir.join(format!("{}.part.json", self.id)));
    }
}

/// Deletes a base's `.idx` and `.vec` files of other generations; one still open is left for the next time.
pub fn remove_other_generations(dir: &Path, id: &str, keep: u64) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let resumable = super::resume::checkpoint_generation(dir, id);
    for e in entries.flatten() {
        let Ok(name) = e.file_name().into_string() else { continue };
        let gen = name.strip_prefix(id).and_then(|r| r.strip_prefix('.')).and_then(|r| r.strip_suffix(".idx").or_else(|| r.strip_suffix(".vec")));
        if gen.filter(|g| g.bytes().all(|b| b.is_ascii_digit())).and_then(|g| g.parse::<u64>().ok()).is_some_and(|g| g != keep && Some(g) != resumable) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}
