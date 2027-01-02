//! Local models and media.

use crate::guard::{Group, Src::{Body, Data, Query}};

pub(super) static GROUP: Group = Group {
    owns: &[
        "/v1/engine",
        "/v1/downloads",
        "/v1/model-jobs",
        "/api/models",
        "/api/speech",
        "/api/voice",
        "/api/translate",
        "/api/comfy",
        "/api/downloads",
        "/api/media",
        "/api/vision",
        "/api/engines",
        "/api/light-jobs",
    ],
    rules: &[
        // MD-53 (`port/models_owner.rs`): the model a request names. The route also holds it to the model folders.
        // The engine routes kesherd answers, and the app's side (`port/models_engines.rs`): only with the app's own data
        // folder named.
        ("POST", "/api/engines/llamacpp/load", &[Data, Body("modelPath")]),
        ("GET", "/api/engines/llamacpp", &[Data]),
        ("POST", "/api/engines/llamacpp/stop", &[Data]),
        ("GET", "/api/engines/beside", &[Data]),
        ("POST", "/api/engines/beside/stop", &[Data]),
        ("GET", "/api/engines/app", &[Data]),
        ("POST", "/api/engines/app/key", &[Data]),
        ("DELETE", "/api/engines/app/key", &[Data]),
        ("GET", "/api/engines/app/outbox", &[Data]),
        ("POST", "/api/engines/app/outbox", &[Data]),
        ("POST", "/api/engines/app/load", &[Data, Body("modelPath")]),
        ("POST", "/api/engines/app/stop", &[Data]),
        ("POST", "/api/engines/beside/load", &[Body("modelPath")]),
        ("GET", "/api/models/load-settings", &[Query("path")]),
        ("PUT", "/api/models/load-settings", &[Body("path")]),
        ("POST", "/api/models/fit", &[Body("modelPath")]),
        ("POST", "/api/models/benchmark", &[Body("modelPath")]),
        ("POST", "/api/models/harness", &[Body("modelPath")]),
        ("GET", "/api/models/harness", &[Query("path")]),
        ("POST", "/api/models/calibrate", &[Body("modelPath")]),
        ("PUT", "/api/engines/llamacpp/settings", &[Body("draftModel")]),
        ("POST", "/api/models/setup", &[]),
        ("GET", "/api/models/jobs", &[]),
        // The engine's programs: the paths are inside `args`, and `engine_proc` asks `readable` for each.
        ("GET", "/v1/engine", &[]),
        ("POST", "/v1/engine", &[]),
        ("POST", "/v1/engine/stop", &[]),
        // The download list. A destination in a request is only kept as text; the queue itself asks `may_queue` before it
        // writes one, and leaves every other to the app.
        ("POST", "/v1/downloads", &[]),
        // The models-per-job card: facts in, rows out; no path is taken or read.
        ("POST", "/v1/model-jobs", &[]),
        // The scoring of the model suggestion: names, sizes and numbers the app sends; nothing is opened.
        ("POST", "/api/models/suggest", &[]),
        // Speech, voice and translate (`port/speech.rs`): text and audio in the body; no path is named.
        ("POST", "/api/speech/tts", &[]),
        ("PUT", "/api/speech/tts/hebrew", &[]),
        ("POST", "/api/speech/transcribe", &[]),
        ("POST", "/api/voice/:id/turn", &[]),
        ("POST", "/api/voice/:id/summary", &[]),
        ("POST", "/api/translate", &[]),
        // Public addresses of fixed hosts.
        ("GET", "/api/comfy/live", &[]),
        ("GET", "/api/comfy/jobs", &[]),
        ("PUT", "/api/light-jobs", &[]),
        ("PUT", "/api/engines/load-rules", &[]),
        ("PUT", "/api/engines/auto-setup", &[]),
        ("GET", "/api/downloads/busy", &[]),
        ("GET", "/api/downloads/concurrency", &[]),
        ("GET", "/api/downloads/limit", &[]),
        ("GET", "/api/downloads/parts", &[]),
        ("GET", "/api/downloads/verify-auto", &[]),
        ("GET", "/api/downloads/notify", &[]),
        ("GET", "/api/models/folders", &[]),
        ("PUT", "/api/downloads/busy", &[]),
        ("PUT", "/api/downloads/concurrency", &[]),
        ("PUT", "/api/downloads/limit", &[]),
        ("PUT", "/api/downloads/parts", &[]),
        ("PUT", "/api/downloads/verify-auto", &[]),
        ("PUT", "/api/downloads/notify", &[]),
        ("PUT", "/api/media/encoders", &[]),
        ("PUT", "/api/vision/choice", &[]),
    ],
    runs: &[
        ("model-scan", &["folders.*.folder"]),
        // Writes into the models folders, see `may_download`.
        ("download", &[]),
        ("calibrate-bench", &["model"]),
        ("media-prep", &["source"]),
        // The export reads its inputs and writes one new file into `folder`; the test and the benchmark take no path.
        ("media-export", &["inputs.*", "folder"]),
        ("encoder-test", &[]),
        ("encoder-bench", &[]),
        // `model_files` holds them to the app's models folder and the folders `config.json` lists.
        ("models-delete", &["path"]),
        ("models-move", &["from"]),
        // The voice runs take names and data only, and kesherd derives their folders.
        ("whisper", &[]),
        ("voice-say", &[]),
        ("system-voice", &[]),
    ],
};
