//! The model connections' keys of the hosted chats (RUST_DECISIONS 2, KS2.1), on a channel of their own: the app hands
//! them over while kesherd holds the chat turns, with or without the task engine. Held in memory only
//! ([`crate::tasks::app_link::AppLink`]); dropped when the app says goodbye, stops answering or takes the turns back.

use std::path::Path;
use std::sync::Once;
use std::time::Duration;

use crate::json::Value;
use crate::tasks::app_link::AppLink;

/// The channel of `POST /v1/turn-keys`: what the hosted chats' models ask for a key ([`super::chat::Env::system`]).
pub static TURN_APP: AppLink = AppLink::new();

/// How often the keys of an app that stopped answering are looked for.
const SWEEP: Duration = Duration::from_secs(2);

/// One turn of the app: `{"hello"?, "keys"?, "bye"?}`; no other member is taken, and it never waits, as the caller
/// holds the chat turns of `data` meanwhile.
pub(crate) fn exchange(data: &Path, body: &Value) -> Vec<Value> {
    static SWEEPER: Once = Once::new();
    SWEEPER.call_once(|| {
        std::thread::spawn(|| loop {
            std::thread::sleep(SWEEP);
            TURN_APP.sweep();
        });
    });
    // A new app, once per connection: the keys go with the turns when they are given back.
    if matches!(body.get("hello"), Some(Value::Bool(true))) {
        crate::port::on_give_back(data, Box::new(forget));
    }
    let taken = ["hello", "bye", "keys"].iter().filter_map(|k| body.get(k).map(|v| ((*k).to_string(), v.clone()))).collect();
    TURN_APP.exchange(&Value::Obj(taken), Duration::ZERO)
}

fn forget() {
    TURN_APP.exchange(&Value::Obj(vec![("bye".to_string(), Value::Bool(true))]), Duration::ZERO);
}
