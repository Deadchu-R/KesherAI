//! GE-11: restoring a checkpoint never writes or deletes outside its project, on made-up projects.

use std::cell::Cell;
use std::fs;
use std::path::{Path, PathBuf};

use kesher_games::checkpoints::*;
use kesher_core::json::Value;

struct Made {
    root: PathBuf,
    next: Cell<u32>,
}

impl Made {
    fn new(name: &str) -> Made {
        let root = std::env::temp_dir().join(format!("kesher-restore-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("game")).unwrap();
        fs::create_dir_all(root.join("outside")).unwrap();
        fs::create_dir_all(root.join("store/blobs")).unwrap();
        Made { root: fs::canonicalize(root).unwrap(), next: Cell::new(0) }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    /// An index with one checkpoint: each file as (rel, what it held, or none when it was not there).
    fn index(&self, project: &str, files: &[(&str, Option<&str>)]) {
        let files = files
            .iter()
            .map(|(rel, content)| {
                let mut out = vec![("rel".to_string(), Value::Str((*rel).to_string())), ("size".to_string(), Value::number(1.0))];
                if let Some(content) = content {
                    let id = kesher_core::hash::sha256(content.as_bytes());
                    let blob = self.path("store/blobs").join(&id[..2]);
                    fs::create_dir_all(&blob).unwrap();
                    fs::write(blob.join(&id), content).unwrap();
                    out.push(("blob".to_string(), Value::Str(id)));
                }
                Value::Obj(out)
            })
            .collect();
        let word = |k: &str, v: &str| (k.to_string(), Value::Str(v.to_string()));
        let checkpoint = vec![word("id", "one"), word("engine", "unity"), word("project", project), word("name", "game"), word("label", "l"), word("at", "2026-01-30T00:00:00.000Z"), ("files".to_string(), Value::Arr(files))];
        fs::write(self.path("store/index.json"), Value::Arr(vec![Value::Obj(checkpoint)]).write()).unwrap();
    }

    fn restore(&self) -> Result<(usize, usize), String> {
        let id = || {
            self.next.set(self.next.get() + 1);
            format!("id-{}", self.next.get())
        };
        let now = || ("2026-01-30T00:00:00.000Z".to_string(), 1_769_731_200_000.0);
        let store = Checkpoints { dir: self.path("store"), limits: DEFAULT_LIMITS, id: &id, now: &now };
        store.restore("one").map(|(restored, skipped, _)| (restored, skipped))
    }

    fn game(&self) -> String {
        self.path("game").to_string_lossy().into_owned()
    }
}

impl Drop for Made {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).unwrap()
}

#[test]
fn a_path_out_of_the_project_stops_the_whole_restore() {
    for bad in ["../outside/keep.txt", "a/../../outside/keep.txt"] {
        let made = Made::new("escape");
        fs::write(made.path("outside/keep.txt"), "keep").unwrap();
        fs::write(made.path("game/a.cs"), "now").unwrap();
        made.index(&made.game(), &[("a.cs", Some("then")), (bad, None)]);
        assert!(made.restore().is_err(), "{bad}");
        assert_eq!((read(&made.path("outside/keep.txt")), read(&made.path("game/a.cs"))), ("keep".into(), "now".into()), "{bad}");
    }
    let made = Made::new("absolute");
    fs::write(made.path("outside/keep.txt"), "keep").unwrap();
    made.index(&made.game(), &[(&made.path("outside/keep.txt").to_string_lossy(), None)]);
    assert!(made.restore().is_err());
    assert_eq!(read(&made.path("outside/keep.txt")), "keep");
}

#[test]
fn a_root_or_relative_project_is_not_restored_into() {
    let made = Made::new("root");
    for project in ["", "game", "/"] {
        made.index(project, &[("kesher-made-up-name.txt", None)]);
        assert!(made.restore().is_err(), "{project:?}");
    }
}

#[test]
fn a_folder_where_a_file_was_is_left_with_its_content() {
    let made = Made::new("folder");
    fs::create_dir_all(made.path("game/new.cs")).unwrap();
    fs::write(made.path("game/new.cs/inside.txt"), "mine").unwrap();
    fs::write(made.path("game/a.cs"), "now").unwrap();
    made.index(&made.game(), &[("new.cs", None), ("a.cs", Some("then"))]);
    assert_eq!(made.restore(), Ok((1, 1)));
    assert_eq!((read(&made.path("game/new.cs/inside.txt")), read(&made.path("game/a.cs"))), ("mine".into(), "then".into()));
    assert_eq!(fs::read_dir(made.path("game")).unwrap().count(), 2, "no temporary file stays");
}

#[cfg(unix)]
#[test]
fn links_are_never_written_or_deleted_through() {
    use std::os::unix::fs::symlink;
    let made = Made::new("links");
    fs::write(made.path("outside/keep.txt"), "keep").unwrap();
    fs::write(made.path("outside/second.txt"), "second").unwrap();
    symlink(made.path("outside"), made.path("game/linked")).unwrap();
    symlink(made.path("outside/keep.txt"), made.path("game/file-link")).unwrap();
    symlink(made.path("outside/gone"), made.path("game/dangling")).unwrap();
    fs::hard_link(made.path("outside/second.txt"), made.path("game/hard.txt")).unwrap();
    made.index(&made.game(), &[("linked/keep.txt", None), ("file-link", Some("changed")), ("dangling/x.txt", Some("x")), ("hard.txt", Some("then"))]);
    assert_eq!(made.restore(), Ok((1, 3)));
    assert_eq!((read(&made.path("outside/keep.txt")), read(&made.path("outside/second.txt"))), ("keep".into(), "second".into()));
    assert_eq!(read(&made.path("game/hard.txt")), "then");
    assert!(!made.path("outside/gone").exists());
}

/// Review: a link planted under the temporary name a restore uses is not written through.
#[cfg(unix)]
#[test]
fn a_link_under_the_temporary_name_is_not_written_through() {
    let made = Made::new("tmp-link");
    fs::write(made.path("outside/keep.txt"), "keep").unwrap();
    fs::write(made.path("game/a.cs"), "now").unwrap();
    for n in 0..200 {
        let name = format!("game/.kesher-restore-{}-{n}.tmp", std::process::id());
        std::os::unix::fs::symlink(made.path("outside/keep.txt"), made.path(&name)).unwrap();
    }
    made.index(&made.game(), &[("a.cs", Some("then"))]);
    assert!(made.restore().is_err());
    assert_eq!((read(&made.path("outside/keep.txt")), read(&made.path("game/a.cs"))), ("keep".into(), "now".into()));
}
