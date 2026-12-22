//! kesher-rpc: JSON-RPC 2.0 over a local Unix domain socket or Windows Named Pipe (KesherAI Rust core, M1).
//!
//! Local only by design: there is no TCP code in this crate, so the core never opens a network port.

pub mod protocol;
pub mod transport;

pub use protocol::{Handler, Router, RpcError};
pub use transport::{connect_stream, default_endpoint, serve_connection, Client, Listener, StopHandle};
