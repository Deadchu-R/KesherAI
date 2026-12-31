//! The real hosts of the speech tools ([`SpeechHost`]) and of the vision slot ([`VisionHost`]). Programs are run
//! without a shell, the speech program through [`Stt`], llama-server through a [`LlamaFactory`]. Library only: nothing
//! calls it yet. Parts the app still has alone: language detection part by part, and kesherd's own voice.

use std::collections::hash_map::RandomState;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::run::run;
use super::speech::{clean_transcript, cloud_transcribe, timed_transcript, Stt};
use super::speech_tools::{Ran, SpeechHost};
use super::vision_service::{VisionHost, VisionLoad};
use crate::comfy_smoke::{LlamaFactory, LlamaHandle, LlamaSpec};
use crate::net::https::Https;
use crate::providers::api::{HttpRequest, Transport};
use crate::providers::local_link::LoopbackLink;
use crate::providers::transport::Net;

/// The most of a program's output, as the TypeScript's `maxBuffer`.
const MAX_OUTPUT: usize = 8 * 1024 * 1024;
const MODELS: [&str; 3] = ["ivrit-ai-large-v3-turbo.bin", "ggml-large-v3-turbo-q5_0.bin", "ggml-small-q5_1.bin"];

/// The speech tools on this computer.
pub struct SystemSpeechHost {
    pub stt: Stt,
    /// The app's engines folder, where its own FFmpeg is.
    pub engines: PathBuf,
}

impl Transport for SystemSpeechHost {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        Net::system()?.send(request, stop, on_bytes)
    }
}

impl SpeechHost for SystemSpeechHost {
    fn run(&mut self, program: &str, args: &[String], timeout_ms: u64, env: &[(&str, String)]) -> Ran {
        let mut command = Command::new(program);
        command.args(args).envs(env.iter().map(|(k, v)| (*k, v)));
        let stop = AtomicBool::new(false);
        let mut taken = 0;
        let mut count = |piece: &str| {
            taken += piece.len();
            if taken > MAX_OUTPUT {
                stop.store(true, Ordering::SeqCst);
            }
        };
        match run(&mut command, Some(Duration::from_millis(timeout_ms)), &stop, &mut count) {
            // Error 2 is "no such file" on Unix and on Windows.
            Err(e) => Ran { missing: e.contains("(os error 2)"), failed: Some(e), ..Ran::default() },
            Ok(ended) => {
                let failed = (ended.code != Some(0)).then(|| format!("Command failed: {program} {}", args.join(" ")));
                Ran { out: ended.stdout, err: ended.stderr, failed, missing: false }
            }
        }
    }

    fn ffmpeg(&mut self) -> Option<Result<String, String>> {
        crate::media_prep::find_ffmpeg(&self.engines, &|| false).map(|p| Ok(p.to_string_lossy().into_owned()))
    }

    fn local_ready(&mut self) -> bool {
        self.stt.exe.is_file() && MODELS.iter().any(|m| self.stt.models.join(m).metadata().is_ok_and(|f| f.len() > 0))
    }

    fn transcribe(&mut self, audio: &[u8], language: &str, ext: &str, timestamps: bool) -> Result<String, String> {
        let out = self.stt.transcribe(audio, language, ext, timestamps, &[])?;
        Ok(if timestamps { timed_transcript(&out) } else { clean_transcript(&out) })
    }

    fn detect_and_transcribe(&mut self, _wav: &[u8], _timestamps: bool) -> Option<String> {
        None
    }

    fn cloud_transcribe(&mut self, base: &str, key: &str, model: &str, audio: &[u8], language: &str) -> Result<String, String> {
        cloud_transcribe(Https::system()?, base, key, model, audio, Some(language))
    }

    fn own_voice(&mut self, _said: &str, _path: &Path) -> Option<PathBuf> {
        None
    }

    fn new_id(&mut self) -> String {
        format!("{:016x}{:016x}", RandomState::new().hash_one(1), RandomState::new().hash_one(2))
    }

    fn temp_dir(&mut self) -> PathBuf {
        std::env::temp_dir()
    }
}

/// The vision slot over llama.cpp.
pub struct LlamaVisionHost<'a> {
    pub factory: &'a dyn LlamaFactory,
    /// The app's engines folder.
    pub dir: String,
    /// The built-in chat engine's llama-server, when installed.
    pub binary: Option<String>,
    pub version: Option<String>,
    server: Option<Arc<dyn LlamaHandle>>,
    started: Instant,
}

impl<'a> LlamaVisionHost<'a> {
    pub fn new(factory: &'a dyn LlamaFactory, dir: String, binary: Option<String>, version: Option<String>) -> Self {
        LlamaVisionHost { factory, dir, binary, version, server: None, started: Instant::now() }
    }
}

impl Transport for LlamaVisionHost<'_> {
    fn send(&mut self, request: &HttpRequest, stop: &AtomicBool, on_bytes: &mut dyn FnMut(&[u8])) -> Result<u16, String> {
        LoopbackLink.send(request, stop, on_bytes)
    }
}

impl VisionHost for LlamaVisionHost<'_> {
    fn has_engine(&mut self) -> bool {
        self.binary.as_ref().is_some_and(|b| Path::new(b).is_file())
    }

    fn load(&mut self, load: &VisionLoad) -> Result<(String, String), String> {
        // The factory cannot pin a card yet: refuse rather than run on another one.
        if load.card.is_some() {
            return Err("A chosen graphics card for vision works only in the app.".into());
        }
        let binary_path = self.binary.clone().ok_or("Install the built-in chat engine first (Models → Chat).")?;
        let spec = LlamaSpec { label: "vision".into(), dir: self.dir.clone(), binary_path, version: self.version.clone(), port: self.factory.free_port()?, args: load.args.clone(), parallel: 1 };
        let server = self.factory.create(spec);
        self.server = Some(server.clone());
        let endpoint = server.load(&load.model, "reading a picture")?;
        Ok((endpoint.base_url, endpoint.api_key))
    }

    fn stop(&mut self, reason: &str) {
        if let Some(server) = self.server.take() {
            // Nothing to do about a failed stop: the slot is free for the next start either way.
            let _ = server.stop(reason);
        }
    }

    fn now_ms(&mut self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }
}
