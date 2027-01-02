//! JavaScript plugins run by kesherd (CX2.5, docs/RUST_SPLIT.md JSH-01 to JSH-06): the plugin's code stays in a small
//! Node process, kesherd keeps the processes, the permissions, the signatures and the sandbox. The app reaches [`link`]
//! by `port/connectors_plugins.rs`, only while kesherd holds the connectors group, which it does not offer to yet
//! (docs/security/plugin-host.md). Nothing in kesherd runs [`hooks`] yet.

pub mod approved_hooks;
pub mod hooks;
pub mod host;
pub mod link;
pub mod permits;
pub mod sandbox;
