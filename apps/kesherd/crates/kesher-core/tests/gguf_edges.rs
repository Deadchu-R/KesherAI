use kesher_core::engines::gguf::{read_gguf_header, GgufHeader, GgufValue};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

struct Fixtures(PathBuf);

impl Fixtures {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "kesher-gguf-edges-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }

    fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    fn read(&self, bytes: &[u8]) -> Option<GgufHeader> {
        read_gguf_header(self.write("header.gguf", bytes)).ok()
    }
}

impl Drop for Fixtures {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn header(version: u32, count: u64) -> Vec<u8> {
    let mut bytes = b"GGUF".to_vec();
    bytes.extend(version.to_le_bytes());
    bytes.extend(0_u64.to_le_bytes());
    bytes.extend(count.to_le_bytes());
    bytes
}

fn string(value: &str) -> Vec<u8> {
    let mut bytes = (value.len() as u64).to_le_bytes().to_vec();
    bytes.extend(value.as_bytes());
    bytes
}

fn entry(bytes: &mut Vec<u8>, key: &str, kind: u32, value: &[u8]) {
    bytes.extend(string(key));
    bytes.extend(kind.to_le_bytes());
    bytes.extend(value);
}

fn array(bytes: &mut Vec<u8>, kind: u32, count: u64, body: &[u8]) {
    let mut value = kind.to_le_bytes().to_vec();
    value.extend(count.to_le_bytes());
    value.extend(body);
    entry(bytes, "array", 9, &value);
}

fn marker(bytes: &mut Vec<u8>) {
    entry(bytes, "marker", 4, &42_u32.to_le_bytes());
}

fn marker_only() -> GgufHeader {
    vec![("marker".into(), GgufValue::Number(42.0))]
}

// Expected results come from running packages/core/src/gguf.ts's readGgufHeader
// against these fixtures. TypeScript's undefined corresponds to a Rust error.
#[test]
fn every_prefix_of_a_header_with_all_scalar_widths_and_a_string_array() {
    let fixtures = Fixtures::new();
    let mut bytes = header(3, 7);
    entry(&mut bytes, "text", 8, &string("word"));
    entry(&mut bytes, "flag", 7, &[1]);
    entry(&mut bytes, "short", 2, &2_u16.to_le_bytes());
    marker(&mut bytes);
    entry(&mut bytes, "long", 10, &3_u64.to_le_bytes());
    array(&mut bytes, 8, 1, &string("token"));
    entry(&mut bytes, "tail", 8, &string(""));

    // The tail forces a read after the array, whose string body is only skipped.
    for end in 0..bytes.len() {
        assert_eq!(fixtures.read(&bytes[..end]), None, "prefix of {end} bytes");
    }
    assert_eq!(
        fixtures.read(&bytes),
        Some(vec![
            ("text".into(), GgufValue::String("word".into())),
            ("flag".into(), GgufValue::Bool(true)),
            ("short".into(), GgufValue::Number(2.0)),
            ("marker".into(), GgufValue::Number(42.0)),
            ("long".into(), GgufValue::U64(3)),
            ("tail".into(), GgufValue::String(String::new())),
        ])
    );
}

#[test]
fn oversized_keys_values_and_entry_counts_fail() {
    let fixtures = Fixtures::new();
    for len in [1024 * 1024_u64, 1024 * 1024 + 1, u64::MAX] {
        let mut key = header(3, 1);
        key.extend(len.to_le_bytes());
        assert_eq!(fixtures.read(&key), None, "key length {len}");

        let mut value = header(3, 1);
        entry(&mut value, "text", 8, &len.to_le_bytes());
        assert_eq!(fixtures.read(&value), None, "value length {len}");
    }
    assert_eq!(fixtures.read(&header(3, u64::MAX)), None);
}

#[test]
fn oversized_array_skips_match_the_reference_byte_budget() {
    let fixtures = Fixtures::new();
    for (kind, count, body) in [
        (12, 2, Vec::new()),
        (8, 1, (1024 * 1024_u64 + 1).to_le_bytes().to_vec()),
    ] {
        let mut last = header(3, 2);
        marker(&mut last);
        array(&mut last, kind, count, &body);
        assert_eq!(fixtures.read(&last), Some(marker_only()), "last array type {kind}");

        // The skip stays under the byte budget. Reading the next key hits EOF.
        let mut followed = header(3, 3);
        marker(&mut followed);
        array(&mut followed, kind, count, &body);
        marker(&mut followed);
        assert_eq!(fixtures.read(&followed), None, "followed array type {kind}");
    }

    let mut missing_length = header(3, 2);
    marker(&mut missing_length);
    array(&mut missing_length, 8, u64::MAX, &string(""));
    assert_eq!(fixtures.read(&missing_length), None);

    // These skips cross the budget before another read can fail.
    for (kind, body) in [(12, Vec::new()), (8, u64::MAX.to_le_bytes().to_vec())] {
        let mut bytes = header(3, 3);
        marker(&mut bytes);
        array(&mut bytes, kind, u64::MAX, &body);
        marker(&mut bytes);
        assert_eq!(fixtures.read(&bytes), Some(marker_only()), "huge array type {kind}");
    }
}

#[test]
fn nested_and_unknown_array_types_skip_zero_bytes() {
    let fixtures = Fixtures::new();
    let mut nested = 4_u32.to_le_bytes().to_vec();
    nested.extend(1_u64.to_le_bytes());
    nested.extend(7_u32.to_le_bytes());

    let mut last = header(3, 2);
    marker(&mut last);
    array(&mut last, 9, 1, &nested);
    assert_eq!(fixtures.read(&last), Some(marker_only()));

    // With another entry declared, the nested descriptor is read as a key length.
    let mut followed = header(3, 3);
    marker(&mut followed);
    array(&mut followed, 9, 1, &nested);
    marker(&mut followed);
    assert_eq!(fixtures.read(&followed), None);

    for kind in [9, u32::MAX] {
        let mut bytes = header(3, 2);
        array(&mut bytes, kind, u64::MAX, &[]);
        marker(&mut bytes);
        assert_eq!(fixtures.read(&bytes), Some(marker_only()), "array type {kind}");
    }
}

#[test]
fn unknown_scalar_returns_the_metadata_read_so_far() {
    let fixtures = Fixtures::new();
    let mut bytes = header(3, u64::MAX);
    marker(&mut bytes);
    entry(&mut bytes, "unknown", u32::MAX, &[]);
    entry(&mut bytes, "tail", 8, &string("ignored"));
    assert_eq!(fixtures.read(&bytes), Some(marker_only()));
}

#[test]
fn magic_is_checked_and_version_is_ignored() {
    let fixtures = Fixtures::new();
    let mut wrong_magic = header(3, 1);
    marker(&mut wrong_magic);
    wrong_magic[0] = 0;
    assert_eq!(fixtures.read(&wrong_magic), None);

    for version in [1, u32::MAX] {
        let mut bytes = header(version, 1);
        marker(&mut bytes);
        assert_eq!(fixtures.read(&bytes), Some(marker_only()), "version {version}");
    }
    // The reader still expects 64-bit counts when it sees version 1.
    assert_eq!(fixtures.read(&header(1, 0)[..16]), None);
}

#[test]
fn split_files_are_read_individually() {
    let fixtures = Fixtures::new();
    let paths: Vec<_> = (0..2_u16)
        .map(|shard| {
            let mut bytes = header(3, 2);
            entry(&mut bytes, "split.no", 2, &shard.to_le_bytes());
            entry(&mut bytes, "split.count", 2, &2_u16.to_le_bytes());
            fixtures.write(&format!("tiny-{:05}-of-00002.gguf", shard + 1), &bytes)
        })
        .collect();
    for (shard, path) in paths.iter().enumerate() {
        assert_eq!(
            read_gguf_header(path).unwrap(),
            vec![
                ("split.no".into(), GgufValue::Number(shard as f64)),
                ("split.count".into(), GgufValue::Number(2.0)),
            ]
        );
    }
}
