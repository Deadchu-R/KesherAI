//! The local engines (docs/KESHERD.md, "The second split"): [`supervise`] watches the model servers (K21), [`gpus`] the graphics cards (K127),
//! [`gpu_guard`] the guard's decisions (K128), [`heavy`] the heavy-job gate (K129),
//! [`side`] the side and quick engines and the runtimes (K132), [`sdcpp`] the image engine (K130).

pub mod gpu_guard;
pub mod gpus;
pub mod heavy;
pub mod sdcpp;
pub mod side;
pub mod supervise;
