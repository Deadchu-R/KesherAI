//! Connector sign-ins (CX3.2; approved 29.12, decision 8): the MCP authorization of packages/core/src/mcp-oauth.ts
//! and the holder of its tokens. Change both sides together.
//!
//! - [`tokens`]: the sign-ins in memory only; they stay after the app closes, Stop wipes them.
//! - [`flow`]: discovery, registration, PKCE, `state`, the code and token requests, revocation.
//! - [`listener`]: the one-shot callback on 127.0.0.1.
//! - [`refresh`]: one refresh per server; a rotated token waits until the app has sealed it.
//! - [`link`]: what the app says to hand over, take back and stop (packages/core/src/kesherd-signins.ts).
//! - [`routes`]: `/api/mcp/servers/:id/sign-in` and `sign-out` (routes/mcp.ts). Not mounted.
//!
//! The app reaches [`link`] and [`refresh`] by `port/connectors_sign_ins.rs`. Nothing here writes a file or a log; the sealed `mcp-auth.json` stays the app's.
//! Security notes: docs/security/oauth-signins.md.

pub mod flow;
pub mod link;
pub mod listener;
pub mod refresh;
pub mod routes;
pub mod tokens;
