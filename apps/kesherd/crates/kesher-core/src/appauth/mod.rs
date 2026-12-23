//! The app's own checks of a caller (K102, K103), as the TypeScript makes them. Library only: nothing in the app asks
//! kesherd to decide yet, and kesherd's own endpoints keep their checks (`auth`). Change both sides together.
//!
//! - [`guards`]: where a request comes from, which web origins may call, guest limits and size limits.
//! - [`app_auth`]: whether a request is let in, and as whom.

pub mod app_auth;
pub mod guards;
