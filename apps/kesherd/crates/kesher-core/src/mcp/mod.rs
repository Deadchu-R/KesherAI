//! The MCP client (CX1.5, in part): online servers over Streamable HTTP, program servers over stdio (only where a
//! [`ProgramHost`] is given), the saved server list, the approved tool lists' pins, tool calls, resource reads and the
//! `/api/mcp` routes. The same rules as packages/core/src/mcp.ts, mcp-transports.ts and routes/mcp.ts, which stay the
//! ones in use: change both together. Nothing calls it yet. `tests/mcp.rs` and `tests/mcp_stdio.rs` replay CX1.1's
//! recording (tools/identity/fixtures/mcp.ts).
//!
//! Not ported: the sign-in itself (CX3.2; [`SignIns`] is where it plugs in), the tool cache (a packaged server's tools
//! are not offered before it first ran), the connector tools and the schedules. KesherAI's own MCP server is in
//! [`own_server`] and [`own_app`].
//!
//! Stricter than the TypeScript: plain `http` only to this computer; no redirect is followed (the TypeScript follows one
//! within the same origin); on Windows no shell runs a program, and the current folder is not searched for it.

pub mod catalog;
mod http;
mod manager;
pub mod own_app;
pub mod own_server;
mod routes;
pub mod runtimes;
mod stdio;
mod tools;

pub use manager::{Manager, PinChanged, SignIns, State, Status, PIN_CHANGED_TEXT, TURNED_OFF_TEXT};
pub use routes::{handle, Caller};
pub use stdio::{Env, HandAdded, ProgramHost, Timing};
pub use tools::{agent_tools, for_app, result_text, tool_name, AgentTool};

/// Why something was not done.
#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    /// The service wants a sign-in; `insufficient` is a step-up (the sign-in stays).
    NeedsSignIn {
        /// The scopes the service named.
        scope: Option<String>,
        /// A 403 `insufficient_scope`.
        insufficient: bool,
    },
    /// Anything else, as the user reads it.
    Refused(String),
    /// A request that certainly did not reach the server, or was refused before it ran: it is safe to send again.
    NotSent(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Error::NeedsSignIn { insufficient: true, .. } => "This service needs more access than you allowed: sign in again to allow it.",
            Error::NeedsSignIn { .. } => "This service needs you to sign in first.",
            Error::Refused(text) | Error::NotSent(text) => text,
        })
    }
}

impl std::error::Error for Error {}

fn refused(text: impl Into<String>) -> Error {
    Error::Refused(text.into())
}
