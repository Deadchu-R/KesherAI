//! Model providers (docs/KESHERD.md, "The second split"): [`api`] holds the interfaces the other parts build against,
//! [`stream`] reads a model's stream (K153), [`cache`] times the prompt cache and rate limits (K155).

pub mod api;
pub mod cache;
pub mod stream;
