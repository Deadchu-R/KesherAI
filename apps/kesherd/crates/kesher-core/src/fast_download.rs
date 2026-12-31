//! Range downloads and model-folder moves, with effects supplied by the caller.

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js;
use kesher_base::json::Value;
use std::cell::{Cell, RefCell};
use std::future::{Future, poll_fn};
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::sync::LazyLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::Poll;

const SPACE: &str = r"\x09-\x0D\x20\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";
static REDACTIONS: LazyLock<[(RegexMatcher, &str); 4]> = LazyLock::new(|| {
    [
        (js::pattern(&format!(r#"([?&](?:(?-u:token|key|access_token|code|sig|signature))=)[^&{SPACE}"]+"#), true), "$1…"),
        (js::pattern(&format!(r"{{B}}((?-u:Bearer|token))[{SPACE}]+(?-u:[\w.~+/-]{{8,}})"), true), "$1 …"),
        (js::pattern(r"{B}(kd_|kai-|ghp_|github_pat_|sk-)(?-u:[\w-]{6,})", false), "$1…"),
        (js::pattern(&format!(r"://[^/@{SPACE}]+:[^/@{SPACE}]+@"), false), "://…@"),
    ]
});

/// Removes secrets from a log line using the same ordered global replacements as TypeScript.
pub fn redact(line: &str) -> String {
    let mut line = line.as_bytes().to_vec();
    for (pattern, replacement) in REDACTIONS.iter() {
        let mut out = Vec::new();
        pattern
            .replace_with_captures(&line, &mut pattern.new_captures().expect("captures"), &mut out, |captures, out| {
                if let Some(suffix) = replacement.strip_prefix("$1") {
                    let prefix = captures.get(1).expect("prefix");
                    out.extend_from_slice(&line[prefix.start()..prefix.end()]);
                    out.extend_from_slice(suffix.as_bytes());
                } else {
                    out.extend_from_slice(replacement.as_bytes());
                }
                true
            })
            .expect("fixed replacement");
        line = out;
    }
    String::from_utf8(line).expect("redaction preserves UTF-8")
}

const MIB: u64 = 1024 * 1024;
static BUSY: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"answered 5(?-u:\d\d)", false));
static NO_RESUME: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern("does not resume", false));

#[derive(Default)]
pub struct DownloadOptions<'a> {
    pub size: f64,
    pub parts: Option<u8>,
    pub stall_ms: Option<u64>,
    pub headers: &'a [(String, String)],
    pub signal: Option<&'a AtomicBool>,
}

impl DownloadOptions<'_> {
    fn stopped(&self) -> bool {
        self.signal.is_some_and(|signal| signal.load(Ordering::Relaxed))
    }
}

pub struct Request<'a> {
    pub url: &'a str,
    pub headers: Vec<(String, String)>,
    pub signal: Option<&'a AtomicBool>,
}

#[derive(Debug)]
pub enum TransferError {
    Stalled,
    Failed(String),
}

/// A GET attempt. The adapter starts the stall timer before GET and resets it on each chunk.
/// It observes the request's cancellation signal and disarms the timer when the body is dropped.
#[allow(async_fn_in_trait)]
pub trait DownloadBody {
    async fn next_chunk(&mut self) -> Result<Option<Vec<u8>>, TransferError>;

    /// Whether the stall timer expired, including while a positioned write was pending.
    fn stalled(&self) -> bool;
}

pub struct Response<B> {
    pub status: u16,
    pub body: Option<B>,
}

/// Positioned writes to a single opened output. Removal is scoped to that exact file.
#[allow(async_fn_in_trait)]
pub trait DownloadFile {
    async fn write_at(&self, position: u64, bytes: &[u8]) -> Result<(), String>;
    async fn close(&self) -> Result<(), String>;
    async fn remove(&self) -> Result<(), String>;
}

#[allow(async_fn_in_trait)]
pub trait DownloadIo {
    type Body: DownloadBody;
    type File: DownloadFile;

