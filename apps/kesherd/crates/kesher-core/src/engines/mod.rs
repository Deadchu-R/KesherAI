//! The local engines (docs/KESHERD.md, "The second split"): [`supervise`] watches the model servers (K21), [`gpus`] the graphics cards (K127),
//! [`gpu_guard`] the guard's decisions (K128), [`heavy`] the heavy-job gate (K129),
//! [`side`] the side and quick engines and the runtimes (K132), [`sdcpp`] the image engine (K130),
//! [`llama_args`] llama-server's arguments (K124), [`llama_status`] its log (K125),
//! [`comfy_flows`] ComfyUI flows (K133), [`speech`] whisper and [`hebrew_tts`] the voices (K131).

pub mod comfy_flows;
pub mod gpu_guard;
pub mod gpus;
pub mod hebrew_tts;
pub mod heavy;
pub mod llama_args;
pub mod llama_status;
pub mod sdcpp;
pub mod side;
pub mod speech;
pub mod supervise;
