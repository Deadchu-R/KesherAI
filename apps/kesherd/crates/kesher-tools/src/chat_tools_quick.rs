//! Chat tool adapters for quick answers, interrupted work and worktree cleanup.

use kesher_base::json::Value;

/// An item on the interrupted-work card.
pub struct ResumeItem {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub detail: Option<String>,
    pub at: String,
    pub auto: bool,
}

/// Formats the items waiting on the interrupted-work card.
pub fn running_work_text(items: &[ResumeItem]) -> String {
    if items.is_empty() {
        return "Nothing was cut off. אין עבודה שנקטעה.".into();
    }
    let mut text = format!("{} waiting / ממתינים:", items.len());
    for item in items {
        use std::fmt::Write;

        let detail = item
            .detail
            .as_deref()
            .filter(|text| !text.is_empty())
            .map_or_else(String::new, |text| format!(", {text}"));
        let auto = if item.auto {
            " continues by itself, drop only / ממשיך לבד"
        } else {
            ""
        };
        let _ = write!(
            text,
            "\n- {}: {} ({}{detail}; stopped {}){auto}",
            item.id, item.title, item.kind, item.at
        );
    }
    text
}
