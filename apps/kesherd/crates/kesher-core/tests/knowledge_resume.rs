//! Old-format indexes and checkpoints, with made-up data.

use kesher_core::knowledge_index::resume::migrate_legacy_index;
use kesher_core::knowledge_index::store::{passages_at, remove_other_generations, Passage, Writer};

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
