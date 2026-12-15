//! Local SQLite storage for chats and notes with lexical and semantic chunk search.

mod search;
mod sqlite;

use std::fmt;
use std::path::Path;

use sqlite::{Connection, Statement};

pub use search::{SearchHit, SearchQuery};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub enum Error {
    Invalid(&'static str),
    Library(&'static str),
    Sqlite { code: i32, message: String },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(message) => f.write_str(message),
            Self::Library(message) => write!(f, "SQLite library: {message}"),
            Self::Sqlite { code, message } => write!(f, "SQLite error {code}: {message}"),
        }
    }
}

impl std::error::Error for Error {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i64)]
pub enum Kind {
    Chat = 0,
    Note = 1,
}

impl Kind {
    fn from_sql(value: i64) -> Result<Self> {
        match value {
            0 => Ok(Self::Chat),
            1 => Ok(Self::Note),
            _ => Err(Error::Invalid("unknown document kind")),
        }
    }
}

pub struct Chunk<'a> {
    pub body: &'a str,
    /// When supplied, the embedding is normalized for cosine search.
    pub embedding: Option<&'a [f32]>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Document {
    pub title: String,
    pub chunks: Vec<String>,
}

pub struct Database {
    connection: Connection,
    dimensions: usize,
}

impl Database {
    /// Opens or creates a WAL database with a fixed dimension for one embedding model.
    ///
    /// # Safety
    ///
    /// Both library paths must identify trusted, ABI-compatible native binaries.
    /// Use absolute paths to the SQLite shared library and the sqlite-vec extension.
    pub unsafe fn open(
        path: &Path,
        sqlite_library: &Path,
        vec_extension: &Path,
        dimensions: usize,
    ) -> Result<Self> {
        if !(1..=4_096).contains(&dimensions) {
            return Err(Error::Invalid("embedding dimension must be in 1..=4096"));
        }
        if !vec_extension.is_absolute() {
            return Err(Error::Invalid("sqlite-vec extension path must be absolute"));
        }
        let connection = unsafe { Connection::open(path, sqlite_library, vec_extension)? };
        {
            let wal = connection.prepare("PRAGMA journal_mode = WAL")?;
            if !wal.step()? || !wal.string(0)?.eq_ignore_ascii_case("wal") {
                return Err(Error::Invalid("database requires WAL mode and a file path"));
            }
        }
        connection.exec(
            "PRAGMA foreign_keys = ON; PRAGMA cache_size = -32768; PRAGMA mmap_size = 268435456;",
        )?;
        connection.transaction("BEGIN IMMEDIATE", || {
            connection.exec(include_str!("schema.sql"))?;
            let insert = connection.prepare(
                "INSERT INTO settings (id, dimensions) VALUES (1, ?1) ON CONFLICT(id) DO NOTHING",
            )?;
            insert.integer(1, dimensions as i64)?;
            insert.step()?;
            let stored = connection.prepare("SELECT dimensions FROM settings WHERE id = 1")?;
            if !stored.step()? || stored.int(0) != dimensions as i64 {
                return Err(Error::Invalid("embedding dimension differs from stored dimension"));
            }
            connection.exec(&format!(
                "CREATE VIRTUAL TABLE IF NOT EXISTS chunks_vec USING vec0(
                     embedding float[{dimensions}] distance_metric=cosine
                 )"
            ))
        })?;
        Ok(Self {
            connection,
            dimensions,
        })
    }

    /// Stores a chat or note and atomically replaces its ordered chunks and embeddings.
    pub fn put_document(
        &mut self,
        kind: Kind,
        id: &str,
        title: &str,
        chunks: &[Chunk<'_>],
    ) -> Result<()> {
        if id.is_empty() {
            return Err(Error::Invalid("document ID must be non-empty"));
        }
        self.connection.transaction("BEGIN IMMEDIATE", || {
            let document = self.connection.prepare(
                "INSERT INTO documents (kind, id, title) VALUES (?1, ?2, ?3)
                 ON CONFLICT(kind, id) DO UPDATE SET title = excluded.title",
            )?;
            bind_document(&document, kind, id)?;
            document.text(3, title)?;
            document.step()?;
            let delete = self.connection.prepare(
                "DELETE FROM chunks WHERE kind = ?1 AND document_id = ?2",
            )?;
            bind_document(&delete, kind, id)?;
            delete.step()?;

            let insert = self.connection.prepare(
                "INSERT INTO chunks (kind, document_id, position, body) VALUES (?1, ?2, ?3, ?4)",
            )?;
            let vector = self.connection.prepare(
                "INSERT INTO chunks_vec (rowid, embedding) VALUES (?1, ?2)",
            )?;
            bind_document(&insert, kind, id)?;
            for (position, chunk) in chunks.iter().enumerate() {
                insert.integer(3, position as i64)?;
                insert.text(4, chunk.body)?;
                insert.step()?;
                insert.reset()?;
                if let Some(embedding) = chunk.embedding {
                    let bytes = self.embedding_bytes(embedding)?;
                    vector.integer(1, self.connection.last_insert_rowid())?;
                    vector.blob(2, &bytes)?;
                    vector.step()?;
                    vector.reset()?;
                }
            }
            Ok(())
        })
    }

    /// Retrieves a chat or note with its chunks in storage order.
    pub fn get_document(&self, kind: Kind, id: &str) -> Result<Option<Document>> {
        let rows = self.connection.prepare(
            "SELECT documents.title, chunks.id IS NOT NULL, chunks.body
             FROM documents LEFT JOIN chunks
               ON chunks.kind = documents.kind AND chunks.document_id = documents.id
             WHERE documents.kind = ?1 AND documents.id = ?2 ORDER BY chunks.position",
        )?;
        bind_document(&rows, kind, id)?;
        if !rows.step()? {
            return Ok(None);
        }
        let mut document = Document {
            title: rows.string(0)?,
            chunks: Vec::new(),
        };
        if rows.int(1) != 0 {
            document.chunks.push(rows.string(2)?);
            while rows.step()? {
                document.chunks.push(rows.string(2)?);
            }
        }
        Ok(Some(document))
    }

    /// Deletes a chat or note and all associated lexical and vector entries.
    pub fn delete_document(&mut self, kind: Kind, id: &str) -> Result<bool> {
        let statement = self.connection.prepare(
            "DELETE FROM documents WHERE kind = ?1 AND id = ?2 RETURNING 1",
        )?;
        bind_document(&statement, kind, id)?;
        let deleted = statement.step()?;
        if deleted {
            statement.step()?;
        }
        Ok(deleted)
    }

    fn embedding_bytes(&self, embedding: &[f32]) -> Result<Vec<u8>> {
        if embedding.len() != self.dimensions {
            return Err(Error::Invalid("embedding has the wrong dimension"));
        }
        let norm = embedding
            .iter()
            .map(|&value| f64::from(value).powi(2))
            .sum::<f64>()
            .sqrt();
        if !norm.is_finite() || norm == 0.0 {
            return Err(Error::Invalid("embedding must be finite and non-zero"));
        }
        Ok(embedding
            .iter()
            .flat_map(|&value| ((f64::from(value) / norm) as f32).to_ne_bytes())
            .collect())
    }
}

fn bind_document(statement: &Statement<'_>, kind: Kind, id: &str) -> Result<()> {
    statement.integer(1, kind as i64)?;
    statement.text(2, id)
}
