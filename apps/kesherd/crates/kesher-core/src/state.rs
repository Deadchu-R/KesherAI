//! kesherd's saved state: one SQLite file (`kesherd.sqlite`) in the data directory the app gives (`--data-dir` or
//! `KESHERD_DATA_DIR`). It holds what must outlive a restart of kesherd; now that is the launcher's restart count and
//! last state, and the task inbox's line.
//!
//! The schema's version is SQLite's `user_version`. [`StateStore::open`] runs the missing [`MIGRATIONS`] in one
//! transaction, and refuses a file from a newer kesherd instead of guessing. An open store holds the file's exclusive
//! lock, so two kesherds never overwrite each other's counts: the second one gets an error.

use std::fmt;
use std::io;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::line_order::LineTask;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

/// The database's file name inside the data directory.
pub const STATE_FILE: &str = "kesherd.sqlite";

/// The schema, one step per version: step N brings a file from version N to N + 1. Only ever add at the end; a step
/// that shipped never changes.
const MIGRATIONS: &[&str] = &[
    // 1: the launcher's totals (always the one row with id 1).
    "CREATE TABLE launcher (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        restarts INTEGER NOT NULL CHECK (restarts >= 0),
        state TEXT NOT NULL,
        updated_at INTEGER NOT NULL
    ) STRICT;",
    // 2: the task inbox's line as the app last sent it (`place`: the order given, which breaks the last tie).
    "CREATE TABLE task_line (
        place INTEGER PRIMARY KEY,
        id TEXT NOT NULL,
        category TEXT,
        guessed INTEGER NOT NULL,
        tapped INTEGER NOT NULL,
        urgent INTEGER NOT NULL,
        rank REAL,
        added_at REAL
    ) STRICT;",
];

/// How long to wait for another kesherd to let go of the file (one that is just closing).
const BUSY_TIMEOUT: Duration = Duration::from_secs(1);

/// Why the state could not be opened, read or written.
#[derive(Debug)]
pub enum StateError {
    /// The data directory could not be made.
    Dir(io::Error),
    /// SQLite failed (locked by another kesherd, not a database, disk full…).
    Sqlite(rusqlite::Error),
    /// The file's schema version is not one this build knows; the file is left as it is.
    UnknownVersion(i64),
}

impl fmt::Display for StateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StateError::Dir(e) => write!(f, "cannot make the data directory: {e}"),
            StateError::Sqlite(e) => write!(f, "{STATE_FILE}: {e}"),
            StateError::UnknownVersion(v) => write!(f, "{STATE_FILE} has schema version {v}, this kesherd knows up to {}", MIGRATIONS.len()),
        }
    }
}

impl std::error::Error for StateError {}

impl From<rusqlite::Error> for StateError {
    fn from(e: rusqlite::Error) -> Self {
        StateError::Sqlite(e)
    }
}

/// The launcher's saved totals.
#[derive(Debug, Clone, PartialEq)]
pub struct LauncherRecord {
    /// Restarts over all of kesherd's runs with this data directory.
    pub restarts: u64,
    /// The last state's name (`LauncherState::as_str`).
    pub state: String,
}

/// The open state database.
#[derive(Debug)]
pub struct StateStore {
    db: Connection,
}

impl StateStore {
    /// Opens (or makes) the database in `dir`, takes its lock and brings its schema up to date.
    pub fn open(dir: &Path) -> Result<Self, StateError> {
        make_dir(dir).map_err(StateError::Dir)?;
        let mut db = Connection::open(dir.join(STATE_FILE))?;
        db.busy_timeout(BUSY_TIMEOUT)?;
        // Exclusive mode keeps the lock that the migration's exclusive transaction takes until the store is dropped.
        db.pragma_update(None, "locking_mode", "EXCLUSIVE")?;
        migrate(&mut db, MIGRATIONS)?;
        Ok(StateStore { db })
    }

