//! Connector code planning, tool responses and Figma requests.

/// The tool's response about Gemini code chat eligibility.
pub fn gemini_note(why: Option<&str>, executor: &str) -> String {
    match why {
        Some(why) => format!("Not eligible for the Gemini code chat: {why}."),
        None if executor == "gemini-code" => "Eligible for the Gemini code chat: a chat agent takes it with kesher_next_code and answers with kesher_submit_code.".into(),
        None => "Eligible for the Gemini code chat (executor gemini-code, via kesher_next_code and kesher_submit_code); it runs on the executor you chose.".into(),
    }
}
