//! `kesher-vault`: the encrypted career vault (profile, experience, jobs, applications, documents).
//!
//! - [`kdf`]: Argon2id turns a passphrase and a random salt into a 32-byte SQLCipher key.
//! - [`schema`]: the 5 core tables, the FTS5 index over jobs and the sqlite-vec embedding table.
//! - [`Vault`]: opens (or creates) the encrypted file and applies the schema.

pub mod kdf;
pub mod schema;

use rusqlite::Connection;
use std::path::Path;

/// Errors from opening or migrating the vault.
#[derive(Debug)]
pub enum VaultError {
    Sql(rusqlite::Error),
    Io(std::io::Error),
    Kdf(String),
    /// The key did not open the file (wrong passphrase or not a vault).
    WrongKey,
}

impl From<rusqlite::Error> for VaultError {
    fn from(e: rusqlite::Error) -> Self {
        VaultError::Sql(e)
    }
}

impl From<std::io::Error> for VaultError {
    fn from(e: std::io::Error) -> Self {
        VaultError::Io(e)
    }
}

/// An open, unlocked vault.
pub struct Vault {
    pub conn: Connection,
}

impl Vault {
    /// Opens `path` with a key derived from `passphrase`. The 16-byte salt lives next to the database in
    /// `<path>.salt` (it is not secret); it is created on first use.
    pub fn open(path: &Path, passphrase: &str) -> Result<Vault, VaultError> {
        let salt_path = path.with_extension("salt");
        let salt = if salt_path.exists() {
            std::fs::read(&salt_path)?
        } else {
            let s = kdf::new_salt().map_err(VaultError::Kdf)?;
            std::fs::write(&salt_path, s)?;
            s.to_vec()
        };
        let key = kdf::derive_key(passphrase.as_bytes(), &salt).map_err(VaultError::Kdf)?;
        Self::open_with_key(path, &key)
    }

    /// Opens `path` with a raw 32-byte key.
    pub fn open_with_key(path: &Path, key: &kdf::Key) -> Result<Vault, VaultError> {
        schema::register_vec_extension();
        let conn = Connection::open(path)?;
        // SQLCipher raw-key syntax x'<64 hex>': no second KDF inside SQLCipher, Argon2id already did it.
        conn.execute_batch(&format!("PRAGMA key = \"x'{}'\";", key.hex()))?;
        // The first read fails here if the key is wrong.
        conn.query_row("SELECT count(*) FROM sqlite_master", [], |r| r.get::<_, i64>(0))
            .map_err(|_| VaultError::WrongKey)?;
        conn.execute_batch("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;")?;
        schema::migrate(&conn)?;
        Ok(Vault { conn })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_all_core_tables_and_rejects_wrong_key() {
        let dir = std::env::temp_dir().join(format!("kesher-vault-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("vault.db");
        {
            let v = Vault::open(&path, "correct horse").unwrap();
            for t in schema::CORE_TABLES {
                let n: i64 = v
                    .conn
                    .query_row("SELECT count(*) FROM sqlite_master WHERE name = ?1", [t], |r| r.get(0))
                    .unwrap();
                assert_eq!(n, 1, "missing table {t}");
            }
            let ver: String = v.conn.query_row("SELECT vec_version()", [], |r| r.get(0)).unwrap();
            assert!(!ver.is_empty());
        }
        assert!(matches!(Vault::open(&path, "wrong"), Err(VaultError::WrongKey)));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
