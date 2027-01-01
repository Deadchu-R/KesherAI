use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use kesher_core::builtin_skills::{self, SkillStore};
use kesher_core::builtin_skills_disk::DiskSkillStore;

static NEXT: AtomicU64 = AtomicU64::new(0);

fn temp_root(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "kesher-builtin-skills-disk-{name}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("temp root");
    dir
}

#[test]
fn missing_file_reads_as_none() {
    let root = temp_root("missing");
    let mut store = DiskSkillStore::new(&root);
    assert_eq!(store.read("skills/materials-specialist/SKILL.md"), None);
    assert_eq!(store.read("nope.txt"), None);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn write_then_read_round_trips() {
    let root = temp_root("round-trip");
    let mut store = DiskSkillStore::new(&root);
    store.mkdir("skills/materials-specialist");
    store.write("skills/materials-specialist/SKILL.md", "hello\n");
    assert_eq!(
        store.read("skills/materials-specialist/SKILL.md").as_deref(),
        Some("hello\n")
    );
    // The bytes on disk are the same text, and no temp file is left behind.
    let on_disk = fs::read_to_string(root.join("skills/materials-specialist/SKILL.md")).unwrap();
    assert_eq!(on_disk, "hello\n");
    let leftovers: Vec<_> = fs::read_dir(root.join("skills/materials-specialist"))
        .unwrap()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "temp file left behind: {leftovers:?}");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_file_that_is_not_utf8_is_read_not_taken_for_missing() {
    let root = temp_root("broken");
    let mut store = DiskSkillStore::new(&root);
    store.mkdir("skills");
    // Not valid UTF-8: Node's readFile(file, "utf8") still gives text, with U+FFFD.
    fs::write(root.join("skills/broken.md"), [0xff, 0xfe, 0x61]).unwrap();
    assert_eq!(store.read("skills/broken.md").as_deref(), Some("\u{fffd}\u{fffd}a"));
    // So seeding leaves a damaged copy of a built-in skill alone.
    let name = builtin_skills::BUILTIN_SKILLS[0].name;
    let file = root.join(name).join("SKILL.md");
    fs::create_dir_all(root.join(name)).unwrap();
    fs::write(&file, [0xff, 0xfe, 0x61]).unwrap();
    assert!(!builtin_skills::seed_builtin_skills(&mut store, ".").contains(&name.to_string()));
    assert_eq!(fs::read(&file).unwrap(), [0xff, 0xfe, 0x61]);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn hebrew_text_round_trips_byte_for_byte() {
    let root = temp_root("hebrew");
    let mut store = DiskSkillStore::new(&root);
    let text = "שלום עולם — כישוריות מובנות\nשורה שנייה: חומר, אפקטים, תכנון רמות.\n";
    store.write("skills/hebrew/SKILL.md", text);
    assert_eq!(store.read("skills/hebrew/SKILL.md").as_deref(), Some(text));
    let on_disk = fs::read(root.join("skills/hebrew/SKILL.md")).unwrap();
    assert_eq!(on_disk, text.as_bytes());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn failed_write_leaves_the_old_file_whole() {
    let root = temp_root("failed-write");
    let mut store = DiskSkillStore::new(&root);
    store.write("skills/keep/SKILL.md", "old text\n");
    assert_eq!(store.read("skills/keep/SKILL.md").as_deref(), Some("old text\n"));
    // Folders where the next temporary files would go make the write fail.
    for n in 1..=500 {
        fs::create_dir(root.join(format!("skills/keep/SKILL.md.{}-{n}.tmp", std::process::id()))).unwrap();
    }
    store.write("skills/keep/SKILL.md", "new text\n");
    assert_eq!(store.read("skills/keep/SKILL.md").as_deref(), Some("old text\n"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn paths_escaping_the_root_are_refused() {
    let root = temp_root("escape");
    let mut store = DiskSkillStore::new(&root);
    store.write("../outside.md", "nope");
    store.write("a/../../outside.md", "nope");
    store.write("/absolute.md", "nope");
    assert_eq!(store.read("../outside.md"), None);
    assert_eq!(store.read("/absolute.md"), None);
    assert!(!root.join("../outside.md").exists());
    assert!(!root.join("absolute.md").exists());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn seed_builtin_skills_writes_real_files() {
    let root = temp_root("seed");
    let mut store = DiskSkillStore::new(&root);
    let written = builtin_skills::seed_builtin_skills(&mut store, "skills");
    assert_eq!(written, builtin_skills::BUILTIN_SKILLS.iter().map(|s| s.name).collect::<Vec<_>>());
    for skill in builtin_skills::BUILTIN_SKILLS {
        let text = store.read(&format!("skills/{}/SKILL.md", skill.name)).unwrap();
        assert!(text.contains(&format!("name: {}", skill.name)), "{}", skill.name);
        assert!(text.contains("<!-- kesher-builtin:"), "{}", skill.name);
    }
    // Seeding again writes nothing: the marker version is current.
    assert!(builtin_skills::seed_builtin_skills(&mut store, "skills").is_empty());
    let _ = fs::remove_dir_all(&root);
}
