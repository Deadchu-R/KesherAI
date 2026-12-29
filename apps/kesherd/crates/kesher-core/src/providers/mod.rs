//! Model providers (docs/KESHERD.md, "The second split"): [`api`] holds the interfaces the other parts build against,
//! [`stream`] reads a model's stream (K153), [`cache`] times the prompt cache and rate limits (K155),
//! [`openai_request`] and [`openai_stream`] speak to OpenAI-compatible servers (K149, K150),
//! [`anthropic_request`] and [`anthropic_stream`] to Anthropic (K151, K152),
//! [`batch`] has the batch and search payloads (K157),
//! [`registry`] the connections, their presets and the model switch (K154),
//! [`local`] the external local engine and ComfyUI (K156), [`comfy_video`] ComfyUI's clips and uploads,
//! [`local_link`] its loopback transport, ComfyUI's progress socket and the image interface (K156),
//! [`transport`] the calls to real servers, over verified TLS or to this computer (K24),
//! [`openai_call`] a whole call to an OpenAI-compatible server, [`listing`] every connection's models and
//! [`openrouter_free`] OpenRouter's free count (KS-10).

pub mod anthropic_request;
pub mod anthropic_stream;
pub mod api;
pub mod batch;
pub mod cache;
pub mod comfy_video;
pub mod local;
pub mod listing;
pub mod local_link;
pub mod openai_call;
pub mod openai_request;
pub mod openai_stream;
pub mod openrouter_free;
pub mod registry;
pub mod stream;
pub mod transport;
