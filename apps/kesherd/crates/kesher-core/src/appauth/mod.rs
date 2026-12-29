//! The app's own checks of a caller (K102, K103), as the TypeScript makes them. Library only: nothing in the app asks
//! kesherd to decide yet, and kesherd's own endpoints keep their checks (`auth`). Change both sides together.
//!
//! - [`guards`]: where a request comes from, which web origins may call, guest limits and size limits.
//! - [`app_auth`]: whether a request is let in, and as whom.
//! - [`pairing`], [`device_keys`], [`watch_tokens`]: pairing a phone and a watch, and the keys that come of it (DH2.2).

pub mod app_auth;
pub mod device_keys;
pub mod guards;
pub mod pairing;
pub mod watch_tokens;
