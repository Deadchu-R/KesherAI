use kesher_storage::{MemoryKeyProvider, Op, Storage};

fn op(replica: &str, clock: i64, kind: &str, id: &str, body: &str) -> Op {
    Op { replica: replica.into(), clock, kind: kind.into(), chat: "c".into(), msg_id: id.into(), body: body.into() }
}

fn tmp(name: &str) -> String {
    let p = std::env::temp_dir().join(format!("kesher-storage-{}-{name}.db", std::process::id()));
    let _ = std::fs::remove_file(&p);
    p.to_string_lossy().into_owned()
}

#[test]
fn ops_materialize_and_search() {
    let path = tmp("a");
    let s = Storage::open(&path, &MemoryKeyProvider("k1".into())).unwrap();
    s.apply(&op("r1", 1, "put", "m1", "hello encrypted world")).unwrap();
    s.apply(&op("r2", 2, "put", "m2", "shalom olam")).unwrap();
    s.apply(&op("r1", 3, "put", "m1", "edited text")).unwrap();
    s.apply(&op("r1", 1, "put", "m1", "hello encrypted world")).unwrap(); // duplicate
    assert_eq!(s.op_count().unwrap(), 3);
    assert!(s.search("hello").unwrap().is_empty());
    assert_eq!(s.search("edited").unwrap(), vec!["m1"]);
    s.apply(&op("r2", 4, "delete", "m2", "")).unwrap();
    assert!(s.search("shalom").unwrap().is_empty());
    let _ = std::fs::remove_file(path);
}

#[cfg(feature = "sqlcipher")]
#[test]
fn wrong_key_is_rejected() {
    let path = tmp("b");
    Storage::open(&path, &MemoryKeyProvider("right".into())).unwrap();
    assert!(Storage::open(&path, &MemoryKeyProvider("wrong".into())).is_err());
    let _ = std::fs::remove_file(path);
}
