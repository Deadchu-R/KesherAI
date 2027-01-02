//! Old-format indexes and checkpoints, with made-up data.

use std::cell::Cell;

use kesher_core::knowledge_index::resume::migrate_legacy_index;
use kesher_core::knowledge_index::store::{passages_at, read_manifest, remove_other_generations, Passage, Writer};
use kesher_core::knowledge_index::{Base, Embedder, Kind, Knowledge, Reindexed};
use kesher_core::tools_api::{DocumentReader, Sheet};

fn folder(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-resume-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn passage(text: &str) -> Passage {
    Passage { source: "a.md".into(), page: 1.0, text: text.into(), vec: Some(vec![1.0, 0.0]) }
}

#[test]
fn a_stopped_run_goes_on_from_its_checkpoint() {
    let dir = folder("part");
    let mut w = Writer::create(&dir, "b", 3).unwrap();
    w.add("one", 1.0, 2, &[passage("x")]).unwrap();
    w.checkpoint(Some("m")).unwrap();
    w.add("two", 1.0, 2, &[passage("y")]).unwrap();
    drop(w);
    remove_other_generations(&dir, "b", 2);
    let mut w = Writer::resume(&dir, "b", 3, Some("m")).unwrap();
    assert_eq!(w.written().len(), 1);
    w.add("three", 1.0, 2, &[passage("z")]).unwrap();
    let m = w.commit(Some("m".into()), "now".into()).unwrap();
    assert_eq!(passages_at(&dir, "b", &m, 1).unwrap()[0].vi, Some(1));
    assert!(!dir.join("b.part.json").exists());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn another_model_drops_the_checkpoint_and_never_the_current_generation() {
    let dir = folder("drop");
    let mut w = Writer::create(&dir, "b", 1).unwrap();
    w.checkpoint(Some("m")).unwrap();
    drop(w);
    // Left after a commit: generation 1 is the current one.
    assert!(Writer::resume(&dir, "b", 2, Some("m")).is_none());
    assert!(dir.join("b.1.idx").exists());
    let mut w = Writer::create(&dir, "b", 2).unwrap();
    w.checkpoint(Some("m")).unwrap();
    drop(w);
    assert!(Writer::resume(&dir, "b", 2, Some("other")).is_none());
    assert!(!dir.join("b.part.json").exists());
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn old_formats_are_moved() {
    let dir = folder("legacy");
    let old = r#"{"files":{"a\"b":{"mtime":5,"size":7,"passages":[{"source":"s","page":1,"text":"שלום, {]","vec":[0.5,1]}]}},"dim":2,"vecModel":"m"}"#;
    std::fs::write(dir.join("b.json"), old).unwrap();
    let m = migrate_legacy_index(&dir, "b").unwrap().unwrap();
    assert_eq!((m.gen, m.dim, m.vec_model.as_deref(), m.files[0].0.as_str()), (1, 2, Some("m"), "a\"b"));
    let p = passages_at(&dir, "b", &m, 0).unwrap();
    assert_eq!((p[0].text.as_str(), p[0].vi), ("שלום, {]", Some(0)));
    assert!(!dir.join("b.json").exists());
    std::fs::write(dir.join("c.json"), r#"{"files":{"k":{"mtime":1,"size":1,"passages":[{"source":"s","page":1,"text":"t","vi":0}]}},"dim":2}"#).unwrap();
    std::fs::write(dir.join("c.vec"), [0u8; 8]).unwrap();
    let m = migrate_legacy_index(&dir, "c").unwrap().unwrap();
    assert_eq!((m.dim, m.files[0].1.nvec), (2, 1));
    assert_eq!(std::fs::metadata(dir.join("c.1.vec")).unwrap().len(), 8);
    std::fs::write(dir.join("d.json"), r#"{"files":{"k":{"mtime":1}}}"#).unwrap();
    assert!(migrate_legacy_index(&dir, "d").is_err());
    assert!(dir.join("d.json").exists() && !dir.join("d.1.idx").exists());
    std::fs::remove_dir_all(&dir).unwrap();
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

/// A made-up model that stops answering after `left` batches.
struct Model {
    left: Cell<usize>,
    embedded: Cell<usize>,
}

impl Embedder for Model {
    fn id(&self) -> String {
        "m".into()
    }
    fn embed(&self, texts: &[&str], _: Kind) -> Result<Vec<Vec<f64>>, String> {
        self.left.set(self.left.get().checked_sub(1).ok_or("stopped")?);
        self.embedded.set(self.embedded.get() + texts.len());
        Ok(texts.iter().map(|_| vec![1.0, 0.0]).collect())
    }
}

#[test]
fn a_long_pass_that_stops_goes_on_from_its_checkpoint() {
    let root = folder("long");
    let (docs, dir) = (root.join("docs"), root.join("knowledge"));
    std::fs::create_dir_all(&docs).unwrap();
    let text = format!("{}\n\n", "word ".repeat(180)).repeat(60);
    for i in 0..70 {
        std::fs::write(docs.join(format!("{i:02}.txt")), &text).unwrap();
    }
    let base = Base { id: "b1".into(), name: "One".into(), folders: vec![docs.clone()], urls: Vec::new() };
    let pass = |model: &Model| Knowledge { dir: &dir, documents: &Plain, embedder: Some(model), web: None }.reindex(&base);
    let model = |left| Model { left: Cell::new(left), embedded: Cell::new(0) };

    // Stops before any checkpoint: nothing stays.
    assert_eq!(pass(&model(3)), Reindexed::Failed("stopped".into()));
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);

    let first = model(230);
    assert_eq!(pass(&first), Reindexed::Failed("stopped".into()));
    assert!(dir.join("b1.part.json").exists() && dir.join("b1.1.idx").exists());
    // One written file changes and one goes while the pass is stopped.
    std::fs::write(docs.join("00.txt"), "short now").unwrap();
    std::fs::remove_file(docs.join("01.txt")).unwrap();

    let second = model(usize::MAX);
    assert_eq!(pass(&second), Reindexed::Written);
    let m = read_manifest(&dir, "b1").unwrap();
    let mut keys: Vec<&str> = m.files.iter().map(|(k, _)| k.as_str()).collect();
    keys.sort_unstable();
    keys.dedup();
    assert_eq!((m.files.len(), keys.len()), (69, 69));
    let total: usize = m.files.iter().map(|(_, f)| f.n).sum();
    assert!(m.files.iter().all(|(_, f)| f.nvec == f.n));
    assert!(second.embedded.get() < total - 3000, "{} of {total} made again", second.embedded.get());
    assert!(!dir.join("b1.part.json").exists());
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_pass_moves_an_old_index_first() {
    let root = folder("pass-old");
    let dir = root.join("knowledge");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("b1.json"), r#"{"files":{"gone":{"mtime":1,"size":1,"passages":[{"source":"s","page":1,"text":"t"}]}}}"#).unwrap();
    let base = Base { id: "b1".into(), name: "One".into(), folders: Vec::new(), urls: Vec::new() };
    let knowledge = Knowledge { dir: &dir, documents: &Plain, embedder: None, web: None };
    assert_eq!(knowledge.reindex(&base), Reindexed::Written);
    assert!(!dir.join("b1.json").exists());
    assert_eq!(read_manifest(&dir, "b1").unwrap().gen, 2);
    // The list of bases is never taken for an index.
    std::fs::write(dir.join("bases.json"), "[]").unwrap();
    assert!(migrate_legacy_index(&dir, "bases").unwrap().is_none());
    assert!(dir.join("bases.json").exists());
    std::fs::remove_dir_all(&root).unwrap();
}
