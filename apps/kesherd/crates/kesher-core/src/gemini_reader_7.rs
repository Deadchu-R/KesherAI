//! Gemini reader, part 7 (MD-23): the output rule of a prompt file and the reader's fixed words, as
//! `packages/core/src/gemini-reader.ts` has them: change both together. Not ported: `buildPrompt` (it needs
//! `research-deep.ts`), `GeminiReader` and `readerTools`. Library only, nothing calls it yet.

use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};

pub const ANSWER_WAIT_MS: u64 = 5000;
pub const READER_NOTE: &str = "Gemini research reader: research_reader_status shows what KesherAI has read from Gemini's scheduled research chats (the last results, sign-in state); the user presses Read now in its page. It only reads; it never writes to Gemini.";

static COMMON_ENDING: LazyLock<RegexMatcher> = LazyLock::new(|| pattern("common ending", true));
static QUOTE_MARK: LazyLock<RegexMatcher> = LazyLock::new(|| pattern(r"^{S}*>{S}?", false));

/// The quoted block after the "common ending" line of a prompt file, on one line; else the whole file, trimmed.
pub fn output_rule_from(file: &str) -> String {
    let after = COMMON_ENDING.find(file.as_bytes()).expect("a fixed pattern matches").map_or("", |m| &file[m.start()..]);
    let mut quoted: Vec<&str> = Vec::new();
    for line in after.split('\n').skip(1) {
        match QUOTE_MARK.find(line.as_bytes()).expect("a fixed pattern matches") {
            Some(mark) => quoted.push(&line[mark.end()..]),
            None if !quoted.is_empty() => break,
            None => {}
        }
    }
    if quoted.is_empty() {
        js::trim(file).to_owned()
    } else {
        js::trim(&js::one_space(&quoted.join(" "))).to_owned()
    }
}