    /// The launcher's saved totals; `None` when nothing was saved yet.
    pub fn launcher(&self) -> Result<Option<LauncherRecord>, StateError> {
        let row = self.db.query_row("SELECT restarts, state FROM launcher WHERE id = 1", [], |r| {
            // The table's CHECK keeps the count at zero or more.
            Ok(LauncherRecord { restarts: r.get::<_, i64>(0)?.unsigned_abs(), state: r.get(1)? })
        });
        Ok(row.optional()?)
    }

    /// Saves the launcher's totals.
    pub fn save_launcher(&self, restarts: u64, state: &str) -> Result<(), StateError> {
        let count = i64::try_from(restarts).unwrap_or(i64::MAX);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
        self.db.execute(
            "INSERT INTO launcher (id, restarts, state, updated_at) VALUES (1, ?1, ?2, ?3)
             ON CONFLICT (id) DO UPDATE SET restarts = excluded.restarts, state = excluded.state, updated_at = excluded.updated_at",
            params![count, state, now],
        )?;
        Ok(())
    }

    /// The task inbox's line as last saved, in the order it was given.
    pub fn line(&self) -> Result<Vec<LineTask>, StateError> {
        let mut query = self.db.prepare("SELECT id, category, guessed, tapped, urgent, rank, added_at FROM task_line ORDER BY place")?;
        let rows = query.query_map([], |r| {
            Ok(LineTask { id: r.get(0)?, category: r.get(1)?, guessed: r.get(2)?, tapped: r.get(3)?, urgent: r.get(4)?, rank: r.get(5)?, added_at: r.get(6)? })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Replaces the saved line, all or nothing; a line that did not change is not written again.
    pub fn save_line(&self, tasks: &[LineTask]) -> Result<(), StateError> {
        if self.line()? == tasks {
            return Ok(());
        }
        let tx = self.db.unchecked_transaction()?;
        tx.execute("DELETE FROM task_line", [])?;
        {
            let mut insert = tx.prepare("INSERT INTO task_line (place, id, category, guessed, tapped, urgent, rank, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")?;
            for (place, t) in tasks.iter().enumerate() {
                insert.execute(params![place as i64, t.id, t.category, t.guessed, t.tapped, t.urgent, t.rank, t.added_at])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}

/// Makes the data directory when it is missing (on Unix only its owner may enter it).
fn make_dir(dir: &Path) -> io::Result<()> {
    let mut b = std::fs::DirBuilder::new();
    b.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut b, 0o700);
    b.create(dir)
}

/// Runs the steps after the file's version, all or none of them.
fn migrate(db: &mut Connection, steps: &[&str]) -> Result<(), StateError> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Exclusive)?;
    let version: i64 = tx.pragma_query_value(None, "user_version", |r| r.get(0))?;
    let done = usize::try_from(version).ok().filter(|v| *v <= steps.len()).ok_or(StateError::UnknownVersion(version))?;
    if done < steps.len() {
        for step in &steps[done..] {
            tx.execute_batch(step)?;
        }
        tx.pragma_update(None, "user_version", steps.len() as i64)?;
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A data directory for one test, deleted after it.
    pub(crate) struct TestDir(pub(crate) PathBuf);

    impl TestDir {
        pub(crate) fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kesherd-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            TestDir(dir)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn version(db: &Connection) -> i64 {
        db.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap()
    }

    #[test]
    fn saves_and_reads_back_after_reopening() {
        let dir = TestDir::new("reopen");
        let nested = dir.0.join("a").join("b");
        let store = StateStore::open(&nested).unwrap();
        assert_eq!(version(&store.db), MIGRATIONS.len() as i64);
        assert_eq!(store.launcher().unwrap(), None);
        store.save_launcher(1, "running").unwrap();
        store.save_launcher(2, "backing-off").unwrap();
        drop(store);
        let store = StateStore::open(&nested).unwrap();
        assert_eq!(store.launcher().unwrap(), Some(LauncherRecord { restarts: 2, state: "backing-off".into() }));
    }

    #[test]
    fn keeps_the_task_line_over_a_reopen() {
        let dir = TestDir::new("line");
        let full = LineTask { id: "t-1".into(), category: Some("0a".into()), guessed: true, tapped: true, urgent: true, rank: Some(2.0), added_at: Some(5.0) };
        let line = vec![full, LineTask { id: "t-2".into(), ..LineTask::default() }];
        let store = StateStore::open(&dir.0).unwrap();
        assert!(store.line().unwrap().is_empty());
        store.save_line(&line).unwrap();
        store.save_line(&line).unwrap();
        drop(store);
        let store = StateStore::open(&dir.0).unwrap();
        assert_eq!(store.line().unwrap(), line);
        store.save_line(&line[1..]).unwrap();
        assert_eq!(store.line().unwrap(), line[1..]);
    }

    /// A file of the first schema (a kesherd that shipped) gets the line table and keeps the launcher's count.
    #[test]
    fn upgrades_a_first_schema_file() {
        let dir = TestDir::new("upgrade");
        std::fs::create_dir_all(&dir.0).unwrap();
        let mut db = Connection::open(dir.0.join(STATE_FILE)).unwrap();
        migrate(&mut db, &MIGRATIONS[..1]).unwrap();
        db.execute("INSERT INTO launcher VALUES (1, 4, 'stopped', 0)", []).unwrap();
        drop(db);
        let store = StateStore::open(&dir.0).unwrap();
        assert_eq!(store.launcher().unwrap().unwrap().restarts, 4);
        assert!(store.line().unwrap().is_empty());
    }

    #[test]
    fn migrates_step_by_step_and_keeps_the_data() {
        let mut db = Connection::open_in_memory().unwrap();
        migrate(&mut db, &["CREATE TABLE t (a INTEGER);"]).unwrap();
        db.execute("INSERT INTO t VALUES (7)", []).unwrap();
        let steps = ["CREATE TABLE t (a INTEGER);", "ALTER TABLE t ADD COLUMN b INTEGER NOT NULL DEFAULT 3;"];
        migrate(&mut db, &steps).unwrap();
        migrate(&mut db, &steps).unwrap();
        assert_eq!(version(&db), 2);
        assert_eq!(db.query_row("SELECT a, b FROM t", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap(), (7, 3));
    }

    #[test]
    fn a_failed_migration_changes_nothing() {
        let mut db = Connection::open_in_memory().unwrap();
        assert!(migrate(&mut db, &["CREATE TABLE t (a INTEGER);", "not sql"]).is_err());
        assert_eq!(version(&db), 0);
        assert!(db.prepare("SELECT a FROM t").is_err());
    }

    #[test]
    fn refuses_a_newer_schema_and_a_file_that_is_no_database() {
        let dir = TestDir::new("refuse");
        let store = StateStore::open(&dir.0).unwrap();
        store.db.pragma_update(None, "user_version", 99).unwrap();
        drop(store);
        assert!(matches!(StateStore::open(&dir.0), Err(StateError::UnknownVersion(99))));
        let file = dir.0.join(STATE_FILE);
        let junk = "not a database ".repeat(100);
        std::fs::write(&file, &junk).unwrap();
        assert!(matches!(StateStore::open(&dir.0), Err(StateError::Sqlite(_))));
        assert_eq!(std::fs::read_to_string(&file).unwrap(), junk, "left as it was");
    }

    #[test]
    fn only_one_store_holds_the_file() {
        let dir = TestDir::new("lock");
        let first = StateStore::open(&dir.0).unwrap();
        assert!(matches!(StateStore::open(&dir.0), Err(StateError::Sqlite(_))));
        drop(first);
        assert!(StateStore::open(&dir.0).is_ok());
    }
}
