//! Gemini reader, part 7 (MD-23): the output rule of a prompt file and the reader's fixed words, as
//! `packages/core/src/gemini-reader.ts` has them: change both together. Not ported: `buildPrompt` (it needs
//! `research-deep.ts`), `GeminiReader` and `readerTools`. Library only, nothing calls it yet.

use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js::{self, pattern};

use crate::gemini_reader_5::one_line;
use crate::gemini_reader_6::DEFAULT_OUTPUT_RULE;
use crate::json::Value;
use crate::research_adopt::{build_deep_prompt, submit_ending, DeepPrompt};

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

/// What KesherAI is, the context line of every generated prompt.
const KESHER_CONTEXT: &str = "KesherAI is an open-source, local-first AI app for the computer and the phone (chat, images, video, audio, coding agents, a built-in browser). Its code and plans are public on GitHub.";

/// A generated prompt: the title to give the new Gemini chat, and the text to paste into it.
#[derive(Debug, PartialEq)]
pub struct BuiltPrompt {
    pub title: String,
    pub prompt: String,
}

/// The text of a generated prompt and the chat's title. `plan` is the TypeScript's `kind: "plan"`; `rule` is the
/// common output rule, else the default.
pub fn build_prompt(id: i64, plan: bool, topic: &str, rule: Option<&str>, deep: bool) -> BuiltPrompt {
    let topic = one_line(Some(&Value::text(topic)), 300);
    let topic = if topic.is_empty() { "KesherAI".to_string() } else { topic };
    let short = if js::len(&topic) > 40 {
        let cut = js::head(&topic, 40);
        let last_word = pattern(r"\s+\S*$", false);
        let end = last_word.find(cut.as_bytes()).ok().flatten().map_or(cut.len(), |m| m.start());
        format!("{}…", &cut[..end])
    } else {
        topic.clone()
    };
    let rule = js::head(js::trim(rule.unwrap_or("")), 3000);
    let rule = if rule.is_empty() { DEFAULT_OUTPUT_RULE } else { rule };
    if plan {
        let title = format!("KesherAI#{id} plan");
        let focus = if topic == "KesherAI" { String::new() } else { format!(" (focus: {topic})") };
        let prompt = format!("{title}\n\n{KESHER_CONTEXT}\n\nRead docs/WORK_LIST.md in the public KesherAI repository on GitHub and propose the order of the next tasks{focus}. Keep the work list's own categories; give each item its category, size (S, M or L) and one line on why it comes there. Answer as a numbered list, first task first.");
        return BuiltPrompt { title, prompt };
    }
    let title = format!("KesherAI#{id} {short}");
    let prompt = if deep {
        build_deep_prompt(&DeepPrompt { id, title: &title, topic: &topic, context: KESHER_CONTEXT, rule })
    } else {
        format!("{title}\n\nResearch topic: {topic}\n\nContext: {KESHER_CONTEXT}\n\nOutput rule: {rule}\n\n{}", submit_ending(&[id]))
    };
    BuiltPrompt { title, prompt }
}
