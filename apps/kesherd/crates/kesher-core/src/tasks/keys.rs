//! The model connections' keys, as the app handed them over (RUST_DECISIONS 2, KS2.1). Held in memory only: nothing
//! here writes, logs or prints a key, and `Debug` tells only how many are held. [`super::app_link`] takes them from the
//! app and empties them when the app says goodbye or stops answering.
//!
//! Each key comes with the connection's id, type and address, and is given only to a connection with the same three: a
//! changed `config.json` cannot send a key somewhere else.

use crate::json::{Value, Wire};
use crate::providers::api::{ProviderConfig, Secret};

/// What a caller says when no app is connected.
pub const APP_CLOSED: &str = "KesherAI is closed, so kesherd has no keys. Open KesherAI and try again.";
/// What a caller says when the app is open and handed over no key for this connection.
pub const NO_KEY: &str = "KesherAI handed over no key for this connection and address.";

/// The most keys held.
const MAX_KEYS: usize = 200;
/// The longest key taken.
const MAX_KEY: usize = 4096;

struct Held {
    id: String,
    kind: String,
    base_url: Option<String>,
    key: Secret,
}

/// The keys of the model connections.
#[derive(Default)]
pub struct Keys(Vec<Held>);

impl std::fmt::Debug for Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Keys({} held)", self.0.len())
    }
}

fn held(value: &Value) -> Option<Held> {
    let text = |name: &str| value.get(name).and_then(Value::as_str).map(str::to_string);
    let key = text("key").filter(|k| !k.is_empty() && k.len() <= MAX_KEY && k.bytes().all(|b| b == b' ' || b.is_ascii_graphic()))?;
    Some(Held { id: text("id")?, kind: text("type")?, base_url: text("baseUrl"), key: Secret::from_value(&Value::text(key))? })
}

impl Keys {
    /// The app's list, `[{"id", "type", "baseUrl"?, "key"}]`; anything else holds no key, and a bad entry is left out.
    pub fn from_value(value: &Value) -> Keys {
        match value {
            Value::Arr(items) => Keys(items.iter().filter_map(held).take(MAX_KEYS).collect()),
            _ => Keys::default(),
        }
    }

    /// No keys.
    pub(super) const fn none() -> Keys {
        Keys(Vec::new())
    }

    /// Whether no key is held.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Puts the held key into a connection read from the settings, in place of what the file has (a sealed text, which
    /// is never sent as a key). A connection without a key stays without one. On an error the connection has no key.
    pub fn fill(&self, config: &mut ProviderConfig) -> Result<(), &'static str> {
        if config.api_key.take().is_none() {
            return Ok(());
        }
        let found = self.0.iter().find(|h| h.id == config.id && h.kind == config.kind && h.base_url == config.base_url);
        config.api_key = Some(found.ok_or(NO_KEY)?.key.clone());
        Ok(())
    }
}