    async fn head_length(&self, request: Request<'_>) -> Result<Option<String>, String>;
    async fn get(&self, request: Request<'_>, stall_ms: u64) -> Result<Response<Self::Body>, TransferError>;
    async fn open_truncated(&self, path: &Path) -> Result<Self::File, String>;
    async fn sleep_ms(&self, milliseconds: u64);
    fn now_ms(&self) -> u64;
    fn log(&self, line: &str);
    fn progress(&self, received: u64, total: f64, bytes_per_second: f64);
}

struct Download<'a, I: DownloadIo> {
    io: &'a I,
    file: I::File,
    url: &'a str,
    options: DownloadOptions<'a>,
    size: f64,
    stall_ms: u64,
    got: RefCell<Vec<u64>>,
    started: u64,
    last_shown: Cell<u64>,
}

fn request<'a>(url: &'a str, options: &DownloadOptions<'a>, range: Option<(u64, f64)>) -> Request<'a> {
    let mut headers = options.headers.to_vec();
    if let Some((from, to)) = range {
        let range = format!("bytes={from}-{}", Value::number(to).write());
        if let Some((_, value)) = headers.iter_mut().find(|(name, _)| name == "range") {
            *value = range;
        } else {
            headers.push(("range".into(), range));
        }
    }
    Request { url, headers, signal: options.signal }
}

/// Downloads into the supplied file, resuming each part from its last written byte.
pub async fn fast_download<I: DownloadIo>(
    io: &I,
    url: &str,
    path: &Path,
    options: DownloadOptions<'_>,
) -> Result<(), String> {
    let size = if options.size > 0.0 {
        options.size
    } else {
        io.head_length(request(url, &options, None))
            .await
            .ok()
            .flatten()
            .and_then(|length| content_length(&length))
            .unwrap_or_default()
    };
    if size <= 0.0 || size > 9_007_199_254_740_991.0 {
        return Err("Could not tell the size of the download.".into());
    }
    let parts = if size > (8 * MIB) as f64 { options.parts.unwrap_or(4).clamp(1, 8) } else { 1 };
    let download = Download {
        io,
        file: io.open_truncated(path).await?,
        url,
        stall_ms: options.stall_ms.unwrap_or(30_000),
        options,
        size,
        got: RefCell::new(vec![0; usize::from(parts)]),
        started: io.now_ms(),
        last_shown: Cell::new(0),
    };
    let span = (size / f64::from(parts)).ceil() as u64;
    let mut workers: Vec<_> = (0..parts)
        .map(|i| Some(Box::pin(download.part(usize::from(i), span, parts > 1))))
        .collect();
    let result = poll_fn(|cx| {
        for worker in &mut workers {
            if let Some(future) = worker {
                match Pin::new(future).poll(cx) {
                    Poll::Ready(Ok(())) => *worker = None,
                    Poll::Ready(Err(error)) => return Poll::Ready(Err(error)),
                    Poll::Pending => {}
                }
            }
        }
        if workers.iter().all(Option::is_none) { Poll::Ready(Ok(())) } else { Poll::Pending }
    }).await;
    drop(workers);
    let total = download.total();
    let result = result.and_then(|()| {
        if total as f64 != size {
            let expected = Value::number(size).write();
            return Err(format!("The download is {total} bytes, not {expected}."));
        }
        download.report();
        Ok(())
    });
    if let Err(error) = result {
        let _ = download.file.close().await;
        let _ = download.file.remove().await;
        return Err(error);
    }
    download.file.close().await
}

impl<I: DownloadIo> Download<'_, I> {
    fn total(&self) -> u64 {
        self.got.borrow().iter().sum()
    }

    fn report(&self) {
        let total = self.total();
        let now = self.io.now_ms();
        if now.saturating_sub(self.last_shown.get()) < 400 && (total as f64) < self.size {
            return;
        }
        self.last_shown.set(now);
        let seconds = (now.saturating_sub(self.started) as f64 / 1000.0).max(0.001);
        self.io.progress(total, self.size, total as f64 / seconds);
    }

    async fn part(&self, index: usize, span: u64, multipart: bool) -> Result<(), String> {
        let from = index as u64 * span;
        let end = ((from + span) as f64).min(self.size);
        for attempt in 1u32.. {
            let at = from + self.got.borrow()[index];
            if at >= end as u64 {
                return Ok(());
            }
            let error = match self.transfer(index, from, at, end, multipart).await {
                Ok(()) => return Ok(()),
                Err(error) => error,
            };
            if self.options.stopped() {
                return Err("Stopped.".into());
            }
            let why = match error {
                TransferError::Stalled => format!("no data for {} s", rounded(self.stall_ms, 1000)),
                TransferError::Failed(message) => message,
            };
            let busy = BUSY.is_match(why.as_bytes()).expect("fixed pattern");
            if attempt >= if busy { 10 } else { 6 } || NO_RESUME.is_match(why.as_bytes()).expect("fixed pattern") {
                return Err(format!("Part {} failed: {why}.", index + 1));
            }
            let wait = if busy { (2000 << (attempt - 1)).min(30_000) } else { 1000 * u64::from(attempt) };
            let resume = rounded(from + self.got.borrow()[index], MIB);
            self.io.log(&format!(
                "part {}: {why}; trying again from {resume} MB in {} s (attempt {})",
                index + 1, wait / 1000, attempt + 1
            ));
            self.io.sleep_ms(wait).await;
        }
        unreachable!("the attempt count is bounded")
    }

