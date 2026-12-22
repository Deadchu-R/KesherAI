//! kesher-storage: an encrypted local database with a CRDT operation log and an FTS5 view of the messages.
//!
//! - The key comes from a [`KeyProvider`]. The OS keychain (Keychain, Credential Manager, Secret Service) is one
//!   provider; it needs the `keyring` crate, which is not added yet (ask first), so the keychain provider is a
//!   stub of the trait to fill in. [`MemoryKeyProvider`] is for tests.
//! - With the `sqlcipher` feature the file is encrypted (`PRAGMA key`). Without it the pragma is a no-op.
//! - `ops` is append-only (the CRDT log). `messages` and `messages_fts` are materialized from it.

use rusqlite::{params, Connection};

/// Where the database key is provisioned from.
pub trait KeyProvider {
    /// Returns the key (hex or passphrase); creates and stores one on first use.
    fn get_or_create_key(&self, service: &str, account: &str) -> Result<String, String>;
}

/// A fixed key, for tests.
pub struct MemoryKeyProvider(pub String);

impl KeyProvider for MemoryKeyProvider {
    fn get_or_create_key(&self, _service: &str, _account: &str) -> Result<String, String> {
        Ok(self.0.clone())
    }
}

/// One CRDT operation: a Lamport clock plus the replica id order it totally.
#[derive(Debug, Clone, PartialEq)]
pub struct Op {
    pub replica: String,
    pub clock: i64,
    pub kind: String,
    pub chat: String,
    pub msg_id: String,
    pub body: String,
}

pub struct Storage {
    conn: Connection,
}

impl Storage {
    /// Opens (or creates) the database at `path` with the key from `provider`.
    pub fn open(path: &str, provider: &dyn KeyProvider) -> Result<Storage, String> {
        let key = provider.get_or_create_key("kesher", "storage")?;
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        // The key is hex, so quoting it is safe; a quote in a passphrase is rejected.
        if key.contains('\'') {
            return Err("key must not contain a quote".into());
        }
        conn.execute_batch(&format!("PRAGMA key = '{key}';")).map_err(|e| e.to_string())?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS ops (
               replica TEXT NOT NULL, clock INTEGER NOT NULL, kind TEXT NOT NULL,
               chat TEXT NOT NULL, msg_id TEXT NOT NULL, body TEXT NOT NULL,
               PRIMARY KEY (replica, clock));
             CREATE TABLE IF NOT EXISTS messages (
               msg_id TEXT PRIMARY KEY, chat TEXT NOT NULL, body TEXT NOT NULL,
               clock INTEGER NOT NULL, replica TEXT NOT NULL);
             CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(body, msg_id UNINDEXED);",
        )
        .map_err(|e| e.to_string())?; // fails here when the key is wrong
        Ok(Storage { conn })
    }

    /// Appends an op (idempotent) and folds it into the materialized view. Last writer wins by (clock, replica).
    pub fn apply(&self, op: &Op) -> Result<(), String> {
        let e = |x: rusqlite::Error| x.to_string();
        let n = self
            .conn
            .execute(
                "INSERT OR IGNORE INTO ops VALUES (?1,?2,?3,?4,?5,?6)",
                params![op.replica, op.clock, op.kind, op.chat, op.msg_id, op.body],
            )
            .map_err(e)?;
        if n == 0 {
            return Ok(()); // already seen
        }
        let current: Option<(i64, String)> = self
            .conn
            .query_row("SELECT clock, replica FROM messages WHERE msg_id = ?1", [&op.msg_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .ok();
        if let Some((c, r)) = current {
            if (c, r.as_str()) >= (op.clock, op.replica.as_str()) {
                return Ok(()); // an older op arrived late
            }
        }
        match op.kind.as_str() {
            "delete" => {
                self.conn.execute("DELETE FROM messages WHERE msg_id = ?1", [&op.msg_id]).map_err(e)?;
                self.conn.execute("DELETE FROM messages_fts WHERE msg_id = ?1", [&op.msg_id]).map_err(e)?;
            }
            _ => {
                self.conn
                    .execute(
                        "INSERT OR REPLACE INTO messages VALUES (?1,?2,?3,?4,?5)",
                        params![op.msg_id, op.chat, op.body, op.clock, op.replica],
                    )
                    .map_err(e)?;
                self.conn.execute("DELETE FROM messages_fts WHERE msg_id = ?1", [&op.msg_id]).map_err(e)?;
                self.conn
                    .execute("INSERT INTO messages_fts (body, msg_id) VALUES (?1, ?2)", params![op.body, op.msg_id])
                    .map_err(e)?;
            }
        }
        Ok(())
    }

    /// Full-text search over the materialized messages; returns message ids, best match first.
    pub fn search(&self, query: &str) -> Result<Vec<String>, String> {
        let e = |x: rusqlite::Error| x.to_string();
        let mut st = self
            .conn
            .prepare("SELECT msg_id FROM messages_fts WHERE messages_fts MATCH ?1 ORDER BY rank")
            .map_err(e)?;
        let rows = st.query_map([query], |r| r.get::<_, String>(0)).map_err(e)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(e)
    }

    pub fn op_count(&self) -> Result<i64, String> {
        self.conn.query_row("SELECT COUNT(*) FROM ops", [], |r| r.get(0)).map_err(|x| x.to_string())
    }
}
