//! The vision slot's service (packages/core/src/vision-service.ts): which models are on the computer, the one in use,
//! loading it on its card, asking it, and unloading it. The llama.cpp server and the folders' places are given by
//! [`VisionHost`]; the pure parts are in [`super::vision`].
//! Library only: nothing calls it yet. Downloading a model and the benchmark stay with the app.

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use super::gguf::{list_gguf_files, DEFAULT_GGUF_DEPTH};
use super::vision::*;
use crate::providers::api::Transport;
use crate::websocket::base64;

/// How long the slot stays loaded without a question.
const IDLE_MS: u64 = 10 * 60_000;

/// What the slot's server is started with.
#[derive(Debug, Clone, PartialEq)]
pub struct VisionLoad {
    /// The model file.
    pub model: String,
    /// llama-server's arguments beyond the engine's own.
    pub args: Vec<String>,
    /// The one card it gets; `None` leaves the engine's own choice.
    pub card: Option<u32>,
}

/// What the service is given. As a [`Transport`] it asks the slot's server.
pub trait VisionHost: Transport {
    /// llama-server, once the built-in chat engine is installed.
    fn has_engine(&mut self) -> bool;
    /// Starts a server for one model and returns its address (on this computer) and key.
    fn load(&mut self, load: &VisionLoad) -> Result<(String, String), String>;
    /// Stops the server.
    fn stop(&mut self, reason: &str);
    /// A clock in milliseconds.
    fn now_ms(&mut self) -> u64;
}

/// Where the models are and what the settings say.
pub struct VisionSetup {
    /// The app's models folder.
    pub models: PathBuf,
    /// The vision models' own folder.
    pub dir: PathBuf,
    /// `auto` or a model's id.
    pub choice: String,
    /// The card chosen for vision.
    pub card: Option<u32>,
}

/// The model the Install button would get.
#[derive(Debug, PartialEq)]
pub struct Missing {
    /// The button's id.
    pub install_id: String,
    /// Its name.
    pub name: String,
    /// Its download size.
    pub size_gb: f64,
    /// Where it goes.
    pub place: PathBuf,
}

/// One question.
pub struct Question<'a> {
    /// The instructions.
    pub system: &'a str,
    /// The question.
    pub user: &'a str,
    /// The picture as `(media type, bytes)`.
    pub picture: Option<(&'a str, &'a [u8])>,
    /// The longest answer in tokens.
    pub max_tokens: f64,
}

struct Loaded {
    id: String,
    card: Option<u32>,
    url: String,
    key: String,
}

/// The vision slot.
pub struct VisionService {
    /// Folders and settings.
    pub setup: VisionSetup,
    installed: Vec<String>,
    local: Option<LocalVision>,
    without: Vec<String>,
    loaded: Option<Loaded>,
    used_at: u64,
}

impl VisionService {
    /// A service with nothing loaded.
    pub fn new(setup: VisionSetup) -> Self {
        VisionService { setup, installed: Vec::new(), local: None, without: Vec::new(), loaded: None, used_at: 0 }
    }

    /// A catalog model's `(model, projector)` in its folder.
    fn catalog_files(&self, model: &VisionModel) -> Option<(PathBuf, PathBuf)> {
        let folder = model.repo.split('/').fold(self.setup.dir.clone(), |p, part| p.join(part));
        let names: Vec<String> = fs::read_dir(&folder).ok()?.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect();
        let (weights, projector) = installed_files(model, &names)?;
        Some((folder.join(weights), folder.join(projector)))
    }

    fn files(&self, model: &VisionModel) -> Option<(PathBuf, PathBuf)> {
        match &self.local {
            Some(local) if local_vision_model(local).id == model.id => Some((PathBuf::from(&local.model), PathBuf::from(&local.mmproj))),
            _ => self.catalog_files(model),
        }
    }