    async fn transfer(&self, index: usize, from: u64, mut pos: u64, end: f64, multipart: bool) -> Result<(), TransferError> {
        let range = (multipart || pos > 0).then_some((pos, end - 1.0));
        let byte_end = end as u64;
        let response = self.io.get(request(self.url, &self.options, range), self.stall_ms).await?;
        let Some(mut body) = response.body.filter(|_| (200..300).contains(&response.status)) else {
            return Err(TransferError::Failed(format!("the server answered {}", response.status)));
        };
        if range.is_some() && response.status != 206 {
            return Err(TransferError::Failed("the server does not resume downloads".into()));
        }
        while let Some(chunk) = body.next_chunk().await? {
            let take = chunk.len().min(usize::try_from(byte_end - pos).unwrap_or(usize::MAX));
            self.file.write_at(pos, &chunk[..take]).await.map_err(|message| {
                if body.stalled() { TransferError::Stalled } else { TransferError::Failed(message) }
            })?;
            pos += take as u64;
            self.got.borrow_mut()[index] = pos - from;
            self.report();
        }
        if pos < byte_end {
            if body.stalled() {
                return Err(TransferError::Stalled);
            }
            return Err(TransferError::Failed("the connection closed early".into()));
        }
        Ok(())
    }
}

fn content_length(length: &str) -> Option<f64> {
    let length = js::trim(length);
    let radix = match length.as_bytes() {
        [b'0', b'x' | b'X', ..] => 16,
        [b'0', b'o' | b'O', ..] => 8,
        [b'0', b'b' | b'B', ..] => 2,
        _ => 10,
    };
    let number = if radix == 10 {
        length.parse::<f64>().ok()?
    } else {
        let digits = &length[2..];
        if digits.starts_with('+') {
            return None;
        }
        u64::from_str_radix(digits, radix).ok()? as f64
    };
    (number > 0.0).then_some(number)
}

