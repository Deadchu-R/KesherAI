//! GGUF metadata and discovery of locally installed model weights (K126): packages/core's `gguf.ts`, `gguf-scan.ts`
//! and `model-scan.ts`. Read-only. Not the same: an Ollama manifest whose digest is not a plain file name is ignored.

use crate::json::Json;
use grep_regex::{Error as RegexError, RegexMatcherBuilder};
use grep_searcher::{sinks::UTF8, SearcherBuilder};
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs::{self, DirEntry, File};
use std::io::{self, BufReader, Read};
use std::path::{Component, Path, PathBuf, MAIN_SEPARATOR};

const MAGIC: [u8; 4] = *b"GGUF";
pub const DEFAULT_HEADER_BYTES: u64 = 64 * 1024 * 1024;
const MAX_STRING_BYTES: u64 = 1024 * 1024;

/// GGUF scalar metadata. The 64-bit integer types retain their full precision.
#[derive(Debug, Clone, PartialEq)]
pub enum GgufValue {
    Number(f64),
    U64(u64),
    I64(i64),
    Bool(bool),
    String(String),
}

/// Scalar entries in file order. A repeated key replaces its first value in place.
pub type GgufHeader = Vec<(String, GgufValue)>;

/// Reads metadata with the default byte budget.
pub fn read_gguf_header(path: impl AsRef<Path>) -> io::Result<GgufHeader> {
    read_gguf_header_with(path, DEFAULT_HEADER_BYTES, |_| false)
}

/// Reads metadata up to the byte budget or the first key accepted by `stop_at`, as the TypeScript does: the budget is
/// checked before each entry and before each string of an array, a skipped array may run past the end of the file
/// (only a later read fails), and an unknown value type ends the reading. Tensor descriptors are left unread.
pub fn read_gguf_header_with(path: impl AsRef<Path>, max_bytes: u64, stop_at: impl FnMut(&str) -> bool) -> io::Result<GgufHeader> {
    let file = File::open(path)?;
    let len = file.metadata()?.len();
    HeaderReader { file: BufReader::with_capacity(1024 * 1024, file), at: 0, pos: 0, len, max_bytes }.header(stop_at)
}

struct HeaderReader {
    file: BufReader<File>,
    /// Where the file is.
    at: u64,
    /// Where the next value starts; skipping only moves this.
    pos: u64,
    len: u64,
    max_bytes: u64,
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

/// The size of a scalar of a type, or `None` for strings, arrays and unknown types.
fn width(kind: u32) -> Option<u64> {
    match kind {
        0 | 1 | 7 => Some(1),
        2 | 3 => Some(2),
        4..=6 => Some(4),
        10..=12 => Some(8),
        _ => None,
    }
}

impl HeaderReader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<()> {
        if buffer.is_empty() {
            return Ok(());
        }
        let end = self.pos.saturating_add(buffer.len() as u64);
        if end > self.len {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated GGUF header"));
        }
        if self.at != self.pos {
            // Both are inside the file here, so the difference fits.
            self.file.seek_relative(self.pos as i64 - self.at as i64)?;
        }
        self.file.read_exact(buffer)?;
        (self.at, self.pos) = (end, end);
        Ok(())
    }

    fn bytes<const N: usize>(&mut self) -> io::Result<[u8; N]> {
        let mut bytes = [0; N];
        self.read(&mut bytes)?;
        Ok(bytes)
    }

    fn u32(&mut self) -> io::Result<u32> {
        Ok(u32::from_le_bytes(self.bytes()?))
    }

    fn u64(&mut self) -> io::Result<u64> {
        Ok(u64::from_le_bytes(self.bytes()?))
    }

