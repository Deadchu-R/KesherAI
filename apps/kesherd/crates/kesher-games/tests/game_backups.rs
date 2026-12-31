use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kesher_base::json::Value;
use kesher_games::game_backups::{prune_game_backups, PruneOptions, BACKUP_DAYS, BACKUP_MAX_BYTES};

const GOLDEN: &str = include_str!("../../kesher-core/tests/fixtures/game_backups.jsonl");

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn matches_typescript_pruning() {
    assert_eq!(BACKUP_DAYS, 30);
    assert_eq!(BACKUP_MAX_BYTES, 500 * 1024 * 1024);
    let parent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../../.kesher-tmp");
    fs::create_dir_all(&parent).unwrap();
    let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let folder = parent.join(format!("game-backups-rust-{}-{nonce}", std::process::id()));
    fs::create_dir(&folder).unwrap();
    let scratch = Scratch(folder);

    assert!(!GOLDEN.trim().is_empty());
    for (index, line) in GOLDEN.lines().enumerate() {
        let mut case = Value::parse(line).unwrap();
        let name = case.get("name").and_then(Value::as_str).unwrap().to_owned();
        let folder = scratch.0.join(index.to_string());
        fs::create_dir(&folder).unwrap();
        let root = case.get("root").and_then(Value::as_str).unwrap();
        let options = case.get("options").unwrap();
        let number = |key| options.get(key).and_then(Value::as_f64);
        let now = number("now").unwrap();
        let Value::Arr(files) = case.get("files").unwrap() else {
            panic!("missing files for {name}");
        };
        let mut paths = Vec::new();
        for file in files {
            let Value::Arr(fields) = file else {
                panic!("invalid file for {name}");
            };
            let relative = fields[0].as_str().unwrap();
            let age = fields[1].as_f64().unwrap();
            let size = fields[2].as_f64().unwrap() as u64;
            let path = folder.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let file = File::create(&path).unwrap();
            file.set_len(size).unwrap();
            file.set_modified(UNIX_EPOCH + Duration::from_millis((now - age) as u64))
                .unwrap();
            paths.push((relative, path));
        }

        let removed = prune_game_backups(
            &folder.join(root),
            PruneOptions {
                now: Some(now),
                days: number("days"),
                max_bytes: number("maxBytes"),
            },
        );
        let remaining = paths
            .into_iter()
            .filter(|(_, path)| path.symlink_metadata().is_ok())
            .map(|(relative, _)| Value::text(relative))
            .collect();
        let result = Value::Obj(vec![
            ("removed".into(), Value::number(removed as f64)),
            ("remaining".into(), Value::Arr(remaining)),
        ]);
        let Value::Obj(fields) = &mut case else {
            panic!("invalid case {name}");
        };
        fields.last_mut().unwrap().1 = result;
        assert_eq!(case.write(), line, "{name}");
    }
}
