//! Gemini reader defaults, scan limits, and connector delivery check.

/// Settings used when the Gemini reader is first configured.
pub struct ReaderSettings {
    pub on: bool,
    pub interval_hours: usize,
    pub prefix: &'static str,
    pub plan_on: bool,
    pub plan_prefix: &'static str,
    pub target_dir: &'static str,
    pub notify_on: bool,
    pub mega_chat_ids: &'static [&'static str],
    pub mega_tail: usize,
}

// The default tail length from gemini-mega.ts.
const MEGA_TAIL: usize = 10;

pub const READER_DEFAULTS: ReaderSettings = ReaderSettings {
    on: false,
    interval_hours: 3,
    prefix: "KesherAI research:",
    plan_on: true,
    plan_prefix: "KesherAI plan:",
    target_dir: "",
    notify_on: true,
    mega_chat_ids: &[],
    mega_tail: MEGA_TAIL,
};

pub const MAX_TEXT: usize = 60_000;
pub const MAX_DOC_TEXT: usize = 150_000;
pub const MATCHER_VERSION: usize = 2;
pub const MAX_CHATS_PER_RUN: usize = 12;
pub const MAX_AGENT_CHATS: usize = 8;
pub const MIN_TEXT: usize = 200;
pub const MAX_TASKS: usize = 12;
pub const SCAN_CHATS: usize = 30;
pub const MAX_PROBES_PER_RUN: usize = 15;

/// Whether the connector already delivered the report since the reader's last look.
/// Both timestamps are in milliseconds. An absent request supplies no connector timestamp.
pub fn delivered_since(connector_at: Option<f64>, read_at: Option<f64>) -> bool {
    connector_at.is_some_and(|delivered_at| read_at.is_none_or(|last_read| last_read < delivered_at))
}
