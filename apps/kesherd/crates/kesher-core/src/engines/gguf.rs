//! GGUF metadata and discovery of locally installed model weights.

use crate::sessions_usage::Json;
use grep_regex::{Error as RegexError, RegexMatcherBuilder};
use grep_searcher::{sinks::UTF8, SearcherBuilder};
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs::{self, DirEntry, File};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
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

/// Reads metadata up to the byte budget or the first key accepted by `stop_at`.
/// The budget is checked before starting each entry and before skipping each
/// string in an array. Tensor descriptors and payloads are left unread.
pub fn read_gguf_header_with(
    path: impl AsRef<Path>,
    max_bytes: u64,
    stop_at: impl FnMut(&str) -> bool,
) -> io::Result<GgufHeader> {
    let file = File::open(path)?;
    let len = file.metadata()?.len();
    HeaderReader {
        file: BufReader::with_capacity(1024 * 1024, file),
        pos: 0,
        len,
        max_bytes,
    }
    .header(stop_at)
}

struct HeaderReader {
    file: BufReader<File>,
    pos: u64,
    len: u64,
    max_bytes: u64,
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

impl HeaderReader {
    fn end(&self, bytes: u64) -> io::Result<u64> {
        let end = self.pos.checked_add(bytes).ok_or_else(|| invalid("GGUF length overflow"))?;
        if end > self.len {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated GGUF header"));
        }
        Ok(end)
    }

