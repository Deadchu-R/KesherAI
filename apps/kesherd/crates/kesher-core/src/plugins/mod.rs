//! JavaScript plugins run by kesherd (CX2.5, docs/RUST_SPLIT.md JSH-01 to JSH-06): the plugin's code stays in a small
//! Node process, kesherd keeps the processes, the permissions, the signatures and the sandbox. A library nothing calls
//! yet: there is no route for [`link`], and the review (docs/security/plugin-host.md) leaves the owner a decision.

pub mod hooks;
pub mod host;
pub mod link;
pub mod permits;
pub mod sandbox;
