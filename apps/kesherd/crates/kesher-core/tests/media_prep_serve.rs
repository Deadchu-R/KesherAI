//! MD4.3 (MD-12): the status, result and byte-range answers of `routes/media-prep.ts`. The range table is the output
//! of the TypeScript `parseByteRange`.

use std::fs;

use kesher_core::json::Value;
use kesher_core::media_prep::{parse_byte_range, part_reply, Range, Statuses};

#[test]
fn byte_ranges_as_the_typescript() {
    let table = [
        (None, 10, Range::Whole), (Some(""), 10, Range::Whole), (Some("bytes="), 10, Range::Whole), (Some("bytes=-"), 10, Range::Whole),
        (Some("bytes=0-"), 10, Range::Part(0, 9)), (Some("bytes=0-0"), 10, Range::Part(0, 0)), (Some("bytes=2-5"), 10, Range::Part(2, 5)),
        (Some("bytes=5-2"), 10, Range::Bad), (Some("bytes=9-"), 10, Range::Part(9, 9)), (Some("bytes=10-"), 10, Range::Bad),
        (Some("bytes=-3"), 10, Range::Part(7, 9)), (Some("bytes=-99"), 10, Range::Part(0, 9)), (Some("bytes=-0"), 10, Range::Bad),
        (Some("bytes=3-99"), 10, Range::Part(3, 9)), (Some("bytes=0-1,3-4"), 10, Range::Whole), (Some("Bytes=0-1"), 10, Range::Whole),
        (Some(" bytes=0-1"), 10, Range::Whole), (Some("bytes=99999999999999999999999-"), 10, Range::Bad),
        (Some("bytes=0-99999999999999999999999"), 10, Range::Part(0, 9)), (Some("bytes=-99999999999999999999999"), 10, Range::Part(0, 9)),
        (Some("bytes=0-"), 0, Range::Bad), (Some("bytes=-3"), 0, Range::Bad), (Some("bytes=0-1,3-4"), 0, Range::Whole),
    ];
    for (header, size, want) in table {
        assert_eq!(parse_byte_range(header, size), want, "{header:?} of {size}");
    }
}

#[test]
fn statuses_and_parts() {
    let root = std::env::temp_dir().join(format!("media-prep-serve-{}", std::process::id()));
    let id = "0123456789abcdef0123456789abcdef01234567";
    let dir = root.join(id);
    fs::create_dir_all(&dir).expect("folder");
    let state = |s: &Value| s.get("state").and_then(Value::as_str).map(str::to_string);

    let mut statuses = Statuses::default();
    assert_eq!(statuses.get(&root, "../x"), Err((400, "Not a prep id")));
    assert_eq!(statuses.get(&root, id), Err((404, "Not prepared")));
    let (first, run) = statuses.begin(&dir, id);
    assert!(run);
    assert_eq!(first.write(), format!(r#"{{"id":"{id}","state":"queued","ready":{{"proxy":false,"sprite":false,"peaks":false}}}}"#));
    assert!(!statuses.begin(&dir, id).1);
    statuses.fail(id, "boom");
    assert_eq!(state(&statuses.get(&root, id).expect("status")).as_deref(), Some("error"));
    assert!(statuses.begin(&dir, id).1);
    fs::write(dir.join("status.json"), format!(r#"{{"id":"{id}","state":"done"}}"#)).expect("status");
    let (hit, run) = statuses.begin(&dir, id);
    assert_eq!((state(&hit).as_deref(), run), (Some("done"), false));

    assert_eq!(part_reply(&root, id, "status.json", None), Err((400, "Unknown part")));
    assert_eq!(part_reply(&root, id, "proxy", None), Err((404, "Not ready")));
    fs::write(dir.join("proxy.m4a"), b"0123456789").expect("proxy");
    let part = part_reply(&root, id, "proxy", Some("bytes=2-5")).expect("part");
    assert_eq!((part.status, part.from, part.length), (206, 2, 4));
    assert!(part.headers.contains(&("content-range", "bytes 2-5/10".into())));
    assert!(part.headers.contains(&("content-type", "audio/mp4".into())));
    let bad = part_reply(&root, id, "proxy", Some("bytes=10-")).expect("416");
    assert_eq!((bad.status, bad.length), (416, 0));
    fs::remove_dir_all(&root).expect("own folder");
}
