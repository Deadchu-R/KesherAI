//! The app's own checks of a caller (K102, K103), as the TypeScript makes them. Library only: nothing in the app asks
//! kesherd to decide yet, and kesherd's own endpoints keep their checks (`auth`). Change both sides together.
//!
//! - [`guards`]: where a request comes from, which web origins may call, guest limits and size limits.
//! - [`app_auth`]: whether a request is let in, and as whom.
//! - [`front`], [`head`], [`streams`]: the whole front over a socket (FG-01, FG-02): nothing listens with it.
//! - [`forward`]: a let-in request passed on to the app and its answer back: nothing calls it.
//! - [`pairing`], [`device_keys`], [`watch_tokens`]: pairing a phone and a watch, and the keys that come of it (DH2.2).
//! - [`watch_approvals`]: what a paired watch is shown and may answer (DH2.2).

pub mod app_auth;
pub mod device_keys;
pub mod forward;
pub mod front;
pub mod guards;
pub mod head;
pub mod pairing;
pub mod streams;
pub mod watch_approvals;
pub mod watch_tokens;
