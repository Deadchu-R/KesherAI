//! The journal's capture loop (`schedule`, `tick`, `captureOnce` in `packages/core/src/journal.ts`), with the screen
//! and the clock passed in. The summary itself is not here: a tick only says when one is due. Nothing calls it yet.

use crate::journal_capture_step::{capture_step, frame_name};
use crate::journal_parse::day_key;
use kesher_base::date;
use kesher_base::json::Value;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// One grab of the screen.
pub trait Screen {
    /// May write the picture to `frame`; answers `{t, app, title, frame?, hash?, text?, skipped?, idle?}`.
    fn capture(&mut self, frame: &Path, exclude: &[&str]) -> Result<Value, String>;
}

/// The journal settings the loop reads.
pub struct CaptureSettings {
    pub enabled: bool,
    pub interval_sec: f64,
    pub paused_until: Option<f64>,
    pub exclude: Vec<String>,
}

/// What one tick asks its caller to do next.
#[derive(Debug)]
pub struct Tick {
    /// A file error of the capture.
    pub result: io::Result<()>,
    /// The day to summarize now.
    pub summarize: Option<String>,
    /// Milliseconds until the next tick; none when capturing is off.
    pub next_ms: Option<f64>,
}

/// The loop's memory between ticks.
pub struct CaptureLoop {
    dir: PathBuf,
    running: bool,
    last_capture: Option<Value>,
    error: Option<String>,
    ocr: bool,
    last: Option<Value>,
    last_hash: String,
    last_summary: f64,
}

impl CaptureLoop {
    /// `dir` is the journal folder.
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            running: false,
            last_capture: None,
            error: None,
            ocr: false,
            last: None,
            last_hash: String::new(),
            last_summary: 0.0,
        }
    }

    /// `{running, lastCapture?, error?, ocr, last?}`.
    pub fn state(&self) -> Value {
        let mut out = vec![("running".to_string(), Value::Bool(self.running))];
        let mut put = |key: &str, v: Option<Value>| {
            if let Some(v) = v {
                out.push((key.to_string(), v));
            }
        };
        put("lastCapture", self.last_capture.clone());
        put("error", self.error.clone().map(Value::Str));
        put("ocr", Some(Value::Bool(self.ocr)));
        put("last", self.last.clone());
        Value::Obj(out)
    }

    /// The delay before the next tick.
    pub fn schedule(&mut self, settings: &CaptureSettings) -> Option<f64> {
        self.running = settings.enabled;
        settings.enabled.then_some(settings.interval_sec * 1000.0)
    }

    /// One capture unless off or paused, and whether a summary is due (every 15 minutes).
    pub fn tick(
        &mut self,
        settings: &CaptureSettings,
        screen: &mut dyn Screen,
        now: &dyn Fn() -> f64,
        offset: &dyn Fn(f64) -> i32,
    ) -> Tick {
        let paused = settings.paused_until.is_some_and(|until| until > now());
        let result = if settings.enabled && !paused {
            self.capture_once(settings, screen, now(), offset)
        } else {
            Ok(())
        };
        let mut summarize = None;
        if result.is_ok() && now() - self.last_summary > 15.0 * 60_000.0 {
            self.last_summary = now();
            summarize = Some(day_key(now(), offset));
        }
        Tick {
            result,
            summarize,
            next_ms: self.schedule(settings),
        }
    }

    fn capture_once(
        &mut self,
        settings: &CaptureSettings,
        screen: &mut dyn Screen,
        now: f64,
        offset: &dyn Fn(f64) -> i32,
    ) -> io::Result<()> {
        let folder = self.dir.join(day_key(now, offset));
        let frames = folder.join("frames");
        std::fs::create_dir_all(&frames)?;
        let local = date::iso(now.trunc() + f64::from(offset(now)) * 60_000.0);
        let stamp = local.split_once('T').and_then(|(_, t)| t.get(..8));
        let stamp = stamp.unwrap_or_default().replace(':', "");
        let taken: Vec<String> = std::fs::read_dir(&frames)
            .map(|all| {
                all.flatten()
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        let taken: Vec<&str> = taken.iter().map(String::as_str).collect();
        let name = frame_name(&stamp, &taken);
        let path = frames.join(&name);
        let exclude: Vec<&str> = settings.exclude.iter().map(String::as_str).collect();
        let cap = match screen.capture(&path, &exclude) {
            Ok(cap) => cap,
            Err(message) => {
                self.error = Some(message);
                return Ok(());
            }
        };
        self.error = None;
        let step = capture_step(&cap, &name, &exclude, &self.last_hash);
        if step.remove_frame {
            match std::fs::remove_file(&path) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
        self.last_hash = step.last_hash;
        self.ocr |= step.read_text;
        self.last_capture = step.line.get("t").cloned();
        self.last = Some(step.last);
        let mut log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(folder.join("captures.jsonl"))?;
        log.write_all(format!("{}\n", step.line.write()).as_bytes())
    }
}
