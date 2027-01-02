//! The local engines (docs/KESHERD.md, "The second split"): [`supervise`] watches the model servers (K21), [`gpus`] the graphics cards (K127),
//! [`card_owner`] the one owner of the card for local work (MD1.2),
//! [`gpu_guard`] and [`gpu_idle`] the guard (K128), [`heavy`], [`heavy_jobs`], [`heavy_route`], [`heavy_app`] and [`heavy_folder`] heavy work (K129),
//! [`side`] the side and quick engines and the runtimes (K132), [`sdcpp`] the image engine (K130),
//! [`llama_server`] one llama-server process, [`engine_args`] what it may be given, [`app_key`] and [`app_side`] what the app hands it and asks, [`llama_load`] a load's arguments and retries, [`llama_factory`] the on-demand ones and `llama_host` the llama.cpp routes' host over it, [`model_settings`] the settings it hands the app,
//! [`llama_args`] llama-server's arguments (K124), [`moe_offload`] the plan for a MoE model (K124), [`llama_status`] its log (K125),
//! [`comfy_flows`] ComfyUI flows (K133), [`speech`] whisper and [`hebrew_tts`] the voices (K131),
//! [`speech_tools`] transcribe, speak and reading an attached recording,
//! [`router`] which model answers and [`jobs`] the models-per-job card (K136), [`gguf`] GGUF headers and the model folders (K126),
//! [`comfy_jobs`] ComfyUI's jobs and start commands (K134), [`comfy_manager`] its install, start and stop, [`comfy_page`] what
//! its settings page is told, [`comfy_host`] the manager's real programs and downloads and [`comfy_state`] the manager
//! shared with the page (both W-6); [`js`] the JavaScript behaviours they copy,
//! [`vision`] the local vision model and grounding (K135), [`vision_service`] its loading and asking, [`releases`] the engines' downloads on GitHub (K130, K131).

pub mod card_owner;
// With `app_side`: nothing hands a key over yet.
#[cfg_attr(not(test), allow(dead_code))]
pub mod app_key;
// Not mounted (the security review comes first).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) mod app_side;
pub mod comfy_flows;
pub mod comfy_host;
pub mod comfy_jobs;
pub mod comfy_manager;
pub mod comfy_page;
pub mod comfy_state;
pub mod engine_args;
pub mod gguf;
pub mod gpu_guard;
pub mod gpu_idle;
pub mod gpus;
pub mod hebrew_tts;
pub mod heavy;
pub mod heavy_app;
pub mod heavy_folder;
pub mod heavy_jobs;
pub mod heavy_route;
pub mod jobs;
pub mod js;
pub mod llama_args;
pub mod llama_factory;
pub mod llama_load;
// No route uses it yet (the security review comes first).
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) mod llama_host;
pub mod llama_server;
pub mod llama_status;
// With `llama_host`: nothing uses it yet.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) mod model_settings;
pub mod moe_offload;
pub mod releases;
pub mod router;
pub mod run;
pub mod sdcpp;
pub mod sdcpp_install;
pub mod sdcpp_models;
pub mod sdcpp_setup;
pub mod side;
pub mod speech;
pub mod speech_hosts;
pub mod speech_tools;
pub mod supervise;
pub mod vision;
pub mod vision_bench_run;
pub mod vision_install;
pub mod vision_service;
pub mod whisper;
