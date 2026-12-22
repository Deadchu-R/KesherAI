//! Argon2id key derivation (64 MiB, 3 passes, 1 lane: above the OWASP minimum of 19 MiB / 2 passes).

use argon2::{Algorithm, Argon2, Params, Version};
use zeroize::Zeroize;

pub const SALT_LEN: usize = 16;
pub const KEY_LEN: usize = 32;
const MEMORY_KIB: u32 = 64 * 1024;
const PASSES: u32 = 3;
const LANES: u32 = 1;

/// A 32-byte key, wiped from memory on drop.
pub struct Key([u8; KEY_LEN]);

impl Key {
    /// Lowercase hex, for SQLCipher's `x'...'` raw-key syntax.
    pub fn hex(&self) -> String {
        self.0.iter().map(|b| format!("{b:02x}")).collect()
    }

    pub fn as_bytes(&self) -> &[u8; KEY_LEN] {
        &self.0
    }
}

impl Drop for Key {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

/// A fresh random salt.
pub fn new_salt() -> Result<[u8; SALT_LEN], String> {
    let mut s = [0u8; SALT_LEN];
    getrandom::getrandom(&mut s).map_err(|e| e.to_string())?;
    Ok(s)
}

/// Derives the vault key from a passphrase and salt with Argon2id.
pub fn derive_key(passphrase: &[u8], salt: &[u8]) -> Result<Key, String> {
    if salt.len() < 8 {
        return Err("salt too short".into());
    }
    let params = Params::new(MEMORY_KIB, PASSES, LANES, Some(KEY_LEN)).map_err(|e| e.to_string())?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; KEY_LEN];
    argon.hash_password_into(passphrase, salt, &mut out).map_err(|e| e.to_string())?;
    Ok(Key(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_input_same_key_different_salt_different_key() {
        let a = derive_key(b"pw", &[1u8; SALT_LEN]).unwrap();
        let b = derive_key(b"pw", &[1u8; SALT_LEN]).unwrap();
        let c = derive_key(b"pw", &[2u8; SALT_LEN]).unwrap();
        assert_eq!(a.hex(), b.hex());
        assert_ne!(a.hex(), c.hex());
        assert_eq!(a.hex().len(), 64);
    }
}
