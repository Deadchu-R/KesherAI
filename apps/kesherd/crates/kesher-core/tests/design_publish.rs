//! R155: publishing a design to a folder does what the TypeScript does
//! (packages/core/src/design-publish.identity.test.ts writes the fixture; made-up data only). The disk and Drive are fakes.

mod golden;

use std::collections::BTreeMap;

use kesher_core::design_drive_ledger::{Design, Ledger, LedgerFile};
use kesher_core::design_publish::*;
use kesher_core::json::Value;

const ROOT: &str = "/made/root";
const HOME: &str = "/made/home";

#[derive(Clone)]
enum Node {
    Dir,
    File(Vec<u8>, f64),
    Link,
}

/// A disk in memory, with `/` paths.
#[derive(Default)]
struct Fake {
    nodes: BTreeMap<String, Node>,
    random: Vec<&'static str>,
    /// The code `write` and `writable` fail with.
    broken: Option<&'static str>,
    removed: Vec<String>,
}

fn fail(code: &str) -> Failed {
    Failed { status: None, code: code.to_string(), message: code.to_string() }
}

fn up(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

impl Fake {
    fn new() -> Fake {
        let mut fake = Fake::default();
        fake.mkdir_all(ROOT).unwrap();
        fake
    }

    fn is_dir(&self, path: &str) -> bool {
        path.is_empty() || path == "/" || matches!(self.nodes.get(path), Some(Node::Dir))
    }

    fn put(&mut self, path: &str, data: &[u8], mtime: f64) {
        self.nodes.insert(path.to_string(), Node::File(data.to_vec(), mtime));
    }

    /// The files and folders under `dir`, as the identity test lists them.
    fn tree(&self, dir: &str) -> Value {
        let prefix = format!("{dir}/");
        let mut rows: Vec<(Vec<&str>, Value)> = self
            .nodes
            .iter()
            .filter_map(|(path, node)| {
                let rel = path.strip_prefix(&prefix)?;
                let text = match node {
                    Node::Dir => Value::Null,
                    Node::File(data, _) => Value::Str(String::from_utf8_lossy(data).into_owned()),
                    Node::Link => Value::text("<link>"),
                };
                Some((rel.split('/').collect(), Value::Arr(vec![Value::text(rel), text])))
            })
            .collect();
        rows.sort_by(|a, b| a.0.cmp(&b.0));
        Value::Arr(rows.into_iter().map(|r| r.1).collect())
    }
}

impl Disk for Fake {
    fn mkdir_all(&mut self, dir: &str) -> Result<(), Failed> {
        let mut at = String::new();
        for name in dir.split('/').filter(|n| !n.is_empty()) {
            at = format!("{at}/{name}");
            match self.nodes.get(&at) {
                None => {
                    self.nodes.insert(at.clone(), Node::Dir);
                }
                Some(Node::Dir) => {}
                Some(_) => return Err(fail("ENOTDIR")),
            }
        }
        Ok(())
    }

    fn mkdir(&mut self, dir: &str) -> Result<bool, Failed> {
        if self.nodes.contains_key(dir) {
            return Ok(false);
        }
        if !self.is_dir(up(dir)) {
            return Err(fail("ENOENT"));
        }
        self.nodes.insert(dir.to_string(), Node::Dir);
        Ok(true)
    }

    fn is_link(&mut self, path: &str) -> Result<bool, Failed> {
        self.nodes.get(path).map(|n| matches!(n, Node::Link)).ok_or_else(|| fail("ENOENT"))
    }

    fn stat(&mut self, path: &str) -> Option<Stat> {
        if path == "/" {
            return Some(Stat { is_file: false, is_dir: true, mtime_ms: 0.0 });
        }
        match self.nodes.get(path)? {
            Node::File(_, mtime) => Some(Stat { is_file: true, is_dir: false, mtime_ms: *mtime }),
            _ => Some(Stat { is_file: false, is_dir: true, mtime_ms: 0.0 }),
        }
    }

    fn read_dir(&mut self, dir: &str) -> Vec<String> {
        let prefix = format!("{dir}/");
        self.nodes.keys().filter_map(|p| p.strip_prefix(&prefix)).filter(|n| !n.contains('/')).map(str::to_string).collect()
    }

    fn read(&mut self, file: &str) -> Option<Vec<u8>> {
        match self.nodes.get(file)? {
            Node::File(data, _) => Some(data.clone()),
            _ => None,
        }
    }

    fn write(&mut self, file: &str, data: &[u8]) -> Result<(), Failed> {
        if let Some(code) = self.broken {
            return Err(fail(code));
        }
        if !self.is_dir(up(file)) {
            return Err(fail("ENOENT"));
        }
        self.put(file, data, 0.0);
        Ok(())
    }

    fn replace(&mut self, tmp: &str, file: &str) -> Result<(), Failed> {
        let node = self.nodes.remove(tmp).ok_or_else(|| fail("ENOENT"))?;
        self.nodes.insert(file.to_string(), node);
        Ok(())
    }

    fn remove(&mut self, file: &str) -> Result<(), Failed> {
        if matches!(self.nodes.get(file), Some(Node::Dir)) {
            return Err(fail("ERR_FS_EISDIR"));
        }
        self.removed.push(file.to_string());
        self.nodes.remove(file);
        Ok(())
    }

    fn writable(&mut self, _path: &str) -> Result<(), Failed> {
        self.broken.map_or(Ok(()), |code| Err(fail(code)))
    }

    fn random_hex(&mut self, bytes: usize) -> String {
        self.random.pop().map_or_else(|| "0".repeat(bytes * 2), str::to_string)
    }
}

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn members(v: &Value) -> &[(String, Value)] {
    match v {
        Value::Obj(members) => members,
        _ => panic!("an object"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn field<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or_else(|| panic!("no {key}"))
}

fn string(v: &Value) -> String {
    v.as_str().expect("a text").to_string()
}

fn optional(v: &Value, key: &str) -> Vec<Value> {
    v.get(key).map_or_else(Vec::new, |v| items(v).to_vec())
}

fn texts(list: &[Value]) -> Vec<String> {
    list.iter().map(string).collect()
}

fn hide(path: &str) -> String {
    path.replace(ROOT, "<root>").replace(HOME, "<home>")
}

fn refusal(e: Failed) -> Value {
    object(vec![("error", Value::Str(e.message)), ("status", e.status.map_or(Value::Null, |s| Value::number(f64::from(s))))])
}

fn entry(v: &Value) -> Entry {
    Entry {
        id: string(field(v, "id")),
        title: string(field(v, "title")),
        state: string(field(v, "state")),
        html: string(field(v, "html")),
        shots: optional(v, "shots").iter().map(|s| (string(&items(s)[0]), items(s)[1].as_str().map(|d| d.as_bytes().to_vec()))).collect(),
        name: v.get("name").map(string),
        meta: v.get("meta").map_or_else(Vec::new, |m| members(m).to_vec()),
    }
}

fn write(input: &Value) -> Value {
    let pub_dir = format!("{ROOT}/pub");
    let mut disk = Fake::new();
    disk.mkdir_all(&pub_dir).unwrap();
    let seed = field(input, "seed");
    for d in optional(seed, "dirs") {
        disk.mkdir_all(&format!("{pub_dir}/{}", string(&d))).unwrap();
    }
    for f in optional(seed, "files") {
        disk.put(&format!("{pub_dir}/{}", string(&items(&f)[0])), string(&items(&f)[1]).as_bytes(), 0.0);
    }
    for l in optional(seed, "links") {
        disk.nodes.insert(format!("{pub_dir}/{}", string(&items(&l)[0])), Node::Link);
    }
    let now = 1_796_378_400_123.0;
    let results: Vec<Value> = items(field(input, "entries"))
        .iter()
        .map(|given| match write_board_folder(&mut disk, &pub_dir, &entry(given), now, false) {
            Ok(mut done) => {
                done.path = hide(&done.path);
                done.to_value()
            }
            Err(e) => refusal(e),
        })
        .collect();
    let tree = if field(input, "tree") == &Value::Bool(true) { disk.tree(&pub_dir) } else { Value::Null };
    object(vec![("results", Value::Arr(results)), ("tree", tree)])
}

fn intake(input: &Value) -> (Fake, Vec<String>) {
    let mut disk = Fake::new();
    for d in ["one", "two"] {
        disk.mkdir_all(&format!("{ROOT}/{d}")).unwrap();
    }
    for d in items(field(input, "folders")) {
        disk.mkdir_all(&format!("{ROOT}/{}", string(d))).unwrap();
    }
    for f in items(field(input, "files")) {
        let f = items(f);
        disk.put(&format!("{ROOT}/{}", string(&f[0])), string(&f[1]).as_bytes(), f[2].as_f64().unwrap() * 1000.0);
    }
    let dirs = items(field(input, "dirs")).iter().map(|d| format!("{ROOT}/{}", string(d))).collect();
    (disk, dirs)
}

struct Drive {
    calls: Vec<String>,
    fail: Vec<String>,
    chosen: Option<String>,
    link: String,
}

impl Drive {
    fn failing(&self, text: &str) -> Result<(), String> {
        match self.fail.iter().any(|f| text.ends_with(f.as_str())) {
            true => Err(format!("Google answered 403 for {text} {}", "!".repeat(250))),
            false => Ok(()),
        }
    }
}

impl DriveTarget for Drive {
    fn ensure_folder(&mut self, name: &str, fresh: bool, parent: Option<&str>) -> Result<String, String> {
        self.calls.push(format!("folder {}/{name}{}", parent.unwrap_or("root"), if fresh { "!" } else { "" }));
        self.failing(name)?;
        Ok(format!("id:{name}"))
    }

    fn upload_file(&mut self, path: &str, folder_id: &str, name: &str) -> Result<Uploaded, String> {
        self.calls.push(format!("file {folder_id} {path} {name}"));
        self.failing(path)?;
        Ok(Uploaded { id: format!("f-{name}"), link: self.link.clone(), size: 7.0 })
    }

    fn chosen_folder(&mut self) -> Result<Option<String>, String> {
        self.failing("chosen")?;
        Ok(self.chosen.clone())
    }
}

fn designs(v: &Value) -> Vec<Design> {
    items(v).iter().map(|d| Design { folder: string(field(d, "folder")), files: texts(items(field(d, "files"))) }).collect()
}

fn ledger(v: &Value) -> Ledger {
    let pairs = |key: &str| members(field(v, key)).iter().map(|(k, v)| (k.clone(), string(v))).collect();
    Ledger {
        batch_id: string(field(v, "batchId")),
        at: string(field(v, "at")),
        plan: designs(field(v, "plan")),
        batch_folder: v.get("batchFolder").map(string),
        folders: pairs("folders"),
        files: members(field(v, "files"))
            .iter()
            .map(|(k, f)| (k.clone(), LedgerFile { id: string(field(f, "id")), link: string(field(f, "link")), size: field(f, "size").as_f64().unwrap() }))
            .collect(),
        errors: pairs("errors"),
    }
}

fn drive(input: &Value) -> Value {
    let b = field(input, "batch");
    let batch = Batch { id: string(field(b, "id")), dir: string(field(b, "dir")), folders: designs(field(b, "folders")) };
    let mut fake = Drive {
        calls: Vec::new(),
        fail: texts(&optional(input, "fail")),
        chosen: input.get("chosen").map(string),
        link: input.get("link").map_or_else(|| "l".to_string(), string),
    };
    let mut record = input.get("ledger").map(ledger);
    let runs = input.get("runs").and_then(Value::as_f64).unwrap_or(1.0) as usize;
    let results = (0..runs).map(|_| upload_batch_to_drive(&mut fake, &batch, record.as_mut(), false)).collect();
    object(vec![
        ("results", Value::Arr(results)),
        ("calls", Value::Arr(fake.calls.into_iter().map(Value::Str).collect())),
        ("ledger", record.map_or(Value::Null, |l| l.to_value())),
    ])
}

#[test]
fn design_publish_matches_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("design_publish") {
        let input = case.get("in").expect("in");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "const" => Value::text(DRIVE_TOP_FOLDER),
            "default" => Value::Str(hide(&default_publish_dir(HOME, false))),
            "clean" => match clean_publish_dir(input, HOME, "/made/cwd", false) {
                Ok(dir) => object(vec![("ok", Value::Str(hide(&dir)))]),
                Err(e) => refusal(e),
            },
            "resolve" => {
                let (windows, path) = (field(input, "windows") == &Value::Bool(true), string(field(input, "path")));
                // The TypeScript side gives no answer where it would come from the working folder.
                let answered = field(case.get("out").expect("out"), "resolved") != &Value::Null;
                let resolved = answered.then(|| resolve_path(&path, "C:\\cwd", windows));
                let root = resolved.as_ref().is_some_and(|r| *r == resolve_path(&format!("{r}/.."), "C:\\cwd", windows));
                object(vec![("absolute", Value::Bool(is_absolute(&path, windows))), ("resolved", resolved.map_or(Value::Null, Value::Str)), ("root", Value::Bool(root))])
            }
            "join" => {
                let pieces = texts(items(field(input, "pieces")));
                let pieces: Vec<&str> = pieces.iter().map(String::as_str).collect();
                Value::Str(join_path(&pieces, field(input, "windows") == &Value::Bool(true)))
            }
            "batchName" => {
                let variant = input.get("variant").and_then(Value::as_str).filter(|v| !v.is_empty());
                Value::Str(batch_folder_name(&string(field(input, "screen")), &string(field(input, "task")), variant))
            }
            "nfkd" => Value::Arr(
                items(input).iter().map(|c| Value::Str(batch_folder_name(&format!("q{}z", char::from_u32(c.as_f64().unwrap() as u32).unwrap()), "t", None))).collect(),
            ),
            "batchId" => {
                let mut disk = Fake { random: vec!["xxxx"], ..Fake::default() };
                Value::Str(new_batch_id(&mut disk, input.as_f64().unwrap()))
            }
            "write" => write(input),
            "incoming" => {
                let (mut disk, dirs) = intake(input);
                Value::Arr(list_incoming(&mut disk, &dirs, false).iter().map(Incoming::to_value).collect())
            }
            "read" => {
                let (mut disk, dirs) = intake(input);
                read_incoming(&mut disk, &dirs, &string(field(input, "file")), false).map_or(Value::Null, Value::Str)
            }
            "check" => {
                let mut disk = Fake::new();
                disk.mkdir_all(&format!("{ROOT}/pub")).unwrap();
                disk.put(&format!("{ROOT}/afile"), b"x", 0.0);
                let path = string(field(input, "path"));
                let dir = if path.is_empty() { ROOT.to_string() } else { format!("{ROOT}/{path}") };
                let check = check_publish_dir(&mut disk, &dir, field(input, "probe") == &Value::Bool(true), "/made/cwd", false);
                object(vec![("check", check.to_value()), ("tree", disk.tree(ROOT))])
            }
            "index" => {
                let mut disk = Fake::new();
                let file = write_batch_index(&mut disk, &format!("{ROOT}/new/pub"), input, false).unwrap();
                object(vec![("file", Value::Str(hide(&file))), ("tree", disk.tree(ROOT))])
            }
            "drive" => drive(input),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 150, "{checked}");
}

#[test]
fn windows_paths_of_the_setting() {
    let clean = |input: &str| clean_publish_dir(&Value::text(input), "C:\\Users\\made", "D:\\cwd", true).map_err(|e| e.message);
    assert_eq!(default_publish_dir("C:\\Users\\made", true), "C:\\Users\\made\\.kesher\\design-publish");
    assert_eq!(clean("~\\out"), Ok("C:\\Users\\made\\out".to_string()));
    assert_eq!(clean("~/a/../b"), Ok("C:\\Users\\made\\b".to_string()));
    assert_eq!(clean("E:/x/"), Ok("E:\\x".to_string()));
    assert_eq!(clean("\\x"), Ok("D:\\x".to_string()));
    assert_eq!(clean("C:\\"), Err("Pick a folder, not the drive's root.".to_string()));
    assert_eq!(clean("\\\\host\\share"), Err("Pick a folder, not the drive's root.".to_string()));
    assert_eq!(clean("C:x"), Err("The folder must be an absolute path (or start with ~/).".to_string()));
    let mut disk = Fake::new();
    assert_eq!(read_incoming(&mut disk, &[ROOT.to_string()], "a\\b.html", true), None);
}

#[test]
fn disk_errors_and_deletes() {
    let mut disk = Fake::new();
    for (code, reason) in [
        ("EACCES", "No permission to write in this folder."),
        ("EPERM", "No permission to write in this folder."),
        ("ENOSPC", "The disk is full."),
        ("EROFS", "The folder is read-only."),
        ("EIO", "The folder cannot be written to."),
    ] {
        disk.broken = Some(code);
        for probe in [false, true] {
            let check = check_publish_dir(&mut disk, ROOT, probe, "/", false);
            assert_eq!((check.exists, check.writable, check.reason), (true, false, reason));
        }
    }
    // A write's own error passes through.
    let entry = Entry { id: "a".to_string(), ..Entry::default() };
    assert_eq!(write_board_folder(&mut disk, ROOT, &entry, 0.0, false).unwrap_err().code, "EIO");
    disk.broken = None;
    disk.removed.clear();
    let done = write_board_folder(&mut disk, ROOT, &entry, 0.0, false).unwrap();
    assert_eq!(disk.removed, [format!("{}/desktop.png", done.path), format!("{}/phone.png", done.path)]);
}
