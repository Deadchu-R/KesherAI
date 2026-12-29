//! The list of every connection's models (KS-10), as `listAllModels` in packages/providers/src/registry.ts decides it:
//! who is skipped, whose kept list is shown, what is kept when a connection does not answer. The asking is the
//! caller's (with [`crate::providers::openai_call::list_models`] or its like), who may ask several at once and keeps
//! the deadline given. `tests/provider_calls.rs` replays the recording. A library nothing calls yet.

use crate::json::Value;
use crate::providers::registry::{Listing, ModelLists};

/// What a listing is asked for.
#[derive(Debug, Clone, Copy, Default)]
pub struct Options<'a> {
    /// Connections asked now although a kept list would do.
    pub live: &'a [&'a str],
    /// Connections left out.
    pub disabled: &'a [&'a str],
}

/// The answer.
#[derive(Debug, Default, PartialEq)]
pub struct AllModels {
    /// The models, connection by connection: the kept lists first, then the asked ones.
    pub models: Vec<Value>,
    /// Which connection failed and why.
    pub errors: Vec<(String, String)>,
    /// Shown from a kept list that is old: ask these again behind the scenes and [`ModelLists::remember`].
    pub refresh: Vec<String>,
}

/// Asks a connection for its models, waiting at most the milliseconds given.
pub type Ask<'a> = dyn FnMut(&str, u64) -> Result<Vec<Value>, String> + 'a;

/// Lists over `connections` (id and location). `permitted` is the policy's say (business mode), asked first.
pub fn list_all(
    lists: &mut ModelLists,
    connections: &[(&str, &str)],
    options: Options<'_>,
    timeout_ms: u64,
    now: u64,
    permitted: &dyn Fn(&str) -> bool,
    ask: &mut Ask<'_>,
) -> AllModels {
    let mut out = AllModels::default();
    let mut asked = Vec::new();
    for &(id, location) in connections {
        if !permitted(id) || options.disabled.contains(&id) {
            continue;
        }
        let live = options.live.contains(&id);
        match lists.plan(id, location, timeout_ms, now) {
            Listing::Away(why) => out.errors.push((id.to_string(), why)),
            Listing::Cached { models, refresh } if !live => {
                out.models.extend(models);
                if refresh {
                    out.refresh.push(id.to_string());
                }
            }
            Listing::Ask { wait_ms } => asked.push((id, wait_ms)),
            // A live question keeps the same deadline a kept list's connection would get.
            Listing::Cached { .. } => asked.push((id, timeout_ms.max(15_000))),
        }
    }
    for (id, wait_ms) in asked {
        match ask(id, wait_ms) {
            Ok(models) => {
                lists.remember(id, models.clone(), now);
                out.models.extend(models);
            }
            Err(why) => {
                if !options.live.contains(&id) {
                    out.models.extend(lists.last(id));
                }
                out.errors.push((id.to_string(), why));
            }
        }
    }
    out
}
