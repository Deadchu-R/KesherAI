//! Which video encoder to use (packages/core/src/video-encoder.ts `EncoderPicker`): the card encoders FFmpeg lists
//! for this system are each tried once, and one that fails later is not picked again.
//! Library only: nothing calls it yet, the app picks and names the encoder in its requests.

use std::collections::HashSet;

use crate::media_export::{hardware_order_of, listed_encoders, probe_args};
use crate::media_prep::{strings, ENCODERS};

/// The picker of one computer. `run` runs FFmpeg and gives its output, or `None` when it failed.
pub struct EncoderPicker<'a> {
    run: &'a mut dyn FnMut(&[String]) -> Option<String>,
    platform: &'a str,
    found: Option<Vec<(&'static str, bool)>>,
    broken: HashSet<&'static str>,
}

impl<'a> EncoderPicker<'a> {
    /// `platform` as Node names it (`win32`, `darwin`, `linux`).
    pub fn new(platform: &'a str, run: &'a mut dyn FnMut(&[String]) -> Option<String>) -> Self {
        EncoderPicker { run, platform, found: None, broken: HashSet::new() }
    }

    /// The card encoders that were tried, and whether each worked. One at a time: two starting together can both fail.
    pub fn tried(&mut self) -> &[(&'static str, bool)] {
        if self.found.is_none() {
            let mut out = Vec::new();
            if let Some(text) = (self.run)(&strings(&["-hide_banner", "-encoders"])) {
                let listed = listed_encoders(&text);
                for id in hardware_order_of(self.platform).iter().filter(|e| listed.contains(e)) {
                    out.push((*id, (self.run)(&probe_args(id)).is_some()));
                }
            }
            self.found = Some(out);
        }
        self.found.as_deref().unwrap_or_default()
    }

    /// The encoder for a setting (`auto` or an encoder's name): x264 unless the card's one works.
    pub fn pick(&mut self, setting: &str) -> &'static str {
        if setting == "libx264" {
            return "libx264";
        }
        self.tried();
        let mut works = self.found.iter().flatten().filter(|(id, ok)| *ok && !self.broken.contains(id)).map(|(id, _)| *id);
        match setting {
            "auto" => works.next(),
            _ => works.find(|id| *id == setting),
        }
        .unwrap_or("libx264")
    }

    /// A card encoder failed in real work.
    pub fn mark_broken(&mut self, encoder: &str) {
        if let Some(known) = ENCODERS.iter().find(|e| **e == encoder && encoder != "libx264") {
            self.broken.insert(known);
        }
    }
}
