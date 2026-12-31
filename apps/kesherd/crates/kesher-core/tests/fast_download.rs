use kesher_base::json::Value;
use kesher_core::fast_download::*;
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll, Waker};

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn array(value: &Value) -> &[Value] {
    match value {
        Value::Arr(items) => items,
        _ => &[],
    }
}

fn string(value: &Value) -> &str {
    value.as_str().expect("fixture string")
}

fn string_number(value: &Value) -> &str {
    match value {
        Value::Num(number) => number,
        _ => panic!("expected a fixture integer"),
    }
}

fn uint(value: &Value) -> u64 {
    string_number(value).parse().expect("unsigned fixture integer")
}

fn num(n: impl ToString) -> Value {
    Value::Num(n.to_string())
}

fn obj(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(key, value)| ((*key).into(), value.clone())).collect())
}

fn texts(items: impl IntoIterator<Item = String>) -> Value {
    Value::Arr(items.into_iter().map(Value::text).collect())
}

fn optional_text(text: Option<&str>) -> Value {
    text.map_or(Value::Null, Value::text)
}

struct Body {
    chunks: std::vec::IntoIter<Vec<u8>>,
    drop_connection: bool,
}

impl DownloadBody for Body {
    async fn next_chunk(&mut self) -> Result<Option<Vec<u8>>, TransferError> {
        let next = self.chunks.next();
        if next.is_none() && self.drop_connection {
            return Err(TransferError::Failed("connection dropped".into()));
        }
        Ok(next)
    }

    fn stalled(&self) -> bool { false }
}

#[derive(Default)]
struct Output {
    writes: RefCell<Vec<(u64, usize)>>,
    effects: RefCell<Vec<String>>,
}

impl DownloadFile for &Output {
    async fn write_at(&self, position: u64, bytes: &[u8]) -> Result<(), String> {
        assert!(bytes.iter().all(|byte| *byte == 0xA5));
        self.writes.borrow_mut().push((position, bytes.len()));
        Ok(())
    }

    async fn close(&self) -> Result<(), String> {
        self.effects.borrow_mut().push("close".into());
        Ok(())
    }

    async fn remove(&self) -> Result<(), String> {
        self.effects.borrow_mut().push("rm installer true".into());
        Ok(())
    }
}

struct Downloader<'a> {
    input: &'a Value,
    output: Output,
    requests: RefCell<Vec<String>>,
    counts: RefCell<BTreeMap<String, usize>>,
    waits: RefCell<Vec<Value>>,
    logs: RefCell<Vec<String>>,
    progress: RefCell<Vec<Value>>,
}

impl Downloader<'_> {
    fn check(request: &Request<'_>) {
        assert_eq!(request.url, "https://example.invalid/file");
        assert_eq!(request.headers[0], ("x-demo".into(), "example".into()));
        assert!(request.signal.is_some());
    }
}

impl<'a> DownloadIo for &'a Downloader<'_> {
    type Body = Body;
    type File = &'a Output;

    async fn head_length(&self, request: Request<'_>) -> Result<Option<String>, String> {
        Downloader::check(&request);
        self.requests.borrow_mut().push("HEAD".into());
        field(self.input, "head").as_str().map(|v| Some(v.into())).ok_or_else(|| "offline".into())
    }

    async fn get(&self, request: Request<'_>, stall_ms: u64) -> Result<Response<Body>, TransferError> {
        Downloader::check(&request);
        assert_eq!(stall_ms, 1500);
        let range = request.headers.iter().find(|(name, _)| name == "range").map_or("", |(_, value)| value);
        self.requests.borrow_mut().push(format!("GET {range}"));
        let index = {
            let mut counts = self.counts.borrow_mut();
            let count = counts.entry(range.into()).or_default();
            *count += 1;
            *count - 1
        };
        let reply = array(field(field(self.input, "replies"), range)).get(index)
            .unwrap_or_else(|| field(self.input, "fallback"));
        let reply = array(reply);
        assert!(!reply.is_empty(), "unexpected request for {range}");
        let end = reply.get(2).and_then(Value::as_str);
        match end {
            Some("stall") => return Err(TransferError::Stalled),
            Some("stop") => {
                request.signal.unwrap().store(true, Ordering::Relaxed);
                return Err(TransferError::Failed("aborted".into()));
            }
            _ => {}
        }
        let body = reply.get(1).map(|chunks| Body {
            chunks: array(chunks).iter().map(|v| vec![0xA5; uint(v) as usize]).collect::<Vec<_>>().into_iter(),
            drop_connection: end == Some("drop"),
        });
        Ok(Response { status: uint(&reply[0]) as u16, body })
    }

    async fn open_truncated(&self, path: &Path) -> Result<Self::File, String> {
        self.output.effects.borrow_mut().push(format!("open {} w", path.display()));
        Ok(&self.output)
    }

    async fn sleep_ms(&self, milliseconds: u64) {
        self.waits.borrow_mut().push(num(milliseconds));
        // A pending sleep lets the other parts run before this part retries.
        let mut yielded = false;
        std::future::poll_fn(|cx| {
            if yielded {
                Poll::Ready(())
            } else {
                yielded = true;
                cx.waker().wake_by_ref();
                Poll::Pending
            }
        }).await;
    }

    fn now_ms(&self) -> u64 { 1000 }

    fn log(&self, line: &str) { self.logs.borrow_mut().push(line.into()); }

    fn progress(&self, received: u64, total: f64, bps: f64) {
        self.progress.borrow_mut().push(Value::Arr(vec![num(received), Value::number(total), Value::number(bps)]));
    }
}

