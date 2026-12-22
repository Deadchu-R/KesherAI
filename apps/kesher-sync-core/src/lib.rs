//! kesher-sync-core: encrypted local store (SQLite + SQLCipher) and an HLC changelog.
//!
//! Every write is a `Change` (table, row, column, value, HLC). Changes go into the append-only
//! `changelog`; the `cells` table keeps the winning value per cell (last-writer-wins by HLC).
//! Applying the same set of changes in any order gives the same `cells`.

pub mod hlc;

use hlc::Hlc;
use rusqlite::{params, Connection};

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS changelog (
    hlc TEXT NOT NULL,
    tbl TEXT NOT NULL,
    row_id TEXT NOT NULL,
    col TEXT NOT NULL,
    value BLOB,
    PRIMARY KEY (hlc, tbl, row_id, col)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS cells (
    tbl TEXT NOT NULL,
    row_id TEXT NOT NULL,
    col TEXT NOT NULL,
    value BLOB,
    hlc TEXT NOT NULL,
    PRIMARY KEY (tbl, row_id, col)
) WITHOUT ROWID;
";

/// One cell write.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Change {
    pub hlc: Hlc,
    pub table: String,
    pub row_id: String,
    pub column: String,
    pub value: Option<Vec<u8>>,
}

pub struct Store {
    conn: Connection,
}

impl Store {
    /// Open (or create) an encrypted database. `key` is 32 raw bytes, passed to SQLCipher as a hex key.
    /// Fails if the key is wrong or the file is not an encrypted database.
    pub fn open(path: &str, key: &[u8; 32]) -> rusqlite::Result<Store> {
        Self::init(Connection::open(path)?, key)
    }

    pub fn open_in_memory(key: &[u8; 32]) -> rusqlite::Result<Store> {
        Self::init(Connection::open_in_memory()?, key)
    }