fn rounded(value: u64, unit: u64) -> u64 {
    value / unit + u64::from(value % unit >= unit / 2)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EntryKind {
    File,
    Directory,
    Other,
}

pub struct Entry {
    pub name: PathBuf,
    pub kind: EntryKind,
}

#[derive(Debug, PartialEq, Eq)]
pub enum MoveError {
    CrossDevice,
    Other(String),
}

impl MoveError {
    fn message(self) -> String {
        match self {
            Self::CrossDevice => "EXDEV".into(),
            Self::Other(message) => message,
        }
    }
}

/// All operations use a root and a path relative to it. The adapter must reject traversal
/// through symlinks or other redirections outside the root, including during cleanup.
pub trait MoveIo {
    fn read_dir(&mut self, root: &Path, relative: &Path) -> Result<Vec<Entry>, MoveError>;
    fn size(&mut self, root: &Path, relative: &Path) -> Result<u64, MoveError>;
    fn mkdir_all(&mut self, root: &Path, relative: &Path) -> Result<(), MoveError>;
    fn rename(&mut self, from: &Path, to: &Path, relative: &Path) -> Result<(), MoveError>;
    fn copy(&mut self, from: &Path, to: &Path, relative: &Path) -> Result<(), MoveError>;
    fn unlink(&mut self, root: &Path, relative: &Path) -> Result<(), MoveError>;
    fn remove_if_present(&mut self, root: &Path, relative: &Path) -> Result<(), MoveError>;
    fn now_ms(&self) -> u64;
}

#[derive(Debug, PartialEq, Eq)]
pub struct ModelFile {
    pub path: PathBuf,
    pub size: u64,
}

fn walk(io: &mut impl MoveIo, root: &Path, dir: &Path, files: &mut Vec<ModelFile>) -> Result<(), MoveError> {
    for entry in io.read_dir(root, dir).unwrap_or_default() {
        // Directory entries must be single names, even when supplied by a fake.
        let mut parts = entry.name.components();
        if !matches!(parts.next(), Some(Component::Normal(name)) if entry.name.as_os_str() == name) {
            continue;
        }
        let relative = dir.join(entry.name);
        match entry.kind {
            EntryKind::Directory => walk(io, root, &relative, files)?,
            EntryKind::File => files.push(ModelFile { path: root.join(&relative), size: io.size(root, &relative)? }),
            EntryKind::Other => {}
        }
    }
    Ok(())
}

/// Lists files in directory order, descending into subfolders and skipping links.
pub fn files_under(io: &mut impl MoveIo, root: &Path) -> Result<Vec<ModelFile>, MoveError> {
    let mut files = Vec::new();
    walk(io, root, Path::new(""), &mut files)?;
    Ok(files)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MoveStatus {
    pub running: bool,
    pub from: Option<PathBuf>,
    pub to: Option<PathBuf>,
    pub files: usize,
    pub done: usize,
    pub bytes: u64,
    pub bytes_done: u64,
    pub kept: Vec<PathBuf>,
    pub error: Option<String>,
    pub finished_at: Option<u64>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct StartError {
    pub status_code: u16,
    pub message: &'static str,
}

/// A caller-driven move. Start returns the initial status. Poll with `step` for
/// progress between files, or drain the move with `idle`.
#[derive(Default)]
pub struct ModelsMove {
    status: MoveStatus,
    cancelled: bool,
    pending: Option<std::vec::IntoIter<ModelFile>>,
}

impl ModelsMove {
    pub fn status(&self) -> MoveStatus {
        self.status.clone()
    }

    pub fn cancel(&mut self) {
        self.cancelled = true;
    }

    /// Resolves the two folders relative to the supplied absolute working directory.
    pub fn start(&mut self, cwd: &Path, from: &Path, to: &Path) -> Result<MoveStatus, StartError> {
        if self.status.running {
            return Err(StartError { status_code: 409, message: "A move is already running." });
        }
        let from = resolve(cwd, from);
        let to = resolve(cwd, to);
        if from.starts_with(&to) || to.starts_with(&from) {
            return Err(StartError { status_code: 400, message: "The two folders must not be inside each other." });
        }
        self.cancelled = false;
        self.pending = None;
        self.status = MoveStatus { running: true, from: Some(from), to: Some(to), ..MoveStatus::default() };
        Ok(self.status())
    }

    /// Lists the files on the first step and processes at most one on each step.
    pub fn step(&mut self, io: &mut impl MoveIo) {
        if !self.status.running {
            return;
        }
        if let Err(error) = self.advance(io) {
            self.status.error = Some(error.message());
            self.finish(io);
        }
    }

    pub fn idle(&mut self, io: &mut impl MoveIo) {
        while self.status.running {
            self.step(io);
        }
    }

    fn finish(&mut self, io: &impl MoveIo) {
        self.status.running = false;
        self.status.finished_at = Some(io.now_ms());
        self.pending = None;
    }

    fn advance(&mut self, io: &mut impl MoveIo) -> Result<(), MoveError> {
        let from = self.status.from.as_deref().expect("running move has a source");
        let to = self.status.to.as_deref().expect("running move has a destination");
        let pending = match &mut self.pending {
            Some(pending) => pending,
            slot => {
                let files = files_under(io, from)?;
                self.status.files = files.len();
                self.status.bytes = files.iter().map(|file| file.size).sum();
                slot.insert(files.into_iter())
            }
        };
        if self.cancelled || pending.len() == 0 {
            self.finish(io);
            return Ok(());
        }
        let file = pending.next().expect("a pending file");
        let relative = file.path.strip_prefix(from).expect("file is under the source");
        io.mkdir_all(to, relative.parent().expect("relative file has a parent"))?;
        if move_file(io, from, to, relative, file.size).is_err() {
            self.status.kept.push(relative.to_owned());
        }
        self.status.done += 1;
        self.status.bytes_done += file.size;
        if pending.len() == 0 {
            self.finish(io);
        }
        Ok(())
    }
}

fn resolve(cwd: &Path, path: &Path) -> PathBuf {
    let absolute = cwd.join(path);
    let mut resolved = PathBuf::new();
    for part in absolute.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                resolved.pop();
            }
            part => resolved.push(part),
        }
    }
    resolved
}

fn move_file(io: &mut impl MoveIo, from: &Path, to: &Path, relative: &Path, size: u64) -> Result<(), MoveError> {
    if io.size(to, relative).ok() == Some(size) {
        return io.unlink(from, relative);
    }
    match io.rename(from, to, relative) {
        Err(MoveError::CrossDevice) => {}
        result => return result,
    }
    io.copy(from, to, relative)?;
    if io.size(to, relative)? != size {
        io.remove_if_present(to, relative)?;
        return Err(MoveError::Other("The copy is not the same size.".into()));
    }
    io.unlink(from, relative)
}