    /// Looks again at what is on the computer; returns the catalog models that are installed.
    pub fn refresh(&mut self) -> &[String] {
        self.installed = catalog().iter().filter(|m| self.catalog_files(m).is_some()).map(|m| m.id.clone()).collect();
        let mut seen = HashSet::new();
        let files: Vec<String> = [&self.setup.models, &self.setup.dir]
            .iter()
            .flat_map(|root| list_gguf_files(root, DEFAULT_GGUF_DEPTH))
            .map(|f| f.to_string_lossy().into_owned())
            .filter(|f| seen.insert(f.clone()))
            .collect();
        let (usable, without) = pick_local_vision(&files);
        (self.local, self.without) = (usable.into_iter().next(), without);
        &self.installed
    }

    /// The found model that would be used.
    pub fn local_found(&self) -> Option<&LocalVision> {
        self.local.as_ref()
    }

    /// Known vision models that have no projector.
    pub fn without_projector(&self) -> &[String] {
        &self.without
    }

    /// The model in use.
    pub fn model(&self) -> Option<VisionModel> {
        chosen_model(&self.setup.choice, &self.installed, self.local.as_ref().map(local_vision_model).as_ref())
    }

    /// What to install when there is none.
    pub fn missing(&self) -> Option<Missing> {
        let mut all = catalog();
        let at = all.iter().position(|m| m.id == self.setup.choice).unwrap_or(0);
        (at < all.len()).then(|| {
            let m = all.swap_remove(at);
            Missing { install_id: m.install_id, name: m.name, size_gb: (m.size_gb * 10.0).round() / 10.0, place: self.setup.dir.clone() }
        })
    }

    /// The id of the loaded model.
    pub fn loaded(&self) -> Option<&str> {
        self.loaded.as_ref().map(|l| l.id.as_str())
    }

    /// Loads a model on the chosen card, after stopping what was loaded for another model or card.
    pub fn load(&mut self, host: &mut dyn VisionHost, model: &VisionModel) -> Result<(), String> {
        if self.loaded.as_ref().is_some_and(|l| l.id == model.id && l.card == self.setup.card) {
            return Ok(());
        }
        let (weights, projector) = self.files(model).ok_or_else(|| format!("{} is not installed.", model.name))?;
        self.unload(host);
        if !host.has_engine() {
            return Err("Install the built-in chat engine first (Models → Chat).".into());
        }
        let projector = projector.to_string_lossy().into_owned();
        let load = VisionLoad { model: weights.to_string_lossy().into_owned(), args: vision_args(&projector).map(str::to_string).to_vec(), card: self.setup.card };
        let (url, key) = host.load(&load)?;
        self.loaded = Some(Loaded { id: model.id.clone(), card: self.setup.card, url, key });
        Ok(())
    }

    /// Stops the server, if one runs.
    pub fn unload(&mut self, host: &mut dyn VisionHost) {
        if self.loaded.take().is_some() {
            host.stop("vision model unused");
        }
    }

    /// Unloads after ten minutes without a question; the host calls it from its timer.
    pub fn unload_if_idle(&mut self, host: &mut dyn VisionHost) {
        if host.now_ms().saturating_sub(self.used_at) >= IDLE_MS {
            self.unload(host);
        }
    }

    /// Asks the model in use (`plan`).
    pub fn ask(&mut self, host: &mut dyn VisionHost, question: &Question<'_>, stop: &AtomicBool) -> Result<Answer, String> {
        let model = match self.model() {
            Some(model) => model,
            None => {
                self.refresh();
                self.model().ok_or("No vision model is installed.")?
            }
        };
        self.load(host, &model)?;
        let loaded = self.loaded.as_ref().ok_or("No vision model is installed.")?;
        let picture = question.picture.map(|(mime, data)| (mime, base64(data)));
        let ask = Ask {
            system: Some(question.system),
            user: question.user,
            picture: picture.as_ref().map(|(mime, data)| (*mime, data.as_str())),
            max_tokens: Some(question.max_tokens),
        };
        let request = vision_request(&loaded.url, &loaded.key, &ask);
        self.used_at = host.now_ms();
        let answer = vision_ask(host, &request, stop);
        self.used_at = host.now_ms();
        answer
    }
}
