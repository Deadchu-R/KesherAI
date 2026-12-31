use std::cell::RefCell;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_base::json::Value;
use kesher_core::agent_labels::{AgentLabels, LabelIo, ProjectAgents};
use kesher_core::agent_labels_disk::{DiskLabelIo, DiskProjectAgentIo};

struct TempDir(PathBuf);

impl TempDir {
    fn new(prefix: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("{prefix}-{}-{id}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn label_value(name: &str, note: &str) -> Value {
    Value::Obj(vec![
        ("name".to_owned(), Value::text(name)),
        ("note".to_owned(), Value::text(note)),
    ])
}

#[test]
fn missing_file_loads_empty() {
    let dir = TempDir::new("kesher-labels-missing");
    let file = dir.path().join("agent-labels.json");
    let warnings = Rc::new(RefCell::new(Vec::<String>::new()));
    let warnings_cb = Rc::clone(&warnings);
    let mut io = DiskLabelIo::new(|_| {}, move |msg| warnings_cb.borrow_mut().push(msg.to_owned()));

    let mut labels = AgentLabels::new(Some(file));
    labels.load(&mut io);

    assert!(labels.get("h-1").is_none());
    assert!(warnings.borrow().is_empty());
}

#[test]
fn write_then_read_round_trips_and_notifies_changed() {
    let dir = TempDir::new("kesher-labels-rw");
    let file = dir.path().join("agent-labels.json");
    let changed = Rc::new(RefCell::new(Vec::<String>::new()));
    let warnings = Rc::new(RefCell::new(Vec::<String>::new()));
    let changed_cb = Rc::clone(&changed);
    let warnings_cb = Rc::clone(&warnings);
    let mut io = DiskLabelIo::new(
        move |id| changed_cb.borrow_mut().push(id.to_owned()),
        move |msg| warnings_cb.borrow_mut().push(msg.to_owned()),
    );

    let mut labels = AgentLabels::new(Some(file.clone()));
    let set = labels
        .set("h-12", &label_value("Helper one", "First note"), &mut io)
        .expect("valid run id");
    assert_eq!(set.get("name").and_then(Value::as_str), Some("Helper one"));
    assert_eq!(*changed.borrow(), vec!["h-12".to_owned()]);

    labels.flush(&mut io);
    assert!(file.exists());
    assert!(warnings.borrow().is_empty());

    let mut reloaded = AgentLabels::new(Some(file.clone()));
    reloaded.load(&mut io);
    let got = reloaded.get("h-12").expect("reloaded label");
    assert_eq!(got.get("name").and_then(Value::as_str), Some("Helper one"));
    assert_eq!(got.get("note").and_then(Value::as_str), Some("First note"));
    assert!(got.get("at").and_then(Value::as_f64).is_some_and(|at| at > 0.0));

    // Overwrite and confirm no leftover temp files remain.
    reloaded.set("h-12", &label_value("Renamed", "Updated"), &mut io);
    reloaded.flush(&mut io);
    let names: Vec<String> = fs::read_dir(dir.path())
        .expect("read dir")
        .map(|entry| entry.expect("entry").file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec!["agent-labels.json".to_owned()]);
}

#[test]
fn broken_files_load_empty_without_panic() {
    let dir = TempDir::new("kesher-labels-broken");
    let json_file = dir.path().join("broken.json");
    fs::write(&json_file, b"{not valid json").expect("write broken json");

    let utf8_file = dir.path().join("bad-utf8.json");
    fs::write(&utf8_file, [0xff, 0xfe, 0x00]).expect("write invalid utf8");

    let mut io = DiskLabelIo::new(|_| {}, |_| {});

    let mut labels = AgentLabels::new(Some(json_file));
    labels.load(&mut io);
    assert!(labels.get("h-1").is_none());

    let mut labels_utf8 = AgentLabels::new(Some(utf8_file));
    labels_utf8.load(&mut io);
    assert!(labels_utf8.get("h-1").is_none());
}

#[test]
fn hebrew_text_matches_byte_for_byte() {
    let dir = TempDir::new("kesher-labels-he");
    let file = dir.path().join("agent-labels.json");
    let name = "עוזר מחקר";
    let note = "בדיקת עברית מלאה\nשורה שנייה";
    let mut io = DiskLabelIo::new(|_| {}, |_| {});

    let mut labels = AgentLabels::new(Some(file.clone()));
    labels.set("in-he1", &label_value(name, note), &mut io).expect("set hebrew");
    labels.flush(&mut io);

    let raw = fs::read(&file).expect("read raw bytes");
    let text = String::from_utf8(raw).expect("valid utf8");
    assert!(text.contains(name));
    let parsed = Value::parse(&text).expect("parse json");
    assert_eq!(
        parsed.get("in-he1").and_then(|v| v.get("name")).and_then(Value::as_str),
        Some(name)
    );
    assert_eq!(
        parsed.get("in-he1").and_then(|v| v.get("note")).and_then(Value::as_str),
        Some(note)
    );
    assert_eq!(
        parsed.get("in-he1").and_then(|v| v.get("name")).and_then(Value::as_str).map(str::as_bytes),
        Some(name.as_bytes())
    );
    assert_eq!(
        parsed.get("in-he1").and_then(|v| v.get("note")).and_then(Value::as_str).map(str::as_bytes),
        Some(note.as_bytes())
    );

    let mut reloaded = AgentLabels::new(Some(file));
    reloaded.load(&mut io);
    let got = reloaded.get("in-he1").expect("reloaded hebrew label");
    assert_eq!(
        got.get("name").and_then(Value::as_str).map(str::as_bytes),
        Some(name.as_bytes())
    );
    assert_eq!(
        got.get("note").and_then(Value::as_str).map(str::as_bytes),
        Some(note.as_bytes())
    );
}

#[test]
fn failed_write_leaves_old_file_whole_and_warns() {
    struct FailWriteIo<'a, C, W> {
        inner: &'a mut DiskLabelIo<C, W>,
        fail_write: bool,
        fail_rename: bool,
    }

    impl<C, W> LabelIo for FailWriteIo<'_, C, W>
    where
        C: FnMut(&str),
        W: FnMut(&str),
    {
        fn now(&self) -> f64 {
            self.inner.now()
        }

        fn read_text(&mut self, file: &Path) -> io::Result<String> {
            self.inner.read_text(file)
        }

        fn write_text(&mut self, file: &Path, text: &str) -> io::Result<()> {
            if self.fail_write {
                return Err(io::Error::new(io::ErrorKind::StorageFull, "disk full"));
            }
            self.inner.write_text(file, text)
        }

        fn rename(&mut self, from: &Path, to: &Path) -> io::Result<()> {
            if self.fail_rename {
                return Err(io::Error::other("rename refused"));
            }
            self.inner.rename(from, to)
        }

        fn wait_ms(&mut self, millis: u64) {
            self.inner.wait_ms(millis);
        }

        fn changed(&mut self, run_id: &str) {
            self.inner.changed(run_id);
        }

        fn warn(&mut self, message: &str) {
            self.inner.warn(message);
        }
    }

    let dir = TempDir::new("kesher-labels-fail");
    let file = dir.path().join("agent-labels.json");
    let warnings = Rc::new(RefCell::new(Vec::<String>::new()));
    let warnings_cb = Rc::clone(&warnings);
    let mut disk = DiskLabelIo::new(|_| {}, move |msg| warnings_cb.borrow_mut().push(msg.to_owned()));

    let mut labels = AgentLabels::new(Some(file.clone()));
    labels.set("h-keep", &label_value("Original", "Keep me"), &mut disk);
    labels.flush(&mut disk);
    let original_bytes = fs::read(&file).expect("read original bytes");

    // Failed temp write leaves the existing file byte-for-byte intact.
    {
        let mut failing = FailWriteIo { inner: &mut disk, fail_write: true, fail_rename: false };
        labels.set("h-keep", &label_value("New", "Should fail"), &mut failing);
        labels.flush(&mut failing);
    }
    assert_eq!(fs::read(&file).expect("read after failed write"), original_bytes);
    assert_eq!(warnings.borrow().len(), 1);
    assert!(warnings.borrow()[0].starts_with("[agents] could not save the agent names: "));

    // Failed rename also leaves the existing file byte-for-byte intact.
    {
        let mut failing = FailWriteIo { inner: &mut disk, fail_write: false, fail_rename: true };
        labels.set("h-keep", &label_value("Newer", "Should also fail"), &mut failing);
        labels.flush(&mut failing);
    }
    assert_eq!(fs::read(&file).expect("read after failed rename"), original_bytes);
    assert_eq!(warnings.borrow().len(), 2);
    assert!(warnings.borrow()[1].starts_with("[agents] could not save the agent names: "));

    // Writing to a path in a missing parent directory fails cleanly on DiskLabelIo itself.
    let missing_parent = dir.path().join("does-not-exist").join("agent-labels.json");
    assert!(disk.write_text(&missing_parent, "{}").is_err());
    assert_eq!(fs::read(&file).expect("original still intact"), original_bytes);
}

#[test]
fn project_agent_io_reads_kesher_and_claude_agents() {
    let dir = TempDir::new("kesher-project-agents");
    let workspace = Value::text(dir.path().to_str().expect("utf8 path"));
    let mut io = DiskProjectAgentIo::new();
    let mut store = ProjectAgents::default();

    // Missing folders produce an empty list.
    let empty = store.project_agents(Some(&workspace), true, &mut io).expect("ok");
    assert_eq!(empty, Value::Arr(Vec::new()));

    let kesher_dir = dir.path().join(".kesher").join("agents");
    let claude_dir = dir.path().join(".claude").join("agents");
    fs::create_dir_all(&kesher_dir).expect("create .kesher/agents");
    fs::create_dir_all(&claude_dir).expect("create .claude/agents");

    let he_desc = "עוזר לבדיקת עברית";
    let he_body = "קרא את הקבצים והשב בעברית.";
    fs::write(
        kesher_dir.join("alpha.md"),
        format!("---\nname: alpha\ndescription: {he_desc}\ntools: Read, Grep\n---\n{he_body}\n"),
    )
    .expect("write alpha.md");
    // Same name in .claude should lose to .kesher.
    fs::write(
        claude_dir.join("alpha.md"),
        "---\nname: alpha\ndescription: Shadowed\n---\nShould not win.\n",
    )
    .expect("write shadowed alpha.md");
    fs::write(
        claude_dir.join("beta.md"),
        "---\ndescription: From claude\n---\nUse file name.\n",
    )
    .expect("write beta.md");
    // Broken agent file (no frontmatter) and oversized file are skipped.
    fs::write(claude_dir.join("broken.md"), "not frontmatter").expect("write broken.md");
    fs::write(claude_dir.join("huge.md"), vec![b'a'; 65 * 1024]).expect("write huge.md");
    // Non-.md files are ignored.
    fs::write(kesher_dir.join("ignore.txt"), "---\nname: txt\ndescription: no\n---\nno\n").expect("write txt");

    let Value::Arr(agents) = store.project_agents(Some(&workspace), true, &mut io).expect("ok") else {
        panic!("expected array");
    };
    assert_eq!(agents.len(), 2);
    assert_eq!(agents[0].get("name").and_then(Value::as_str), Some("alpha"));
    assert_eq!(agents[0].get("description").and_then(Value::as_str).map(str::as_bytes), Some(he_desc.as_bytes()));
    assert_eq!(agents[0].get("instructions").and_then(Value::as_str).map(str::as_bytes), Some(he_body.as_bytes()));
    assert_eq!(agents[0].get("file").and_then(Value::as_str), Some(".kesher/agents/alpha.md"));

    assert_eq!(agents[1].get("name").and_then(Value::as_str), Some("beta"));
    assert_eq!(agents[1].get("file").and_then(Value::as_str), Some(".claude/agents/beta.md"));
}
