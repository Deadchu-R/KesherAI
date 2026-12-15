use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use kesher_db::{Chunk, Database, Kind, SearchQuery};

struct Fixture {
    database: PathBuf,
    sqlite: PathBuf,
    vec: PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/kesher-db-tests");
        std::fs::create_dir_all(&dir).unwrap();
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let database = dir.join(format!("{name}-{}-{nonce}.db", std::process::id()));
        let library = |name| PathBuf::from(std::env::var_os(name).expect(name));
        Self {
            database,
            sqlite: library("KESHER_SQLITE_LIBRARY"),
            vec: library("KESHER_VEC_EXTENSION"),
        }
    }

    fn open(&self, dimensions: usize) -> kesher_db::Result<Database> {
        // The test runner chooses locally supplied, trusted native libraries.
        unsafe { Database::open(&self.database, &self.sqlite, &self.vec, dimensions) }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.database);
        for suffix in ["-shm", "-wal"] {
            let mut path = self.database.as_os_str().to_os_string();
            path.push(suffix);
            let _ = std::fs::remove_file(path);
        }
    }
}

#[test]
#[ignore = "requires KESHER_SQLITE_LIBRARY and KESHER_VEC_EXTENSION"]
fn persists_searches_replaces_and_deletes() {
    let fixture = Fixture::new("storage");
    let mut db = fixture.open(3).unwrap();
    let chat = [Chunk { body: "planning שלום", embedding: Some(&[1.0, 0.0, 0.0]) }];
    let note = [
        Chunk { body: "meeting notes", embedding: Some(&[0.0, 1.0, 0.0]) },
        Chunk { body: "planning checklist", embedding: None },
    ];
    db.put_document(Kind::Chat, "same-id", "Chat", &chat).unwrap();
    db.put_document(Kind::Note, "same-id", "Note", &note).unwrap();
    let mut wal = fixture.database.as_os_str().to_os_string();
    wal.push("-wal");
    assert!(PathBuf::from(wal).is_file());
    drop(db);

    assert!(fixture.open(4).is_err());
    let mut db = fixture.open(3).unwrap();
    let note = db.get_document(Kind::Note, "same-id").unwrap().unwrap();
    assert_eq!(note.chunks, ["meeting notes", "planning checklist"]);
    let search = |db: &Database, text, embedding| {
        db.search(SearchQuery { text, embedding, limit: 10 }).unwrap()
    };
    let hits = search(&db, "planning", Some(&[1.0, 0.0, 0.0]));
    assert_eq!(hits[0].kind, Kind::Chat);
    assert!(hits[0].lexical_rank.is_some());
    assert_eq!(hits[0].semantic_rank, Some(1));
    assert_eq!(search(&db, "שלום", None).len(), 1);
    assert_eq!(search(&db, "", Some(&[1.0, 0.0, 0.0])).len(), 2);

    let replacement = [Chunk { body: "invalid", embedding: Some(&[0.0; 3]) }];
    assert!(db.put_document(Kind::Chat, "same-id", "Bad", &replacement).is_err());
    assert_eq!(search(&db, "שלום", None)[0].title, "Chat");
    assert_eq!(search(&db, "", Some(&[1.0, 0.0, 0.0])).len(), 2);

    let replacement = [Chunk { body: "replacement", embedding: None }];
    db.put_document(Kind::Chat, "same-id", "Updated", &replacement).unwrap();
    assert!(search(&db, "שלום", None).is_empty());
    assert_eq!(search(&db, "", Some(&[1.0, 0.0, 0.0])).len(), 1);
    assert!(db.delete_document(Kind::Note, "same-id").unwrap());
    assert!(!db.delete_document(Kind::Note, "same-id").unwrap());
    assert!(search(&db, "planning", Some(&[1.0, 0.0, 0.0])).is_empty());
    assert_eq!(db.get_document(Kind::Chat, "same-id").unwrap().unwrap().title, "Updated");
}

#[test]
#[ignore = "requires native libraries and a release build for timing"]
fn hybrid_50k() {
    const DOCUMENTS: usize = 500;
    const CHUNKS_PER_DOCUMENT: usize = 100;
    const DIMENSIONS: usize = 384;
    const SAMPLES: usize = 200;
    let fixture = Fixture::new("hybrid-50k");
    let mut db = fixture.open(DIMENSIONS).unwrap();
    let mut rng = 1u64;
    let mut embedding = || -> [f32; DIMENSIONS] {
        std::array::from_fn(|_| {
            rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1);
            (rng >> 40) as f32 / (1 << 23) as f32 - 1.0
        })
    };
    let mut queries = Vec::with_capacity(SAMPLES);
    for document in 0..DOCUMENTS {
        let kind = if document % 2 == 0 { Kind::Chat } else { Kind::Note };
        let topic = document % 500;
        let vectors: Vec<_> = (0..CHUNKS_PER_DOCUMENT).map(|_| embedding()).collect();
        let bodies: Vec<_> = (0..CHUNKS_PER_DOCUMENT)
            .map(|position| format!("project update topic{topic} phase{} checklist results", position % 5))
            .collect();
        let chunks: Vec<_> = bodies.iter().zip(&vectors)
            .map(|(body, vector)| Chunk { body, embedding: Some(vector) })
            .collect();
        db.put_document(kind, &document.to_string(), "Project summary", &chunks).unwrap();
        if document < SAMPLES {
            // Half the queries also match one fifth of the corpus through a shared phase term.
            let text = if document % 2 == 0 {
                format!("topic{topic} phase0")
            } else {
                format!("topic{topic}")
            };
            queries.push((text, vectors[0], document.to_string()));
        }
    }
    drop(db);
    let db = fixture.open(DIMENSIONS).unwrap();
    let run = |(text, vector, id): &(String, [f32; DIMENSIONS], String)| {
        let start = Instant::now();
        let hits = db.search(SearchQuery { text, embedding: Some(vector), limit: 10 }).unwrap();
        let elapsed = start.elapsed();
        assert_eq!(&hits[0].document_id, id);
        assert!(hits[0].lexical_rank.is_some() && hits[0].semantic_rank.is_some());
        elapsed
    };
    for query in &queries[..10] {
        run(query);
    }
    let mut times: Vec<_> = queries.iter().map(run).collect();
    times.sort_unstable();
    let median = times[times.len() / 2];
    let p95 = times[times.len() * 95 / 100 - 1];
    let max = times[times.len() - 1];
    println!("50k × {DIMENSIONS} floats, {SAMPLES} hybrid queries: median {median:?}, p95 {p95:?}, max {max:?}");
    assert!(p95 < Duration::from_millis(25), "hybrid search p95 was {p95:?}");
}
