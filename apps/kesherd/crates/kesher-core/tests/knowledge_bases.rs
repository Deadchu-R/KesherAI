//! Saving and removing knowledge bases, and watching their folders (R138). Made-up files in a temporary folder.

use std::path::{Path, PathBuf};

use kesher_core::knowledge_index::bases::{new_id, reindex_kept, remove, save, Input, Refused, Watcher, NO_NAME, SETTLE_MS};
use kesher_core::knowledge_index::{read_bases, Base, Knowledge, Reindexed};
use kesher_core::tools_api::{DocumentReader, Sheet};

fn fresh(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-bases-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn input(name: &str) -> Input {
    Input { name: name.to_string(), ..Input::default() }
}

fn strings(v: &[&str]) -> Option<Vec<String>> {
    Some(v.iter().map(|s| s.to_string()).collect())
}

fn touch(path: &Path) {
    std::fs::write(path, "x").unwrap();
}

#[test]
fn a_base_is_saved_as_the_app_writes_it_and_changed_in_place() {
    let dir = fresh("save").join("knowledge");
    assert!(matches!(save(&dir, &input("  "), new_id, 0.0), Err(Refused::NoName)));
    assert_eq!(NO_NAME, "Give the knowledge base a name.");
    assert!(!dir.exists());

    let first = Input { description: Some(" notes ".into()), folders: strings(&[" a ", "a", " "]), urls: strings(&["https://example.com/x", "ftp://example.com", "HTTP://example.com"]), ..input("  One ") };
    save(&dir, &first, || "b1".into(), 0.0).unwrap();
    let text = std::fs::read_to_string(dir.join("bases.json")).unwrap();
    assert_eq!(text, "[\n  {\n    \"id\": \"b1\",\n    \"name\": \"One\",\n    \"description\": \"notes\",\n    \"folders\": [\n      \"a\"\n    ],\n    \"urls\": [\n      \"https://example.com/x\"\n    ],\n    \"createdAt\": \"1970-01-01T00:00:00.000Z\"\n  }\n]");

    save(&dir, &Input { folders: strings(&[]), ..input(&"n".repeat(90)) }, || "b2".into(), 1000.0).unwrap();
    // A change keeps the id, the time it was made and what was not given; the description is only what is given.
    let changed = save(&dir, &Input { id: Some("b1".into()), ..input("Uno") }, || unreachable!(), 5000.0).unwrap();
    assert_eq!(changed.write(), r#"{"id":"b1","name":"Uno","folders":["a"],"urls":["https://example.com/x"],"createdAt":"1970-01-01T00:00:00.000Z"}"#);
    let bases = read_bases(&dir);
    assert_eq!(bases.iter().map(|b| b.id.as_str()).collect::<Vec<_>>(), ["b1", "b2"]);
    assert_eq!(bases[1].name, "n".repeat(80));
    // An unknown id makes a new base.
    save(&dir, &Input { id: Some("gone".into()), ..input("Three") }, || "b3".into(), 0.0).unwrap();
    assert_eq!(read_bases(&dir).len(), 3);

    std::fs::write(dir.join("bases.json"), "{}").unwrap();
    assert!(matches!(save(&dir, &input("x"), new_id, 0.0), Err(Refused::NotAList)));
    assert!(matches!(remove(&dir, "b1"), Err(Refused::NotAList)));

    let id = new_id();
    assert_eq!((id.len(), &id[14..15]), (36, "4"));
    assert_ne!(id, new_id());
}

#[test]
fn removing_never_leaves_the_knowledge_folder() {
    let root = fresh("remove");
    let dir = root.join("knowledge");
    let docs = root.join("docs");
    std::fs::create_dir_all(&docs).unwrap();
    std::fs::create_dir_all(dir.join("b1.sub")).unwrap();
    for file in ["b1.man.json", "b1.1.idx", "b1.1.vec", "b1.part.json", "b1.json", "b10.man.json", "b1.sub/b1.keep", ".hidden"] {
        touch(&dir.join(file));
    }
    for file in ["docs/b1.txt", "b1.man.json"] {
        touch(&root.join(file));
    }
    let folders = strings(&[docs.to_str().unwrap()]);
    save(&dir, &Input { folders, ..input("One") }, || "b1".into(), 0.0).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(docs.join("b1.txt"), dir.join("b1.link")).unwrap();

    for id in ["", ".", "..", "../b1", "..\\b1", "docs/b1", "b1.man", "bases"] {
        remove(&dir, id).unwrap();
    }
    assert_eq!(read_bases(&dir).len(), 1);
    assert!(dir.join("b1.man.json").exists() && dir.join(".hidden").exists() && dir.join("bases.json").exists());

    remove(&dir, "b1").unwrap();
    assert!(read_bases(&dir).is_empty());
    for gone in ["b1.man.json", "b1.1.idx", "b1.1.vec", "b1.part.json", "b1.json", "b1.link"] {
        assert!(!dir.join(gone).exists(), "{gone}");
    }
    for kept in ["knowledge/b10.man.json", "knowledge/b1.sub/b1.keep", "docs/b1.txt", "b1.man.json"] {
        assert!(root.join(kept).exists(), "{kept}");
    }
}

struct Plain;

impl DocumentReader for Plain {
    fn pages(&self, data: &[u8], _name: &str) -> Option<Vec<String>> {
        Some(vec![String::from_utf8_lossy(data).into_owned()])
    }
    fn sheets(&self, _: &[u8], _: usize) -> Option<Vec<Sheet>> {
        None
    }
    fn csv_rows(&self, _: &str, _: usize, _: Option<char>) -> (Vec<Vec<String>>, usize) {
        (Vec::new(), 0)
    }
    fn slides(&self, _: &[u8]) -> Option<Vec<String>> {
        None
    }
}

#[test]
fn a_base_removed_while_indexing_leaves_nothing() {
    let root = fresh("gone");
    let dir = root.join("knowledge");
    touch(&root.join("a.txt"));
    let knowledge = Knowledge { dir: &dir, documents: &Plain, embedder: None, web: None };
    let base = Base { id: "b1".into(), name: "One".into(), folders: vec![root.clone()], urls: Vec::new() };
    save(&dir, &input("One"), || "b1".into(), 0.0).unwrap();
    assert_eq!(reindex_kept(&knowledge, &base), Reindexed::Written);
    assert!(dir.join("b1.man.json").exists());
    std::fs::write(dir.join("bases.json"), "[]").unwrap();
    std::fs::write(root.join("a.txt"), "changed text").unwrap();
    reindex_kept(&knowledge, &base);
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
    assert!(root.join("a.txt").exists());
}

#[test]
fn a_change_is_due_once_after_it_settles() {
    let dir = fresh("watch");
    let later = dir.join("later");
    std::fs::create_dir_all(dir.join("docs/node_modules")).unwrap();
    let base = Base { id: "b1".into(), name: "One".into(), folders: vec![dir.join("docs"), later.clone()], urls: Vec::new() };
    let mut watcher = Watcher::default();
    watcher.watch(&base);
    assert!(watcher.poll(0.0).is_empty());

    touch(&dir.join("docs/a.txt"));
    assert!(watcher.poll(1000.0).is_empty());
    // Another change starts the wait again.
    touch(&dir.join("docs/b.md"));
    assert!(watcher.poll(3000.0).is_empty());
    assert!(watcher.poll(1000.0 + SETTLE_MS).is_empty());
    assert_eq!(watcher.poll(3000.0 + SETTLE_MS), ["b1"]);
    assert!(watcher.poll(1e9).is_empty());

    // What the index does not read, and a folder that was not there, change nothing.
    touch(&dir.join("docs/node_modules/c.txt"));
    std::fs::create_dir_all(&later).unwrap();
    touch(&later.join("d.txt"));
    watcher.poll(2e9);
    assert!(watcher.poll(3e9).is_empty());

    std::fs::remove_file(dir.join("docs/a.txt")).unwrap();
    watcher.poll(4e9);
    watcher.unwatch("b1");
    assert!(watcher.poll(5e9).is_empty());
}