    fn init(conn: Connection, key: &[u8; 32]) -> rusqlite::Result<Store> {
        let hex: String = key.iter().map(|b| format!("{:02x}", b)).collect();
        conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", hex))?;
        // Forces a read: a wrong key fails here with "file is not a database".
        conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0))?;
        conn.execute_batch(SCHEMA)?;
        Ok(Store { conn })
    }

    /// Record a change; returns true when it became the current value of its cell.
    /// Re-applying a known change is a no-op, so sync can safely repeat.
    pub fn apply(&mut self, c: &Change) -> rusqlite::Result<bool> {
        let tx = self.conn.transaction()?;
        let h = c.hlc.encode();
        let inserted = tx.execute(
            "INSERT OR IGNORE INTO changelog (hlc, tbl, row_id, col, value) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![h, c.table, c.row_id, c.column, c.value],
        )?;
        let mut won = false;
        if inserted > 0 {
            let current: Option<String> = tx
                .query_row(
                    "SELECT hlc FROM cells WHERE tbl = ?1 AND row_id = ?2 AND col = ?3",
                    params![c.table, c.row_id, c.column],
                    |r| r.get(0),
                )
                .ok();
            if current.map_or(true, |cur| h > cur) {
                tx.execute(
                    "INSERT OR REPLACE INTO cells (tbl, row_id, col, value, hlc) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![c.table, c.row_id, c.column, c.value, h],
                )?;
                won = true;
            }
        }
        tx.commit()?;
        Ok(won)
    }

    pub fn get(&self, table: &str, row_id: &str, column: &str) -> Option<Vec<u8>> {
        self.conn
            .query_row(
                "SELECT value FROM cells WHERE tbl = ?1 AND row_id = ?2 AND col = ?3",
                params![table, row_id, column],
                |r| r.get::<_, Option<Vec<u8>>>(0),
            )
            .ok()
            .flatten()
    }

    /// All cells, in a fixed order, for comparing two stores.
    pub fn snapshot(&self) -> rusqlite::Result<Vec<(String, String, String, Option<Vec<u8>>)>> {
        let mut st = self
            .conn
            .prepare("SELECT tbl, row_id, col, value FROM cells ORDER BY tbl, row_id, col")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
        rows.collect()
    }

    /// Changes after `since` (encoded HLC, or "" for all), oldest first, for sending to a peer.
    pub fn changes_since(&self, since: &str) -> rusqlite::Result<Vec<Change>> {
        let mut st = self.conn.prepare(
            "SELECT hlc, tbl, row_id, col, value FROM changelog WHERE hlc > ?1 ORDER BY hlc, tbl, row_id, col",
        )?;
        let rows = st.query_map([since], |r| {
            let h: String = r.get(0)?;
            Ok(Change {
                hlc: Hlc::decode(&h).unwrap_or_else(|| Hlc::new(0, 0, "?")),
                table: r.get(1)?,
                row_id: r.get(2)?,
                column: r.get(3)?,
                value: r.get(4)?,
            })
        })?;
        rows.collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: [u8; 32] = [7; 32];

    fn ch(wall: u64, counter: u32, node: &str, v: &str) -> Change {
        Change {
            hlc: Hlc::new(wall, counter, node),
            table: "notes".into(),
            row_id: "n1".into(),
            column: "title".into(),
            value: Some(v.as_bytes().to_vec()),
        }
    }

    #[test]
    fn hlc_orders_and_roundtrips() {
        let a = Hlc::new(5, 0, "a");
        let b = Hlc::new(5, 1, "a");
        let c = Hlc::new(5, 1, "b");
        assert!(a < b && b < c);
        assert!(a.encode() < b.encode() && b.encode() < c.encode());
        assert_eq!(Hlc::decode(&c.encode()), Some(c));
    }

    #[test]
    fn hlc_tick_and_receive_are_monotonic() {
        let a = Hlc::new(10, 3, "a");
        assert!(a.tick(5) > a);
        assert!(a.tick(20) > a);
        let remote = Hlc::new(30, 2, "b");
        let m = a.receive(&remote, 12);
        assert!(m > a && m > remote);
    }

    #[test]
    fn conflict_resolution_is_order_independent() {
        let changes = vec![ch(1, 0, "a", "one"), ch(3, 0, "b", "three"), ch(3, 0, "a", "three-a"), ch(2, 9, "c", "two")];
        let mut s1 = Store::open_in_memory(&KEY).unwrap();
        let mut s2 = Store::open_in_memory(&KEY).unwrap();
        for c in &changes {
            s1.apply(c).unwrap();
        }
        for c in changes.iter().rev() {
            s2.apply(c).unwrap();
        }
        assert_eq!(s1.snapshot().unwrap(), s2.snapshot().unwrap());
        // Same wall and counter: the larger node id wins.
        assert_eq!(s1.get("notes", "n1", "title"), Some(b"three".to_vec()));
    }

    #[test]
    fn reapplying_a_change_is_a_noop() {
        let mut s = Store::open_in_memory(&KEY).unwrap();
        assert!(s.apply(&ch(1, 0, "a", "x")).unwrap());
        assert!(!s.apply(&ch(1, 0, "a", "x")).unwrap());
        assert_eq!(s.changes_since("").unwrap().len(), 1);
    }

    #[test]
    fn database_file_is_encrypted() {
        let path = std::env::temp_dir().join(format!("kesher-sync-core-test-{}.db", std::process::id()));
        let p = path.to_str().unwrap();
        let _ = std::fs::remove_file(p);
        {
            let mut s = Store::open(p, &KEY).unwrap();
            s.apply(&ch(1, 0, "a", "secret-title-text")).unwrap();
        }
        let raw = std::fs::read(p).unwrap();
        assert!(!raw.starts_with(b"SQLite format 3"));
        assert!(!raw.windows(17).any(|w| w == b"secret-title-text"));
        assert!(Store::open(p, &[9; 32]).is_err());
        let s = Store::open(p, &KEY).unwrap();
        assert_eq!(s.get("notes", "n1", "title"), Some(b"secret-title-text".to_vec()));
        let _ = std::fs::remove_file(p);
    }
}
