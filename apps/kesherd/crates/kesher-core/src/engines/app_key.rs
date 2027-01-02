//! The key the on-device engines ask of their callers, as the app handed it over (RUST_DECISIONS 2: from the app, in
//! memory only; nothing here writes, logs or prints it). The app makes it anew each time it starts. It is dropped when
//! the app says goodbye, and counts no longer once the app has been silent for [`LEASE`].

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// How long a key counts after the app was last heard.
pub const LEASE: Duration = Duration::from_secs(60);

/// What a load says without a key.
pub const NO_KEY: &str = "KesherAI is closed, so the engine has no key. Open KesherAI and try again.";

#[derive(Default)]
pub struct AppKey(Mutex<Option<(String, Instant)>>);

impl std::fmt::Debug for AppKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(if self.get().is_some() { "AppKey(held)" } else { "AppKey(none)" })
    }
}

impl AppKey {
    fn held(&self) -> MutexGuard<'_, Option<(String, Instant)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes a key: 32 to 200 letters, digits, `-` or `_`. `false`: not taken.
    pub fn set(&self, key: &str) -> bool {
        let ok = (32..=200).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if ok {
            *self.held() = Some((key.to_string(), Instant::now()));
        }
        ok
    }

    /// The app was heard from. A key that has already run out stays gone.
    pub fn renew(&self) {
        let mut held = self.held();
        match held.as_mut() {
            Some((_, at)) if at.elapsed() < LEASE => *at = Instant::now(),
            _ => *held = None,
        }
    }

    /// The app said goodbye.
    pub fn forget(&self) {
        *self.held() = None;
    }

    /// The key, while it counts.
    pub fn get(&self) -> Option<String> {
        self.held().as_ref().filter(|(_, at)| at.elapsed() < LEASE).map(|(key, _)| key.clone())
    }

    #[cfg(test)]
    fn age(&self, by: Duration) {
        if let Some((_, at)) = self.held().as_mut() {
            *at -= by;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_the_apps_and_ends_with_it() {
        let key = AppKey::default();
        let made = "a".repeat(48);
        for bad in ["", "short", &"a b".repeat(20), &"a\n".repeat(20), &"a".repeat(201)] {
            assert!(!key.set(bad), "{bad:?}");
        }
        assert!(key.set(&made) && key.get() == Some(made.clone()));
        assert_eq!(format!("{key:?}"), "AppKey(held)");
        key.forget();
        assert_eq!(key.get(), None);
        assert!(key.set(&made));
        key.age(LEASE);
        assert_eq!(key.get(), None);
        key.renew();
        assert_eq!(key.get(), None);
    }
}