fn download(input: &Value) -> Value {
    let fake = Downloader {
        input,
        output: Output::default(),
        requests: RefCell::default(),
        counts: RefCell::default(),
        waits: RefCell::default(),
        logs: RefCell::default(),
        progress: RefCell::default(),
    };
    let signal = AtomicBool::new(false);
    let result = {
        let io = &fake;
        let headers = [("x-demo".into(), "example".into())];
        let mut future = std::pin::pin!(fast_download(&io, "https://example.invalid/file", Path::new("installer"), DownloadOptions {
            size: field(input, "size").as_f64().expect("byte count"),
            parts: input.get("parts").map(|v| uint(v) as u8),
            stall_ms: Some(1500),
            headers: &headers,
            signal: Some(&signal),
        }));
        loop {
            if let Poll::Ready(result) = future.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
                break result;
            }
        }
    };
    let mut requests = fake.requests.into_inner();
    requests.sort();
    let mut writes = fake.output.writes.into_inner();
    writes.sort_by_key(|(position, _)| *position);
    obj(&[
        ("requests", texts(requests)),
        ("writes", Value::Arr(writes.into_iter().map(|(pos, len)| Value::Arr(vec![num(pos), num(len)])).collect())),
        ("logs", texts(fake.logs.into_inner())),
        ("waits", Value::Arr(fake.waits.into_inner())),
        ("effects", texts(fake.output.effects.into_inner())),
        ("progress", Value::Arr(fake.progress.into_inner())),
        ("error", optional_text(result.err().as_deref())),
    ])
}

struct Mover<'a> {
    input: &'a Value,
    cwd: PathBuf,
    nodes: Vec<(String, Value)>,
    effects: Vec<String>,
}

fn slashes(path: &Path) -> String {
    path.to_str().expect("fixture path").replace('\\', "/")
}

impl Mover<'_> {
    fn label(&self, root: &Path, relative: &Path) -> String {
        let path = root.join(relative);
        slashes(path.strip_prefix(&self.cwd).expect("fake root"))
    }

    fn set(&mut self, key: String, size: u64) {
        self.remove(&key);
        self.nodes.push((key, num(size)));
    }

    fn remove(&mut self, key: &str) {
        self.nodes.retain(|(name, _)| name != key);
    }
}

impl MoveIo for Mover<'_> {
    fn read_dir(&mut self, root: &Path, relative: &Path) -> Result<Vec<Entry>, MoveError> {
        let key = self.label(root, relative);
        if !self.nodes.iter().any(|(name, kind)| name == &key && kind.as_str() == Some("dir")) {
            return Err(MoveError::Other("missing directory".into()));
        }
        let prefix = format!("{key}/");
        Ok(self.nodes.iter().filter_map(|(path, kind)| {
            let name = path.strip_prefix(&prefix)?;
            if name.contains('/') { return None; }
            let kind = match kind {
                Value::Num(_) => EntryKind::File,
                Value::Str(kind) if kind == "dir" => EntryKind::Directory,
                _ => EntryKind::Other,
            };
            Some(Entry { name: name.into(), kind })
        }).collect())
    }

    fn size(&mut self, root: &Path, relative: &Path) -> Result<u64, MoveError> {
        let key = self.label(root, relative);
        if field(self.input, "statError").as_str() == Some(&key) {
            return Err(MoveError::Other("no stat".into()));
        }
        if let Some((_, value @ Value::Num(_))) = self.nodes.iter().find(|(name, _)| name == &key) {
            return Ok(uint(value));
        }
        Err(MoveError::Other("no stat".into()))
    }

    fn mkdir_all(&mut self, root: &Path, relative: &Path) -> Result<(), MoveError> {
        self.effects.push(format!("mkdir {} true", self.label(root, relative)));
        if field(self.input, "mkdirError") == &Value::Bool(true) {
            return Err(MoveError::Other("mkdir failed".into()));
        }
        Ok(())
    }

    fn rename(&mut self, from: &Path, to: &Path, relative: &Path) -> Result<(), MoveError> {
        let source = self.label(from, relative);
        let target = self.label(to, relative);
        self.effects.push(format!("rename {source} {target}"));
        match field(field(self.input, "rename"), &source).as_str() {
            Some("EXDEV") => return Err(MoveError::CrossDevice),
            Some(error) => return Err(MoveError::Other(error.into())),
            None => {}
        }
        let size = self.size(from, relative)?;
        self.set(target, size);
        self.remove(&source);
        Ok(())
    }

    fn copy(&mut self, from: &Path, to: &Path, relative: &Path) -> Result<(), MoveError> {
        let target = self.label(to, relative);
        self.effects.push(format!("copy {} {target}", self.label(from, relative)));
        let size = match self.input.get("copySize") {
            Some(size) => uint(size),
            None => self.size(from, relative)?,
        };
        self.set(target, size);
        Ok(())
    }

    fn unlink(&mut self, root: &Path, relative: &Path) -> Result<(), MoveError> {
        let key = self.label(root, relative);
        self.effects.push(format!("unlink {key}"));
        self.remove(&key);
        Ok(())
    }

    fn remove_if_present(&mut self, root: &Path, relative: &Path) -> Result<(), MoveError> {
        let key = self.label(root, relative);
        self.effects.push(format!("rm {key} true"));
        self.remove(&key);
        Ok(())
    }

    fn now_ms(&self) -> u64 { 1234 }
}

