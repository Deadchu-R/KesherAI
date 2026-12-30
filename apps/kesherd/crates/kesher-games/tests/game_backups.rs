//! R214 (GE-05): pruning the game backups gives the same counts and leaves the same files as the TypeScript
//! (packages/core/src/game-backups.identity.test.ts writes the fixture). The store is a fake: nothing real is deleted.

use std::cell::RefCell;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_games::game_backups::*;

const NOW: f64 = 1_800_000_000_000.0;

#[derive(Default)]
struct Fake {
    files: RefCell<Vec<BackupFile>>,
    /// Paths whose removal fails (a file in use).
    stuck: Vec<PathBuf>,
}

impl BackupStore for Fake {
    fn files(&self, _root: &Path) -> Vec<BackupFile> {
        self.files.borrow().clone()
    }
    fn remove(&self, path: &Path) -> bool {
        if self.stuck.iter().any(|p| p == path) {
            return false;
        }
        self.files.borrow_mut().retain(|f| f.path != path);
        true
    }
}

fn text<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or_else(|| panic!("no {k}"))
}

fn num(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

fn items<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    match v.get(k) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

#[test]
fn prune_matches_the_typescript() {
    let text_of = include_str!("../../kesher-core/tests/fixtures/game_backups.jsonl");
    let mut n = 0;
    for line in text_of.lines() {
        let case = Value::parse(line).expect("a case");
        let name = text(&case, "name");
        let files = items(&case, "files")
            .iter()
            .map(|f| BackupFile {
                path: PathBuf::from(format!("root/{}/{}", text(f, "engine"), text(f, "name"))),
                size: num(f, "size").unwrap() as u64,
                time: NOW - num(f, "ageMs").unwrap(),
            })
            .collect();
        let store = Fake { files: RefCell::new(files), stuck: vec![] };
        let limits = PruneLimits { days: num(&case, "days"), max_bytes: num(&case, "maxBytes").map(|b| b as u64) };
        let removed = prune_game_backups(&store, Path::new("root"), limits, NOW);
        assert_eq!(removed as f64, num(&case, "removed").unwrap(), "{name}: removed");
        let mut left: Vec<String> = store
            .files
            .borrow()
            .iter()
            .map(|f| f.path.strip_prefix("root").unwrap().to_string_lossy().replace('\\', "/").trim_start_matches('/').to_string())
            .collect();
        left.sort();
        let want: Vec<&str> = items(&case, "remaining").iter().filter_map(Value::as_str).collect();
        assert_eq!(left, want, "{name}: remaining");
        n += 1;
    }
    assert!(n >= 8);
}

#[test]
fn a_file_in_use_is_left_and_not_counted() {
    let file = |name: &str, age: f64| BackupFile { path: PathBuf::from(format!("root/unity/{name}")), size: 10, time: NOW - age };
    let store = Fake { files: RefCell::new(vec![file("a", 3000.0), file("b", 2000.0), file("c", 1000.0)]), stuck: vec![PathBuf::from("root/unity/a")] };
    let limits = PruneLimits { days: None, max_bytes: Some(10) };
    // `a` cannot go, so its size stays in the total and `b` goes too.
    assert_eq!(prune_game_backups(&store, Path::new("root"), limits, NOW), 2);
    assert_eq!(store.files.borrow().len(), 1);
}

#[test]
fn the_switch_is_off_by_default() {
    let store = Fake::default();
    assert!(!GameBackupsSwitch::default().is_on());
    assert_eq!(GameBackupsSwitch::from_setting(None).prune(&store, Path::new("root"), PruneLimits::default(), NOW), None);
    assert_eq!(GameBackupsSwitch::from_setting(Some("app")).is_on(), false);
    assert_eq!(GameBackupsSwitch::from_setting(Some("rust")).prune(&store, Path::new("root"), PruneLimits::default(), NOW), Some(0));
    assert_eq!((BACKUP_DAYS, BACKUP_MAX_BYTES), (30, 524_288_000));
}
