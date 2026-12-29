//! The live sentence translator (packages/shared/src/sentence-stream.ts): the big model writes in English, and each
//! finished sentence is translated while the rest is still being written. Code blocks and inline code are never cut and
//! never translated. `tests/gate_live.rs` replays what the TypeScript writes. Change both sides together.
//!
//! Nothing calls it yet (TO-08): the translator and the pieces' reader are given by the caller.

use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;

use kesher_base::js;

use crate::agent_rules::js_space;

/// One piece of the answer: a sentence (or a code block) and the space after it.
#[derive(Debug, Clone, PartialEq)]
pub struct Chunk {
    /// The text, without the space after it.
    pub text: String,
    /// The space that followed it.
    pub gap: String,
    /// A code block (or only space): passed through untouched.
    pub keep: bool,
}

/// `END`: an end mark, then only closing quotes or brackets.
fn ends_sentence(text: &str) -> bool {
    let bare = text.trim_end_matches(['"', '\'', '”', '’', ')', ']']);
    bare.ends_with(['.', '!', '?', '…', '׃'])
}

/// The index just after the space that starts at `at`.
fn with_gap(text: &str, at: usize) -> usize {
    text.len() - text[at..].trim_start_matches(js_space).len()
}

/// Where the next complete chunk ends (with its space), and whether it is kept as it is.
fn next_cut(b: &str, end: bool) -> Option<(usize, bool)> {
    if b.is_empty() {
        return None;
    }
    // A code block at the start: held until its closing fence, and the line break after it, have arrived.
    let lead = with_gap(b, 0);
    if b[lead..].starts_with("```") {
        let rest = end.then_some((b.len(), true));
        let Some(close) = b[lead + 3..].find("```").map(|i| i + lead + 3) else { return rest };
        return match b[close + 3..].find('\n') {
            Some(i) => Some((with_gap(b, close + 3 + i), true)),
            None => rest,
        };
    }
    let mut in_code = false;
    for (i, c) in b[lead..].char_indices().map(|(i, c)| (i + lead, c)) {
        if c == '`' {
            // A fence in the middle of the text: the text before it is a chunk of its own.
            if b[i..].starts_with("```") {
                return (i > lead).then_some((i, false));
            }
            in_code = !in_code;
            continue;
        }
        if in_code {
            continue;
        }
        if c == '\n' {
            return Some((with_gap(b, i), false));
        }
        if js_space(c) && ends_sentence(&b[lead..i]) {
            // The space after the mark may still be growing: wait unless more text follows it.
            let at = with_gap(b, i);
            return (at < b.len() || end).then_some((at, false));
        }
    }
    end.then_some((b.len(), false))
}

/// Splits a streamed text into sentences as it arrives.
#[derive(Debug, Default)]
pub struct SentenceSplitter {
    buf: String,
}

impl SentenceSplitter {
    /// Adds a piece of the stream; the sentences that are complete now.
    pub fn push(&mut self, delta: &str) -> Vec<Chunk> {
        self.buf.push_str(delta);
        self.take(false)
    }

    /// Ends the stream; whatever was left.
    pub fn flush(&mut self) -> Vec<Chunk> {
        self.take(true)
    }

    fn take(&mut self, end: bool) -> Vec<Chunk> {
        let mut out = Vec::new();
        while let Some((at, keep)) = next_cut(&self.buf, end) {
            let rest = self.buf.split_off(at);
            let piece = std::mem::replace(&mut self.buf, rest);
            let text = piece.trim_end_matches(js_space);
            out.push(Chunk { text: text.to_string(), gap: piece[text.len()..].to_string(), keep: keep || js::trim(text).is_empty() });
        }
        out
    }
}

/// Translates one sentence; `stop` is set when the answer is no longer wanted.
pub type Translate = Box<dyn Fn(&str, &AtomicBool) -> Result<String, String> + Send>;

/// Translates a stream sentence by sentence, one at a time and in order, on its own thread, so the stream goes on. After
/// one failure nothing more is asked and [`LiveTranslation::finish`] gives the error (the caller keeps the original).
pub struct LiveTranslation {
    splitter: SentenceSplitter,
    queue: Sender<Chunk>,
    worker: JoinHandle<Result<String, String>>,
}

impl LiveTranslation {
    /// `on_part` gets each translated piece, with its space, as soon as it is ready.
    pub fn new(translate: Translate, mut on_part: Box<dyn FnMut(&str) + Send>, stop: Arc<AtomicBool>) -> Result<Self, String> {
        let (queue, chunks) = channel::<Chunk>();
        let work = move || {
            let mut all = String::new();
            for chunk in chunks {
                if stop.load(SeqCst) {
                    return Err("This operation was aborted".to_string());
                }
                let text = if chunk.keep {
                    chunk.text
                } else {
                    let got = translate(&chunk.text, &stop)?;
                    Some(js::trim(&got)).filter(|t| !t.is_empty()).map_or(chunk.text, str::to_string)
                };
                let part = text + &chunk.gap;
                all.push_str(&part);
                on_part(&part);
            }
            Ok(js::trim(&all).to_string())
        };
        let worker = std::thread::Builder::new().name("gate-live".to_string()).spawn(work).map_err(|e| e.to_string())?;
        Ok(LiveTranslation { splitter: SentenceSplitter::default(), queue, worker })
    }

    /// The next piece of the original stream.
    pub fn push(&mut self, delta: &str) {
        for chunk in self.splitter.push(delta) {
            // The worker is gone only after a failure, which `finish` reports.
            let _ = self.queue.send(chunk);
        }
    }

    /// Waits for the last translations; the whole translated text.
    pub fn finish(mut self) -> Result<String, String> {
        for chunk in self.splitter.flush() {
            let _ = self.queue.send(chunk);
        }
        drop(self.queue);
        self.worker.join().unwrap_or_else(|_| Err("The translator failed.".to_string()))
    }
}