    fn string(&mut self) -> io::Result<String> {
        let len = self.u64()?;
        if len > MAX_STRING_BYTES {
            return Err(invalid("GGUF string exceeds size limit"));
        }
        let mut bytes = vec![0; len as usize];
        self.read(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    fn skip_array(&mut self) -> io::Result<()> {
        let kind = self.u32()?;
        let count = self.u64()?;
        if kind == 8 {
            for _ in 0..count {
                if self.pos >= self.max_bytes {
                    break;
                }
                let len = self.u64()?;
                self.pos = self.pos.saturating_add(len);
            }
        } else {
            self.pos = self.pos.saturating_add(count.saturating_mul(width(kind).unwrap_or(0)));
        }
        Ok(())
    }

    /// A scalar value, or `None` for a type the reading stops at.
    fn scalar(&mut self, kind: u32) -> io::Result<Option<GgufValue>> {
        use GgufValue::*;
        Ok(Some(match kind {
            0 => Number(u8::from_le_bytes(self.bytes()?).into()),
            1 => Number(i8::from_le_bytes(self.bytes()?).into()),
            2 => Number(u16::from_le_bytes(self.bytes()?).into()),
            3 => Number(i16::from_le_bytes(self.bytes()?).into()),
            4 => Number(self.u32()?.into()),
            5 => Number(i32::from_le_bytes(self.bytes()?).into()),
            6 => Number(f32::from_le_bytes(self.bytes()?).into()),
            7 => Bool(self.bytes::<1>()?[0] != 0),
            8 => String(self.string()?),
            10 => U64(self.u64()?),
            11 => I64(i64::from_le_bytes(self.bytes()?)),
            12 => Number(f64::from_le_bytes(self.bytes()?)),
            _ => return Ok(None),
        }))
    }

    fn header(&mut self, mut stop_at: impl FnMut(&str) -> bool) -> io::Result<GgufHeader> {
        if self.bytes()? != MAGIC {
            return Err(invalid("invalid GGUF magic"));
        }
        self.u32()?; // Version.
        self.u64()?; // Tensor count.
        let count = self.u64()?;
        let mut entries = Vec::new();
        let mut indices = HashMap::new();
        for _ in 0..count {
            if self.pos >= self.max_bytes {
                break;
            }
            let key = self.string()?;
            if stop_at(&key) {
                break;
            }
            let kind = self.u32()?;
            if kind == 9 {
                self.skip_array()?;
                continue;
            }
            let Some(value) = self.scalar(kind)? else { break };
            if let Some(&index) = indices.get(&key) {
                entries[index] = (key, value);
            } else {
                indices.insert(key.clone(), entries.len());
                entries.push((key, value));
            }
        }
        Ok(entries)
    }
}

fn number(value: &GgufValue) -> f64 {
    let value = match value {
        GgufValue::Number(n) => *n,
        GgufValue::U64(n) => *n as f64,
        GgufValue::I64(n) => *n as f64,
        GgufValue::Bool(b) => f64::from(u8::from(*b)),
        GgufValue::String(s) => {
            let s = s.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
            let radix = match s.as_bytes() {
                [b'0', b'x' | b'X', ..] => Some(16),
                [b'0', b'o' | b'O', ..] => Some(8),
                [b'0', b'b' | b'B', ..] => Some(2),
                _ => None,
            };
            if let Some(radix) = radix {
                s[2..].chars().try_fold(0.0, |n, c| {
                    c.to_digit(radix).map(|d| n * f64::from(radix) + f64::from(d))
                }).unwrap_or_default()
            } else {
                match s {
                    "Infinity" | "+Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    _ if s.bytes().all(|b| b"0123456789.eE+-".contains(&b)) => {
                        s.parse().unwrap_or_default()
                    }
                    _ => 0.0,
                }
            }
        }
    };
    if value.is_nan() || value == 0.0 { 0.0 } else { value }
}

/// Returns the first MTP/NextN layer count, or zero if absent or unreadable.
pub fn mtp_layers(path: impl AsRef<Path>) -> f64 {
    read_gguf_header(path).ok()
        .and_then(|header| header.iter().find(|(key, _)| key.ends_with(".nextn_predict_layers"))
            .map(|(_, value)| number(value)))
        .unwrap_or_default()
}

/// Estimates the fraction of weights a mixture-of-experts model reads per token.
pub fn active_fraction_from(header: &GgufHeader) -> Option<f64> {
    let mut count = 0.0;
    let mut used = 0.0;
    for (key, value) in header {
        if key.ends_with(".expert_count") {
            count = number(value);
        } else if key.ends_with(".expert_used_count") {
            used = number(value);
        }
    }
    (count >= 2.0 && used >= 1.0 && used < count).then(|| (used / count + 0.05).clamp(0.02, 1.0))
}

/// Reads the model settings before the tokenizer and estimates the active fraction.
pub fn active_fraction_of(path: impl AsRef<Path>) -> Option<f64> {
    let path = path.as_ref();
    if !has_gguf_suffix(path) {
        return None;
    }
    let header = read_gguf_header_with(path, 4 * 1024 * 1024, |key| key.starts_with("tokenizer.")).ok()?;
    active_fraction_from(&header)
}

fn has_gguf_suffix(path: &Path) -> bool {
    path.as_os_str().to_string_lossy().to_ascii_lowercase().ends_with(".gguf")
}

/// Recognizes GGUF filenames and checks the magic bytes of extensionless blobs.
pub fn looks_like_gguf(path: impl AsRef<Path>) -> bool {
    let path = path.as_ref();
    let mut magic = [0; 4];
    has_gguf_suffix(path)
        || File::open(path).and_then(|mut file| file.read_exact(&mut magic)).is_ok() && magic == MAGIC
}

/// Walks directories without following directory symlinks, in the order the TypeScript sees them: `sorted` as
/// `listGgufFiles` sorts (`<` on the names), else as Node's `readdir` gives them to the model scan (by the name's
/// bytes; on Windows, as the file system lists them).
fn walk(
    root: &Path,
    depth: usize,
    sorted: bool,
    skip: impl Fn(&str, bool) -> bool,
    mut visit: impl FnMut(DirEntry, fs::FileType),
) {
    let entries = |path: &Path| {
        let mut entries: Vec<DirEntry> = fs::read_dir(path).into_iter().flatten().flatten().collect();
        if sorted {
            entries.sort_by_cached_key(|entry| entry.file_name().to_string_lossy().encode_utf16().collect::<Vec<_>>());
        } else if !cfg!(windows) {
            entries.sort_unstable_by_key(DirEntry::file_name);
        }
        entries.into_iter()
    };

    let mut stack = vec![entries(root)];
    while let Some(directory) = stack.last_mut() {
        let Some(entry) = directory.next() else {
            stack.pop();
            continue;
        };
        let Ok(kind) = entry.file_type() else { continue };
        if skip(&entry.file_name().to_string_lossy(), kind.is_dir()) {
            continue;
        }
        if kind.is_dir() {
            if stack.len() <= depth {
                stack.push(entries(&entry.path()));
            }
        } else {
            visit(entry, kind);
        }
    }
}

pub const DEFAULT_GGUF_DEPTH: usize = 5;
pub const DEFAULT_MODEL_DEPTH: usize = 7;

/// Lists GGUF files, including hidden files, while skipping hidden directories.
pub fn list_gguf_files(root: impl AsRef<Path>, depth: usize) -> Vec<PathBuf> {
    let mut files = Vec::new();
    walk(root.as_ref(), depth, true, |name, dir| dir && name.starts_with('.'), |entry, kind| {
        if kind.is_file() && has_gguf_suffix(Path::new(&entry.file_name())) {
            files.push(entry.path());
        }
    });
    files
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelFolder {
    pub folder: PathBuf,
    pub source: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelFormat {
    Gguf,
    Safetensors,
    Other,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundModel {
    pub path: PathBuf,
    pub name: String,
    pub size: u64,
    pub source: String,
    pub folder: PathBuf,
    pub format: ModelFormat,
}

/// Returns candidate model locations using caller-supplied home and environment.
pub fn known_model_folders(home: &Path, env: impl Fn(&str) -> Option<OsString>) -> Vec<ModelFolder> {
    // As node's `join`: the parts with this system's separators.
    let join = |base: &Path, parts: &str| normalize(&parts.split('/').fold(base.to_path_buf(), |path, part| path.join(part)));
    let appdata = env("APPDATA").map(PathBuf::from).unwrap_or_else(|| join(home, "AppData/Roaming"));
    let local = env("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| join(home, "AppData/Local"));
    let hf = env("HF_HOME").map(PathBuf::from).unwrap_or_else(|| join(home, ".cache/huggingface"));
    let ollama = env("OLLAMA_MODELS").map(PathBuf::from).unwrap_or_else(|| join(home, ".ollama/models"));
    let mac = join(home, "Library/Application Support");
    [
        (join(home, ".lmstudio/models"), "LM Studio"),
        (join(home, ".cache/lm-studio/models"), "LM Studio"),
        (join(home, ".lmstudio/.internal/bundled-models"), "LM Studio"),
        (ollama, "Ollama"),
        (join(&hf, "hub"), "Hugging Face"),
        (join(home, "jan/models"), "Jan"),
        (join(&appdata, "Jan/data/models"), "Jan"),
        (join(&local, "nomic.ai/GPT4All"), "GPT4All"),
        (join(&mac, "nomic.ai/GPT4All"), "GPT4All"),
        (join(&appdata, "anythingllm-desktop/storage/models"), "AnythingLLM"),
        (join(&mac, "anythingllm-desktop/storage/models"), "AnythingLLM"),
        (join(home, "ComfyUI/models"), "ComfyUI"),
        (join(home, "Documents/ComfyUI/models"), "ComfyUI"),
    ].into_iter().map(|(folder, source)| ModelFolder { folder, source: source.into() }).collect()
}

const MIN_MODEL_BYTES: u64 = 50 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 8 * 1024 * 1024;
const SKIP: &[&str] = &["node_modules", ".git", "__pycache__", "venv", ".venv", "site-packages"];

fn ollama_digest(path: &Path) -> Option<String> {
    if !fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(MAX_MANIFEST_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES {
        return None;
    }
    let mut json = Json { b: &bytes, at: 0, depth: 0 };
    let mut model = None;
    json.object(&mut |json, field| {
        if field != "layers" {
            return json.skip();
        }
        model = None;
        json.array(&mut |json| {
            if model.is_some() || json.peek() != Some(b'{') {
                return json.skip();
            }
            let mut media_type = None;
            let mut digest = None;
            json.object(&mut |json, field| {
                match field {
                    "mediaType" => media_type = json.text()?,
                    "digest" => digest = json.text()?,
                    _ => json.skip()?,
                }
                Ok(())
            })?;
            if media_type.as_deref() == Some("application/vnd.ollama.image.model") {
                model = Some(digest);
            }
            Ok(())
        })
    }).ok()?;
    if json.peek().is_some() {
        return None;
    }
    model.flatten().filter(|digest| !digest.is_empty()).map(|digest| digest.replacen(':', "-", 1))
}

fn scan_ollama(folder: &ModelFolder, manifests: &Path) -> Vec<FoundModel> {
    let mut models = Vec::new();
    walk(manifests, usize::MAX, false, |_, _| false, |entry, _| {
        let full = entry.path();
        let Some(digest) = ollama_digest(&full) else { return };
        if digest.contains(['/', '\\', ':']) || digest == "." || digest == ".." {
            return;
        }
        let path = folder.folder.join("blobs").join(digest);
        let Ok(metadata) = fs::metadata(&path) else { return };
        if metadata.len() == 0 {
            return;
        }
        let relative = full.strip_prefix(manifests).unwrap_or(&full);
        let parts: Vec<_> = relative.parent().into_iter().flat_map(Path::iter)
            .skip(1).map(|part| part.to_string_lossy()).collect();
        let model = if parts.first().is_some_and(|ns| ns == "library") { &parts[1..] } else { &parts[..] };
        models.push(FoundModel {
            path,
            name: format!("{}:{}", model.join("/"), entry.file_name().to_string_lossy()),
            size: metadata.len(),
            source: folder.source.clone(),
            folder: folder.folder.clone(),
            format: ModelFormat::Gguf,
        });
    });
    models
}

fn hf_name(root: &Path, path: &Path, basename: &str) -> String {
    let mut parts = path.strip_prefix(root).unwrap_or(path).iter();
    let repo = parts.next().unwrap_or_default().to_string_lossy();
    let repo = repo.strip_prefix("models--").map_or_else(|| repo.to_string(), |repo| repo.replace("--", "/"));
    let file = parts.skip(2).map(|part| part.to_string_lossy()).collect::<Vec<_>>().join("/");
    format!("{repo} · {}", if file.is_empty() { basename } else { &file })
}

/// Finds model weights and follows file symlinks such as Hugging Face snapshots.
pub fn scan_folder(folder: &ModelFolder, depth: usize) -> Vec<FoundModel> {
    let manifests = folder.folder.join("manifests");
    if folder.source == "Ollama" || manifests.is_dir() {
        let models = scan_ollama(folder, &manifests);
        if !models.is_empty() {
            return models;
        }
    }
    let mut models = Vec::new();
    walk(&folder.folder, depth, false, |name, _| SKIP.contains(&name), |entry, kind| {
        if !kind.is_file() && !kind.is_symlink() {
            return;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let lower = name.to_ascii_lowercase();
        let format = match lower.rsplit_once('.').map(|(_, ext)| ext) {
            Some("gguf") => ModelFormat::Gguf,
            Some("safetensors") => ModelFormat::Safetensors,
            Some("ckpt" | "pt" | "pth" | "bin" | "onnx") => ModelFormat::Other,
            _ => return,
        };
        if lower.contains("mmproj") {
            return;
        }
        let path = entry.path();
        let size = fs::metadata(&path).map_or(0, |metadata| metadata.len());
        if size >= MIN_MODEL_BYTES {
            models.push(FoundModel {
                name: if folder.source == "Hugging Face" { hf_name(&folder.folder, &path, &name) } else { name.into_owned() },
                path,
                size,
                source: folder.source.clone(),
                folder: folder.folder.clone(),
                format,
            });
        }
    });
    models
}

fn normalize(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir if normalized.file_name().is_some_and(|name| name != "..") => {
                normalized.pop();
            }
            Component::ParentDir if normalized.has_root() => {}
            _ => normalized.push(part),
        }
    }
    if normalized.as_os_str().is_empty() { PathBuf::from(".") } else { normalized }
}

/// Scans known and extra folders, retaining the first occurrence of each path.
pub fn scan_computer(
    extra: &[ModelFolder],
    home: &Path,
    env: impl Fn(&str) -> Option<OsString>,
) -> Vec<(ModelFolder, Vec<FoundModel>)> {
    let mut seen = HashSet::new();
    known_model_folders(home, env).into_iter().chain(extra.iter().cloned())
        .filter(|folder| seen.insert(normalize(&folder.folder).to_string_lossy().to_lowercase()))
        .filter_map(|folder| {
            let models = scan_folder(&folder, DEFAULT_MODEL_DEPTH);
            (!models.is_empty()).then_some((folder, models))
        }).collect()
}

/// Checks lexical containment under any given folder.
pub fn inside_any(path: &Path, folders: &[PathBuf]) -> bool {
    let normalized = normalize(path);
    let path = normalized.to_string_lossy();
    let compare = |text: &str| if cfg!(windows) { text.to_lowercase() } else { text.to_owned() };
    let path = compare(&path);
    folders.iter().any(|folder| {
        let folder = normalize(folder);
        let mut prefix = compare(folder.to_string_lossy().trim_end_matches(['/', '\\']));
        prefix.push(MAIN_SEPARATOR);
        path.starts_with(&prefix)
    })
}

/// Finds the largest matching GGUF, retaining the first candidate at equal sizes.
pub fn match_recommended<'a>(
    found: &'a [FoundModel],
    repo: &str,
    file_pattern: &str,
) -> Result<Option<&'a FoundModel>, RegexError> {
    let repo = repo.rsplit('/').next().unwrap_or_default().to_lowercase();
    let stem = repo.strip_suffix("-gguf").unwrap_or(&repo);
    let pattern = RegexMatcherBuilder::new().case_insensitive(true).build(file_pattern)?;
    let mut searcher = SearcherBuilder::new().bom_sniffing(false).build();
    let mut best: Option<&FoundModel> = None;
    for model in found {
        if model.format != ModelFormat::Gguf || best.is_some_and(|best| best.size >= model.size) {
            continue;
        }
        let name = model.path.file_name().unwrap_or_default().to_string_lossy();
        if !name.to_lowercase().contains(stem) {
            continue;
        }
        let mut matched = false;
        let sink = UTF8(|_, _| {
            matched = true;
            Ok(false)
        });
        if searcher.search_slice(&pattern, name.as_bytes(), sink).is_ok() && matched {
            best = Some(model);
        }
    }
    Ok(best)
}

/// Prefers Qwen3 Embedding, then the smallest known embedding GGUF.
pub fn pick_embedding(found: &[FoundModel]) -> Option<&FoundModel> {
    const OTHER_EMBEDDINGS: &[&str] = &[
        "nomic-embed", "bge-", "multilingual-e5", "gte-", "mxbai-embed",
        "snowflake-arctic-embed", "embeddinggemma", "jina-embeddings",
    ];
    found.iter().filter(|model| model.format == ModelFormat::Gguf).filter_map(|model| {
        let path = model.path.to_string_lossy().to_ascii_lowercase();
        let qwen = path.contains("qwen3-embedding");
        let e5 = path.match_indices("e5-").any(|(i, _)| {
            i == 0 || !(path.as_bytes()[i - 1].is_ascii_alphanumeric() || path.as_bytes()[i - 1] == b'_')
        });
        (qwen || e5 || OTHER_EMBEDDINGS.iter().any(|name| path.contains(name)))
            .then_some(((!qwen, model.size), model))
    }).min_by_key(|(rank, _)| *rank).map(|(_, model)| model)
}