fn move_case(input: &Value) -> Value {
    let cwd = if cfg!(windows) { PathBuf::from(r"X:\fake") } else { PathBuf::from("/fake") };
    let from = cwd.join(field(input, "from").as_str().unwrap_or("old"));
    let to = cwd.join(field(input, "to").as_str().unwrap_or("new"));
    let label = |path: &Path| slashes(path.strip_prefix(&cwd).expect("path in fake"));
    let status = |status: MoveStatus| obj(&[
        ("running", Value::Bool(status.running)),
        ("from", status.from.as_deref().map_or(Value::Null, |path| Value::text(label(path)))),
        ("to", status.to.as_deref().map_or(Value::Null, |path| Value::text(label(path)))),
        ("files", num(status.files)), ("done", num(status.done)),
        ("bytes", num(status.bytes)), ("bytesDone", num(status.bytes_done)),
        ("kept", texts(status.kept.iter().map(|path| slashes(path)))),
        ("error", optional_text(status.error.as_deref())),
        ("finishedAt", status.finished_at.map_or(Value::Null, num)),
    ]);
    let failure = |error: StartError| obj(&[
        ("message", Value::text(error.message)),
        ("statusCode", num(error.status_code)),
    ]);
    let mut fake = Mover {
        input,
        cwd: cwd.clone(),
        nodes: array(field(input, "nodes")).iter().map(|item| {
            let pair = array(item);
            (string(&pair[0]).into(), pair[1].clone())
        }).collect(),
        effects: Vec::new(),
    };
    let list = match files_under(&mut fake, &from) {
        Ok(files) => Value::Arr(files.into_iter().map(|file| {
            Value::Arr(vec![Value::text(label(&file.path)), num(file.size)])
        }).collect()),
        Err(MoveError::Other(message)) => obj(&[("message", Value::text(message)), ("statusCode", Value::Null)]),
        Err(MoveError::CrossDevice) => panic!("unexpected directory error"),
    };
    let mut mover = ModelsMove::default();
    let initial = status(mover.status());
    let mut conflict = Value::Null;
    let started = match mover.start(&cwd, &from, &to) {
        Ok(started) => {
            conflict = failure(mover.start(&cwd, &from, &to).unwrap_err());
            if field(input, "cancel") == &Value::Bool(true) { mover.cancel(); }
            mover.idle(&mut fake);
            status(started)
        }
        Err(error) => failure(error),
    };
    fake.nodes.sort_by(|a, b| a.0.cmp(&b.0));
    let remaining = fake.nodes.into_iter().filter_map(|(path, size)| {
        matches!(size, Value::Num(_)).then(|| Value::Arr(vec![Value::text(path), size]))
    }).collect();
    obj(&[
        ("list", list), ("initial", initial), ("started", started), ("conflict", conflict),
        ("status", status(mover.status())), ("effects", texts(fake.effects)),
        ("remaining", Value::Arr(remaining)),
    ])
}

#[test]
fn matches_typescript() {
    for (index, line) in include_str!("fixtures/fast_download.jsonl").lines().enumerate() {
        let case = Value::parse(line).expect("fixture JSON");
        let input = field(&case, "in");
        let output = match string(field(&case, "fn")) {
            "redact" => Value::text(redact(string(input))),
            "download" => download(input),
            "move" => move_case(input),
            name => panic!("unknown fixture operation: {name}"),
        };
        assert_eq!(output.write(), field(&case, "out").write(), "fixture line {}", index + 1);
    }
}

#[test]
fn move_skips_entries_that_could_escape_its_source() {
    let input = Value::parse(r#"{"nodes":[["old","dir"],["old/..",1],["old/normal",2]]}"#).unwrap();
    let result = move_case(&input);
    assert_eq!(
        field(&result, "effects").write(),
        r#"["mkdir new true","rename old/normal new/normal"]"#
    );
}
