//! Deep research prompts, source collection, and report orchestration.

use kesher_base::js::pattern;

pub const RESEARCH_PARTS: usize = 5;
pub const RESEARCH_MINUTES: usize = 15;
pub const REPORT_INCOMPLETE: &str = "<!-- kesher:report-incomplete -->";

pub fn is_hebrew(text: &str) -> bool {
    pattern("[֐-׿]", false).is_match(text)
}

pub fn research_task(question: &str, sub: &str) -> String {
    format!(
        "Research this sub-question: {sub}\n\
         (It is part of a bigger question: {question})\n\
         Search the web (web_search) and read the best 2 to 4 sources in full (web_fetch, or browser_read for a page that needs a browser). Prefer primary and recent sources; note dates.\n\
         Report: the findings as short bullet points with exact facts, numbers and quotes; say where sources disagree.\n\
         End with a line \"Sources:\" and one line per source you used: \"- Title — https://full.url\". Only pages you actually read."
    )
}
