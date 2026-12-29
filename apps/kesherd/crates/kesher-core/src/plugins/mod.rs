//! JavaScript plugins run by kesherd (CX2.5, docs/RUST_SPLIT.md JSH-01 to JSH-06): the plugin's code stays in a small
//! Node process, kesherd keeps the processes, the permissions, the signatures and the sandbox. A library nothing calls
//! yet: nothing is enabled before the security review (JSH-05) and the app's setting (JSH-06).

pub mod hooks;
pub mod host;
pub mod permits;
pub mod sandbox;
