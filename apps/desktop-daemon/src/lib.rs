//! Mode B desktop daemon protocol core. Mirrors packages/shared/src/desktop-bridge.ts.
//!
//! - `pairing`: the QR URI (host, port, pinned certificate SHA-256, one-time code, expiry).
//! - `prune`: shrinks a UI Automation tree to what the agent can act on.
//! - `agui`: AG-UI events as JSON, framed for SSE or a WebSocket text message.
//! - `approval`: the server-side approval gate every action passes before it runs.

pub mod agui;
pub mod approval;
pub mod pairing;
pub mod prune;

/// Wire version of the pairing QR and the events.
pub const VERSION: u32 = 1;
