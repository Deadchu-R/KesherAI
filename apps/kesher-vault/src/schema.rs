//! The vault schema. Five core tables, an FTS5 index over jobs and a sqlite-vec table for embeddings.

use rusqlite::Connection;

/// The 5 core tables.
pub const CORE_TABLES: [&str; 5] = ["profile", "experiences", "jobs", "applications", "documents"];

pub const SCHEMA_VERSION: i64 = 1;

/// Embedding size (multilingual-e5-small class models; Hebrew + English).
pub const EMBEDDING_DIMS: usize = 384;

/// Registers sqlite-vec for every connection opened afterwards (safe to call more than once).
pub fn register_vec_extension() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| unsafe {
        rusqlite::ffi::sqlite3_auto_extension(Some(std::mem::transmute(sqlite_vec::sqlite3_vec_init as *const ())));
    });
}

const DDL: &str = "
CREATE TABLE IF NOT EXISTS profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  full_name TEXT NOT NULL DEFAULT '',
  headline TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  languages TEXT NOT NULL DEFAULT '[]',
  preferences TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS experiences (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('job','project','education','skill','achievement')),
  title TEXT NOT NULL,
  organization TEXT NOT NULL DEFAULT '',
  start_date TEXT,
  end_date TEXT,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  company TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  score REAL,
  fetched_at INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (source, external_id)
);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'saved'
    CHECK (status IN ('saved','drafted','applied','interview','offer','rejected','withdrawn')),
  applied_at INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS applications_job ON applications(job_id);
CREATE INDEX IF NOT EXISTS applications_status ON applications(status);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  application_id INTEGER REFERENCES applications(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cv','cover_letter','other')),
  name TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE VIRTUAL TABLE IF NOT EXISTS jobs_fts USING fts5(
  title, company, description, content='jobs', content_rowid='id', tokenize='unicode61'
);
CREATE TRIGGER IF NOT EXISTS jobs_ai AFTER INSERT ON jobs BEGIN
  INSERT INTO jobs_fts(rowid, title, company, description) VALUES (new.id, new.title, new.company, new.description);
END;
CREATE TRIGGER IF NOT EXISTS jobs_ad AFTER DELETE ON jobs BEGIN
  INSERT INTO jobs_fts(jobs_fts, rowid, title, company, description) VALUES ('delete', old.id, old.title, old.company, old.description);
END;
CREATE TRIGGER IF NOT EXISTS jobs_au AFTER UPDATE ON jobs BEGIN
  INSERT INTO jobs_fts(jobs_fts, rowid, title, company, description) VALUES ('delete', old.id, old.title, old.company, old.description);
  INSERT INTO jobs_fts(rowid, title, company, description) VALUES (new.id, new.title, new.company, new.description);
END;

CREATE TABLE IF NOT EXISTS embedding_owner (
  rowid INTEGER PRIMARY KEY,
  owner_table TEXT NOT NULL CHECK (owner_table IN ('jobs','experiences')),
  owner_id INTEGER NOT NULL,
  UNIQUE (owner_table, owner_id)
);
";

/// Creates everything that is missing and records the schema version.
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(DDL)?;
    // Embeddings of jobs and experiences; `embedding_owner.rowid` matches the vec0 rowid.
    let vec_ddl = format!("CREATE VIRTUAL TABLE IF NOT EXISTS embeddings USING vec0(embedding float[{}]);", EMBEDDING_DIMS);
    conn.execute_batch(&vec_ddl)?;
    conn.execute_batch(&format!("PRAGMA user_version = {};", SCHEMA_VERSION))?;
    conn.execute("INSERT OR IGNORE INTO profile (id) VALUES (1)", [])?;
    Ok(())
}
