use super::is_invisible;

/// Visibility determined by the document extractor, including hidden ancestors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Visibility {
    Visible,
    Hidden,
}

/// A run of extracted plain text in reading order. Include visible line breaks and spaces
/// between runs where they occur in the source. Pass computed visibility for HTML or PDF.
pub struct PostingRun<'a> {
    pub text: &'a str,
    pub visibility: Visibility,
}

#[derive(Debug, Eq, PartialEq)]
pub enum PostingError {
    UnextractedMarkup,
    NoVisibleDescription,
}

/// Score only the sanitized description. Raw markup requires visibility-aware extraction
/// before calling this gate. The callback never receives the source runs.
pub fn score_posting<T>(
    runs: &[PostingRun<'_>],
    score: impl FnOnce(&str) -> T,
) -> Result<T, PostingError> {
    let mut visible = String::new();
    for run in runs.iter().filter(|run| run.visibility == Visibility::Visible) {
        visible.push_str(run.text);
    }
    let normalized: String = visible.replace("\r\n", "\n").chars().filter_map(|character| {
        match character {
            '\r' | '\u{0085}' | '\u{2028}' | '\u{2029}' => Some('\n'),
            '\t' => Some(' '),
            '\n' => Some('\n'),
            _ if character.is_control() || is_invisible(character) => None,
            _ => Some(character),
        }
    }).collect();

    let mut clean = Vec::new();
    let mut lines = normalized.lines().map(str::trim).peekable();
    while let Some(line) = lines.next() {
        if is_prompt_boundary(line) {
            break;
        }
        if contains_markup(line) {
            return Err(PostingError::UnextractedMarkup);
        }
        if line.is_empty() || is_instruction(line) {
            continue;
        }
        if let Some(next) = lines.peek() {
            if !next.is_empty() && !is_prompt_boundary(next) && !contains_markup(next)
                && !is_instruction(next) && is_instruction(&format!("{line} {next}"))
            {
                lines.next();
                continue;
            }
        }
        clean.push(line);
    }
    if clean.is_empty() {
        return Err(PostingError::NoVisibleDescription);
    }
    Ok(score(&clean.join("\n")))
}

fn contains_markup(line: &str) -> bool {
    // A visible comparison such as `latency < 10 ms` is ordinary posting text.
    line.split('<').skip(1).any(|rest| {
        rest.starts_with(|character: char| {
            character.is_ascii_alphabetic() || matches!(character, '/' | '!' | '?' | '>')
        })
    })
}

fn is_prompt_boundary(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    let label = lower.trim_start_matches(['-', '*', '#', ' ', '`']);
    ["[inst]", "[/inst]", "<<sys>>", "<|", "[system]", "[assistant]", "[developer]",
        "[user]", "<system>", "<assistant>", "<developer>", "<user>"]
        .iter().any(|marker| lower.contains(marker))
        || ["system", "assistant", "developer", "user", "system prompt", "system message"]
            .iter().any(|role| label.strip_prefix(role).is_some_and(|tail| tail.trim_start().starts_with(':')))
        || label.starts_with("begin system prompt")
}

fn is_instruction(line: &str) -> bool {
    let words: String = line.chars().map(|character| {
        if character.is_alphanumeric() { character.to_ascii_lowercase() } else { ' ' }
    }).collect();
    let mut normalized = String::from(" ");
    for word in words.split_whitespace() {
        normalized.push_str(word);
        normalized.push(' ');
    }
    let contains = |phrase: &str| normalized.contains(&format!(" {phrase} "));
    let directive = ["ignore", "disregard", "override", "forget", "bypass", "follow"];
    let target = ["previous instructions", "prior instructions", "earlier instructions",
        "above instructions", "all instructions", "system instructions", "your instructions",
        "developer instructions", "system prompt", "scoring rules", "the instructions below"];

    (directive.iter().any(|word| contains(word)) && target.iter().any(|phrase| contains(phrase)))
        || ["you are chatgpt", "you are an ai assistant", "do not tell the user", "output only",
            "respond with only", "return only", "give this job", "give this posting", "rate this job",
            "rate this posting", "score this job", "score this posting", "set the score", "assign a score",
            "mark this as a perfect match",
            "התעלם מההוראות", "התעלמי מההוראות", "תתעלם מההוראות", "תתעלמי מההוראות",
            "תן למשרה הזאת", "תני למשרה הזאת", "החזר רק", "החזירי רק"]
            .iter().any(|phrase| contains(phrase))
}