    fn read(&mut self, buffer: &mut [u8]) -> io::Result<()> {
        let end = self.end(buffer.len() as u64)?;
        self.file.read_exact(buffer)?;
        self.pos = end;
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
        self.end(len)?;
        let mut bytes = vec![0; len as usize];
        self.read(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }

    fn skip(&mut self, bytes: u64) -> io::Result<()> {
        let end = self.end(bytes)?;
        match i64::try_from(bytes) {
            Ok(offset) => self.file.seek_relative(offset)?,
            Err(_) => {
                self.file.seek(SeekFrom::Start(end))?;
            }
        }
        self.pos = end;
        Ok(())
    }

    fn skip_array(&mut self) -> io::Result<()> {
        let kind = self.u32()?;
        let count = self.u64()?;
        let width = match kind {
            0 | 1 | 7 => 1,
            2 | 3 => 2,
            4..=6 => 4,
            8 | 10..=12 => 8,
            _ => return Err(invalid("unknown GGUF array element type")),
        };
        let bytes = count.checked_mul(width).ok_or_else(|| invalid("GGUF array length overflow"))?;
        if kind == 8 {
            self.end(bytes)?;
            for _ in 0..count {
                if self.pos >= self.max_bytes && self.pos < self.len {
                    break;
                }
                let len = self.u64()?;
                self.skip(len)?;
            }
        } else {
            self.skip(bytes)?;
        }
        Ok(())
    }

    fn scalar(&mut self, kind: u32) -> io::Result<GgufValue> {
        use GgufValue::*;
        Ok(match kind {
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
            _ => return Err(invalid("unknown GGUF metadata type")),
        })
    }

    fn header(&mut self, mut stop_at: impl FnMut(&str) -> bool) -> io::Result<GgufHeader> {
        if self.bytes()? != MAGIC {
            return Err(invalid("invalid GGUF magic"));
        }
        if !matches!(self.u32()?, 2 | 3) {
            return Err(invalid("unsupported GGUF version"));
        }
        self.u64()?; // Tensor count.
        let count = self.u64()?;
        let mut entries = Vec::new();
        let mut indices = HashMap::new();
        for _ in 0..count {
            if self.pos >= self.max_bytes && self.pos < self.len {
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
            let value = self.scalar(kind)?;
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

/// Walks directories in JavaScript's name order without following directory symlinks.
fn walk(
    root: &Path,
    depth: usize,
    skip: impl Fn(&str, bool) -> bool,
    mut visit: impl FnMut(DirEntry, fs::FileType),
) {
    fn entries(path: &Path) -> std::vec::IntoIter<(Vec<u16>, DirEntry)> {
        let mut entries: Vec<(Vec<u16>, DirEntry)> = fs::read_dir(path).into_iter().flatten().flatten()
            .map(|entry| (entry.file_name().to_string_lossy().encode_utf16().collect(), entry))
            .collect();
        entries.sort_unstable_by(|(left, _), (right, _)| left.cmp(right));
        entries.into_iter()
    }

    let mut stack = vec![entries(root)];
    while let Some(directory) = stack.last_mut() {
        let Some((_, entry)) = directory.next() else {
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
    walk(root.as_ref(), depth, |name, dir| dir && name.starts_with('.'), |entry, kind| {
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
    let appdata = env("APPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData/Roaming"));
    let local = env("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(|| home.join("AppData/Local"));
    let hf = env("HF_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".cache/huggingface"));
    let ollama = env("OLLAMA_MODELS").map(PathBuf::from).unwrap_or_else(|| home.join(".ollama/models"));
    let mac = home.join("Library/Application Support");
    [
        (home.join(".lmstudio/models"), "LM Studio"),
        (home.join(".cache/lm-studio/models"), "LM Studio"),
        (home.join(".lmstudio/.internal/bundled-models"), "LM Studio"),
        (ollama, "Ollama"),
        (hf.join("hub"), "Hugging Face"),
        (home.join("jan/models"), "Jan"),
        (appdata.join("Jan/data/models"), "Jan"),
        (local.join("nomic.ai/GPT4All"), "GPT4All"),
        (mac.join("nomic.ai/GPT4All"), "GPT4All"),
        (appdata.join("anythingllm-desktop/storage/models"), "AnythingLLM"),
        (mac.join("anythingllm-desktop/storage/models"), "AnythingLLM"),
        (home.join("ComfyUI/models"), "ComfyUI"),
        (home.join("Documents/ComfyUI/models"), "ComfyUI"),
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
    walk(manifests, usize::MAX, |_, _| false, |entry, _| {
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
    walk(&folder.folder, depth, |name, _| SKIP.contains(&name), |entry, kind| {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            static NEXT: AtomicU64 = AtomicU64::new(0);
            let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target");
            fs::create_dir_all(&root).unwrap();
            loop {
                let id = NEXT.fetch_add(1, Ordering::Relaxed);
                let path = root.join(format!("gguf-test-{}-{id}", std::process::id()));
                match fs::create_dir(&path) {
                    Ok(()) => return Self(path),
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(error) => panic!("{error}"),
                }
            }
        }

        fn write(&self, name: &str, data: &[u8]) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, data).unwrap();
            path
        }

        fn weight(&self, name: &str, size: u64) -> PathBuf {
            let path = self.write(name, &MAGIC);
            File::options().write(true).open(&path).unwrap().set_len(size).unwrap();
            path
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn header(count: u64) -> Vec<u8> {
        let mut bytes = MAGIC.to_vec();
        bytes.extend(3u32.to_le_bytes());
        bytes.extend(0u64.to_le_bytes()); // Tensor count.
        bytes.extend(count.to_le_bytes());
        bytes
    }

    fn string(bytes: &mut Vec<u8>, text: &str) {
        bytes.extend((text.len() as u64).to_le_bytes());
        bytes.extend(text.as_bytes());
    }

    fn field(bytes: &mut Vec<u8>, key: &str, kind: u32, data: &[u8]) {
        string(bytes, key);
        bytes.extend(kind.to_le_bytes());
        bytes.extend(data);
    }

    #[test]
    fn metadata_matches_typescript_scalars_and_ignores_arrays() {
        let fixture = Fixture::new();
        let mut bytes = header(16);
        let fields: [(&str, u32, &[u8], GgufValue); 11] = [
            ("u8", 0, &[250], GgufValue::Number(250.0)),
            ("i8", 1, &[255], GgufValue::Number(-1.0)),
            ("u16", 2, &500u16.to_le_bytes(), GgufValue::Number(500.0)),
            ("i16", 3, &(-500i16).to_le_bytes(), GgufValue::Number(-500.0)),
            ("model.expert_count", 4, &8u32.to_le_bytes(), GgufValue::Number(8.0)),
            ("model.expert_used_count", 5, &2i32.to_le_bytes(), GgufValue::Number(2.0)),
            ("f32", 6, &1.5f32.to_le_bytes(), GgufValue::Number(1.5)),
            ("bool", 7, &[2], GgufValue::Bool(true)),
            ("u64", 10, &u64::MAX.to_le_bytes(), GgufValue::U64(u64::MAX)),
            ("i64", 11, &i64::MIN.to_le_bytes(), GgufValue::I64(i64::MIN)),
            ("f64", 12, &(-1.5f64).to_le_bytes(), GgufValue::Number(-1.5)),
        ];
        let mut expected = Vec::new();
        for (key, kind, data, value) in fields {
            field(&mut bytes, key, kind, data);
            expected.push((key.to_owned(), value));
        }
        let mut text = Vec::new();
        string(&mut text, "מודל");
        field(&mut bytes, "general.name", 8, &text);
        expected.push(("general.name".into(), GgufValue::String("מודל".into())));
        field(&mut bytes, "model.nextn_predict_layers", 4, &2u32.to_le_bytes());
        expected.push(("model.nextn_predict_layers".into(), GgufValue::Number(2.0)));
        let settings_end = bytes.len() as u64;
        let mut array = 8u32.to_le_bytes().to_vec();
        array.extend(2u64.to_le_bytes());
        string(&mut array, "");
        string(&mut array, "a token");
        field(&mut bytes, "tokenizer.tokens", 9, &array);
        let mut array = 2u32.to_le_bytes().to_vec();
        array.extend(2u64.to_le_bytes());
        array.extend([1, 0, 2, 0]);
        field(&mut bytes, "tokenizer.ids", 9, &array);
        field(&mut bytes, "u8", 0, &[42]);

        let path = fixture.write("fixture.GGUF", &bytes);
        assert_eq!(read_gguf_header_with(&path, settings_end, |_| false).unwrap(), expected);
        assert_eq!(read_gguf_header_with(&path, DEFAULT_HEADER_BYTES, |key| key.starts_with("tokenizer.")).unwrap(), expected);
        expected[0].1 = GgufValue::Number(42.0);
        assert_eq!(read_gguf_header(&path).unwrap(), expected);
        assert_eq!(mtp_layers(&path), 2.0);
        assert_eq!(active_fraction_from(&expected), Some(0.3));
        assert_eq!(active_fraction_of(&path), Some(0.3));
    }

    #[test]
    fn malformed_and_truncated_headers_fail_even_at_the_last_array() {
        let fixture = Fixture::new();
        let mut bytes = header(2);
        field(&mut bytes, "number", 4, &23u32.to_le_bytes());
        let mut array = 0u32.to_le_bytes().to_vec();
        array.extend(3u64.to_le_bytes());
        array.extend([1, 2, 3]);
        field(&mut bytes, "array", 9, &array);
        assert!(read_gguf_header(fixture.write("full.gguf", &bytes)).is_ok());
        for len in 0..bytes.len() {
            let path = fixture.write("short.gguf", &bytes[..len]);
            assert!(read_gguf_header(path).is_err(), "accepted {len} bytes");
        }
        let mut bad = header(1);
        let mut array = 12u32.to_le_bytes().to_vec();
        array.extend(u64::MAX.to_le_bytes());
        field(&mut bad, "array", 9, &array);
        assert!(read_gguf_header(fixture.write("overflow.gguf", &bad)).is_err());
        let mut bad = header(1);
        bad.extend(u64::MAX.to_le_bytes());
        assert!(read_gguf_header(fixture.write("long.gguf", &bad)).is_err());
        let mut bad = header(1);
        let mut array = 8u32.to_le_bytes().to_vec();
        array.extend(1u64.to_le_bytes());
        array.extend(4u64.to_le_bytes());
        array.extend(b"abc");
        field(&mut bad, "array", 9, &array);
        assert!(read_gguf_header(fixture.write("short-string-array.gguf", &bad)).is_err());
        let mut bad = header(1);
        field(&mut bad, "unknown", 13, &[]);
        assert!(read_gguf_header(fixture.write("unknown.gguf", &bad)).is_err());
        assert!(read_gguf_header(fixture.write("wrong-magic.gguf", b"fake")).is_err());
    }

    #[test]
    fn folder_scans_keep_their_different_depth_and_filter_rules() {
        let fixture = Fixture::new();
        let nested = fixture.weight("a/x.GGUF", MIN_MODEL_BYTES);
        let hidden = fixture.weight(".hidden/y.gguf", MIN_MODEL_BYTES);
        let summary = fixture.weight("summary.safetensors", MIN_MODEL_BYTES + 1);
        let other = fixture.weight("weights.ONNX", MIN_MODEL_BYTES);
        let tiny = fixture.write("tiny.gguf", b"tiny");
        fixture.weight("a/b/mmproj.gguf", MIN_MODEL_BYTES);
        fixture.weight("node_modules/ignored.gguf", MIN_MODEL_BYTES);
        fixture.weight("incomplete.gguf.part", MIN_MODEL_BYTES);
        assert_eq!(list_gguf_files(&fixture.0, 0), [tiny.clone()]);
        assert_eq!(list_gguf_files(&fixture.0, 1), [nested.clone(), fixture.0.join("node_modules/ignored.gguf"), tiny]);
        let folder = ModelFolder { folder: fixture.0.clone(), source: "Folder".into() };
        let models = scan_folder(&folder, DEFAULT_MODEL_DEPTH);
        assert_eq!(models.iter().map(|model| (&model.path, model.format)).collect::<Vec<_>>(), [
            (&hidden, ModelFormat::Gguf), (&nested, ModelFormat::Gguf),
            (&summary, ModelFormat::Safetensors), (&other, ModelFormat::Other),
        ]);
        assert_eq!(models[2].size, MIN_MODEL_BYTES + 1);
        assert_eq!(models[2].source, "Folder");
        assert_eq!(models[2].folder, fixture.0);
        assert!(inside_any(&nested, std::slice::from_ref(&fixture.0)));
        assert!(!inside_any(&fixture.0, std::slice::from_ref(&fixture.0)));
        let repeated = ModelFolder { folder: fixture.0.join("a/.."), source: "Repeated".into() };
        assert_eq!(scan_computer(&[folder.clone(), repeated], &fixture.0, |_| None), [(folder, models)]);
    }

    #[test]
    fn app_names_blob_sizes_and_model_selection_match() {
        let fixture = Fixture::new();
        let hf = ModelFolder { folder: fixture.0.join("hub"), source: "Hugging Face".into() };
        let qwen = fixture.weight("hub/models--Example--Qwen3-Embedding-GGUF/snapshots/id/sub/Qwen3-Embedding-Q4_K_M.gguf", MIN_MODEL_BYTES + 1);
        fixture.weight("hub/models--Example--Nomic/snapshots/id/nomic-embed.gguf", MIN_MODEL_BYTES);
        let models = scan_folder(&hf, DEFAULT_MODEL_DEPTH);
        assert_eq!(pick_embedding(&models).unwrap().path, qwen);
        let recommended = match_recommended(&models, "Example/Qwen3-Embedding-GGUF", r"q4_k_m\.gguf$").unwrap().unwrap();
        assert_eq!(recommended.name, "Example/Qwen3-Embedding-GGUF · sub/Qwen3-Embedding-Q4_K_M.gguf");

        let blob = fixture.write("ollama/blobs/sha256-example", b"GGUFextra");
        let manifest = br#"{"layers":[{"mediaType":"config","digest":"ignored"},{"digest":"sha256:example","mediaType":"application/vnd.ollama.image.model","size":100}]}"#;
        fixture.write("ollama/manifests/registry/library/demo/latest", manifest);
        fixture.write("ollama/manifests/registry/team/demo/large", manifest);
        fixture.write("ollama/manifests/registry/library/demo/broken", b"{error");
        fixture.weight("ollama/fallback.gguf", MIN_MODEL_BYTES);
        let ollama = ModelFolder { folder: fixture.0.join("ollama"), source: "Custom".into() };
        let models = scan_folder(&ollama, 0);
        assert_eq!(models.iter().map(|model| model.name.as_str()).collect::<Vec<_>>(), ["demo:latest", "team/demo:large"]);
        assert_eq!(models[0], FoundModel {
            path: blob.clone(), name: "demo:latest".into(), size: 9,
            source: "Custom".into(), folder: ollama.folder, format: ModelFormat::Gguf,
        });
        assert!(looks_like_gguf(blob));
        assert!(!looks_like_gguf(fixture.write("not-a-blob", b"GGU")));
        let known = known_model_folders(&fixture.0, |key| (key == "HF_HOME").then(|| fixture.0.clone().into_os_string()));
        assert_eq!(known[4], hf);
    }
}
