//! The local engines (docs/KESHERD.md, "The second split"): [`supervise`] watches the model servers (K21), [`gpus`] the graphics cards (K127).

pub mod gpus;
pub mod supervise;
