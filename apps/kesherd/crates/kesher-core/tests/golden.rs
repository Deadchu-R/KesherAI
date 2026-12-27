//! Reads the golden fixtures the TypeScript writes (tools/identity/golden.mjs): one `JSON.stringify` line per case. A
//! test of its own brings the reader in with `mod golden;` and compares what its function makes of `in` with `out`.

use std::fs;
use std::path::PathBuf;

use kesher_core::json::Value;

fn folder() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../kesher-core/tests/fixtures")
}

/// The lines of `fixtures/<name>.jsonl`, each as written and as read.
#[allow(dead_code)]
pub fn cases(name: &str) -> Vec<(String, Value)> {
    let text = fs::read_to_string(folder().join(format!("{name}.jsonl"))).expect("a fixture file");
    text.lines().map(|line| (line.to_string(), Value::parse(line).unwrap_or_else(|| panic!("{name}: not JSON: {line}")))).collect()
}

#[test]
fn every_fixture_is_written_back_byte_for_byte() {
    let mut files = 0;
    for entry in fs::read_dir(folder()).expect("the fixtures folder") {
        let path = entry.expect("an entry").path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(".jsonl")) else { continue };
        for (line, value) in cases(name) {
            assert_eq!(value.write(), line, "{name}");
        }
        files += 1;
    }
    assert!(files > 0);
}
