//! R335: the batch rules and endings for Gemini batches, ported from
//! `packages/shared/src/design-agents.ts` (`designRules`), `code-agents.ts` (`codeRules`) and
//! `gemini-batch.ts` (`designBatchEnding`, `codeBatchEnding`). Library only: nothing calls it yet.
//!
//! The texts are the TypeScript's, byte for byte (Hebrew included). `kesher-tools/src/chat_code.rs` has a
//! `code_rules` with the same text; the unit test at the end of this file keeps the two equal.

/// The `:root` custom properties of the interface, in file order (the TypeScript's `DESIGN_STYLE_VARS`).
pub const DESIGN_STYLE_VARS: &[(&str, &str)] = &[
    ("--bg", "#121213"),
    ("--panel", "#18181a"),
    ("--panel-2", "#1f1f22"),
    ("--raised", "#29292d"),
    ("--border", "rgb(255 255 255 / 0.07)"),
    ("--border-strong", "rgb(255 255 255 / 0.12)"),
    ("--text", "#ededee"),
    ("--text-2", "#c6c6cb"),
    ("--muted", "#94949c"),
    ("--accent", "#98a3ff"),
    ("--accent-ink", "#121213"),
    ("--accent-soft", "rgb(152 163 255 / 0.13)"),
    ("--live", "#f2b66d"),
    ("--good", "#6fd3a5"),
    ("--warn", "#f2b66d"),
    ("--bad", "#f08a8a"),
    ("--radius", "calc(16px * var(--r-scale, 1))"),
    ("--radius-sm", "calc(10px * var(--r-scale, 1))"),
    ("--sp-1", "4px"),
    ("--fs-1", "11px"),
    ("--r-1", "calc(6px * var(--r-scale, 1))"),
    ("--shadow-1", "0 1px 2px rgb(0 0 0 / 0.3), 0 8px 24px rgb(0 0 0 / 0.22)"),
    ("--shadow-2", "0 2px 6px rgb(0 0 0 / 0.35), 0 24px 64px rgb(0 0 0 / 0.45)"),
];

/// The interface's base font stack (the TypeScript's `DESIGN_STYLE_FONT`).
pub const DESIGN_STYLE_FONT_FAMILY: &str = "Heebo, Rubik, system-ui, sans-serif";
/// The interface's base font size token.
pub const DESIGN_STYLE_FONT_SIZE: &str = "var(--fs-4)";
/// The interface's base line height.
pub const DESIGN_STYLE_FONT_LINE_HEIGHT: &str = "1.5";

/// docs/DESIGN_PRINCIPLES.md, whole (the TypeScript's `DESIGN_PRINCIPLES_TEXT`).
pub const DESIGN_PRINCIPLES_TEXT: &str = r#"# Design principles (short, testable)

From the design-principles report (KesherAI#30, `docs/research/gemini/gemini-2026-12-01-design-principles.md`) and the
UI/UX + accessibility review (r-20261201-157). Each line is a yes/no check. The ones marked **[test]** are checked by
`apps/web/src/a11y-rules.test.ts`; the rest by eye or in Playwright at 390 px and 1280 px, Hebrew (RTL) and English.

## Every screen
1. Works at 390 px wide (and 320 px with no sideways scroll), on the PC, in remote and inside the chat as a card. **[page = one component, `mode` inline or page]**
2. Hebrew first: `dir="rtl"` on the root; CSS uses logical properties (`margin-inline-*`, `inset-inline-*`, `text-align: start`); new rules in `a11y.css` and new files must not use `left`/`right`. **[test: a11y.css]**
3. Mixed text: user and model text has `dir="auto"`; code, paths, URLs, IPs, keys and model names are isolated (`<bdi dir="ltr">`, `Code`/`Path` in `ui/Code.tsx`).
4. Has all four states: loading (say what is loading; a number after 10 s), empty (say what to do next, with 2 to 4 example chips), error (say what failed and give the one button that fixes it), done.
5. Anything that does not need the model acts by itself (no chat message); the chat is for what needs the model.

## Touch and phone
6. Every control is at least 44 x 44 px on a finger (`pointer: coarse`), at least 8 px apart (12 px between approve and reject). **[test]**
7. Text fields are 16 px on a phone (iOS zooms below that); the page can be zoomed (no `maximum-scale`, no `user-scalable=no`). **[test]**
8. The typing bar stays above the keyboard (`--kb-inset`, `ui/keyboard-inset.ts`) and inside the safe areas (`viewport-fit=cover`). **[test]**
9. Main actions are in the thumb zone (bottom sheet, bottom bar); every swipe has a one-tap alternative.

## Colour and focus
10. Text is at least 4.5:1 on every surface (muted text too); control borders at least 3:1 (`--border-control`). **[test: tokens]**
11. Status is never colour alone: icon or word next to the colour.
12. Focus is always visible (`:focus-visible`, 2 px accent ring) and never hidden under a sticky bar (`scroll-padding-block`).
13. No pure black or pure white surfaces; layers get lighter as they rise (`--bg`, `--panel`, `--panel-2`, `--raised`).
14. Motion respects `prefers-reduced-motion`.

## Chat and approvals
15. A streaming answer is not a live region (it is read once, when done): the log is `role="log" aria-live="off"`, one short status line announces start and end; errors use `role="alert"`.
16. An approval states what will happen, to what (exact URL, app, text), whether it can be undone, and has a stop-everything button; no default focus on the approve button for a write action.
17. Numbers that change use `font-variant-numeric: tabular-nums`.

## Adding a design
18. A visibly changed screen gets its board re-rendered; a redesign keeps the old board next to the new one; behind-the-scenes code changes do not redraw boards."#;

/// The most files a code task may change (the TypeScript's `CODE_LIMITS.maxFiles`).
pub const CODE_MAX_FILES: usize = 4;
/// The most KB of HTML one design call may carry (the TypeScript's `DESIGN_LIMITS.htmlBytes / 1024`).
pub const DESIGN_HTML_KB: usize = 300;
/// The design submit tool's name (the TypeScript's `BATCH_SUBMIT_TOOL.design`).
pub const DESIGN_SUBMIT_TOOL: &str = "kesher_submit_design";
/// The code submit tool's name (the TypeScript's `BATCH_SUBMIT_TOOL.code`).
pub const CODE_SUBMIT_TOOL: &str = "kesher_submit_code";
/// The line that carries a design's task id in chat (the TypeScript's `DESIGN_ID_LINE`).
pub const DESIGN_ID_LINE: &str = "KESHER-DESIGN-ID:";

/// The tag of an item in a batch: `KesherAI#<id>` (the TypeScript's `batchTag`).
pub fn batch_tag(id: &str) -> String {
    format!("KesherAI#{id}")
}

/// The rules shared by every design prompt: KesherAI's style tokens, fonts, radii and spacing, the design
/// principles, the sizes, RTL Hebrew, the in-chat view and the page rules the connector enforces.
pub fn design_rules() -> String {
    let vars = DESIGN_STYLE_VARS
        .iter()
        .map(|(k, v)| format!("  {k}: {v};"))
        .collect::<Vec<_>>()
        .join("\n");
    [
        "KesherAI design rules (follow them exactly; the page must look like the rest of KesherAI):".to_string(),
        format!("- Dark theme only. Put these CSS variables in :root and use only these colours:\n{vars}"),
        format!(
            "- Font: {DESIGN_STYLE_FONT_FAMILY}; {DESIGN_STYLE_FONT_SIZE} base, line-height {DESIGN_STYLE_FONT_LINE_HEIGHT}; monospace text in \"IBM Plex Mono\", ui-monospace."
        ),
        "- Radii: cards 16px (var(--radius)), buttons and inputs 10px (var(--radius-sm)), pills 999px. Spacing on a 4px grid (4, 8, 12, 16, 18, 24); cards have 18px padding.".to_string(),
        "- Cards: background var(--panel), 1px solid var(--border), no heavy shadows. Page background var(--bg). Layers get lighter as they rise (--bg, --panel, --panel-2, --raised).".to_string(),
        "- Buttons: 36px high (44px on touch), padding 0 14px, background var(--panel-2), 1px solid var(--border-strong), 14px/500. The main action: background var(--accent), colour var(--accent-ink), no border, 600.".to_string(),
        "- Pills/chips: inline-flex, padding 3px 10px, radius 999px, 1px solid var(--border-strong), background var(--panel-2), 12.5px; good = var(--good), warning = var(--warn), error = var(--bad); a status is never colour alone (add an icon or a word).".to_string(),
        "- Inputs: background var(--panel-2), 1px solid var(--border-strong), radius 10px, 16px text on a phone; focus border var(--accent).".to_string(),
        "- Calm and dense like a pro tool: no gradients behind content, no orange glow, no neon, no big hero images, no decorative blobs. Line icons or plain emoji only.".to_string(),
        String::new(),
        "Sizes: design for the phone at 390px wide first, and for the desktop at 1280px wide (with room for KesherAI's 264px sidebar on the right). One page with a media query; no horizontal scrolling; every touch target at least 44 x 44px on the phone.".to_string(),
        "Hebrew first (RTL): <html dir=\"rtl\" lang=\"he\">, Hebrew text everywhere (English only for product names and code), logical CSS properties (margin-inline-*, inset-inline-*, text-align: start). Realistic Hebrew sample data (no lorem ipsum).".to_string(),
        "Inside the chat: every KesherAI page also works as a card inside a chat message. After the full page, add a second section with id=\"in-chat\" and the heading \"בתוך הצ'אט\" that shows the same screen as a chat card (up to 560px wide, one column on the phone) with its main actions. Anything that does not need the model (changing a month, filtering, refreshing) acts by itself with a button, never by sending a chat message.".to_string(),
        String::new(),
        "Design principles (every line is a yes/no check):".to_string(),
        DESIGN_PRINCIPLES_TEXT.to_string(),
        String::new(),
        "Page rules (KesherAI removes anything else):".to_string(),
        "- One self-contained HTML page per variant: all CSS inline in a <style> tag. No JavaScript, no <script>, no event handlers, no iframes.".to_string(),
        "- No external URLs at all: no web fonts, no CDN, no remote images. Images only as inline data:image (keep them small) or inline SVG.".to_string(),
        format!("- At most {DESIGN_HTML_KB} KB per call. One design, or two variants that differ in layout (not only colours); explain in notes what it does and why, in 3-6 short lines."),
    ]
    .join("\n")
}

/// The rules shared by every code prompt: how to answer and what is refused.
pub fn code_rules() -> String {
    [
        "KesherAI code rules (a small, low-risk change; follow them exactly):".to_string(),
        "- Answer with ONE unified diff in git format (what `git diff` prints: \"diff --git a/<path> b/<path>\", \"--- a/<path>\", \"+++ b/<path>\", \"@@\" hunks with 3 lines of context) and nothing else: no explanation, no Markdown around it.".to_string(),
        format!(
            "- Change only the allowed paths above, at most the number of files named in the task (never more than {CODE_MAX_FILES}). A new file is \"new file mode 100644\" with \"--- /dev/null\"."
        ),
        "- The files shown are the current ones on main: the diff must apply to exactly that text (keep every context line as shown, with its spaces and tabs).".to_string(),
        "- No binary files, no renames, no deleting files you were not told to change, no executable or symlink files.".to_string(),
        "- Never write secrets, keys, tokens, e-mail addresses or personal paths (a user folder of any computer); no new dependencies; do not change package versions.".to_string(),
        "- Match the code around the change: its indentation, quotes and naming. Every public function gets a TSDoc comment. Text a user sees is Hebrew and English (L(he, en)), and works on a 390 px phone.".to_string(),
        "- Keep it small: only what the goal and the done-when line need. Do not reformat or rename anything else.".to_string(),
    ]
    .join("\n")
}

/// The final line every ending asks for (the TypeScript's `closing`).
fn closing(items: &[&str]) -> String {
    let tags = items
        .iter()
        .take(2)
        .map(|id| batch_tag(id))
        .collect::<Vec<_>>()
        .join(" ");
    format!("- Finish with one line: \"Sent: <the tags that went, e.g. {tags}>. Not sent: <the tags that did not, or none>.\"")
}

/// The design ending: send each design back with its own call, retry once, keep the design in the chat when there
/// is no tool (the PC's reader saves it from there).
pub fn design_batch_ending(items: &[&str]) -> String {
    let many = items.len() > 1;
    [
        "Delivery of the design tasks:".to_string(),
        format!(
            "- Send {} with the KesherAI connector's {DESIGN_SUBMIT_TOOL} tool, once per variant{}. Its title must be exactly the \"Title\" line given under {} heading and its task_id exactly the \"task_id\" given there.",
            if many { "each design" } else { "the design" },
            if many { ", separate calls per design (never merge two designs)" } else { "" },
            if many { "its" } else { "the" }
        ),
        format!(
            "- If a call fails, try it once more. If you have no tool access, write {} in this chat instead: the Title line, then the line \"{DESIGN_ID_LINE} <task_id>\", then 3-6 lines of notes, then one complete ```html block per variant (inline CSS only).",
            if many { "each design" } else { "the design" }
        ),
        closing(items),
    ]
    .join("\n")
}

/// The code ending: one diff per task, its own call with its task_id, one retry with the refusal's reason.
pub fn code_batch_ending(items: &[&str]) -> String {
    let many = items.len() > 1;
    [
        "Delivery of the code tasks:".to_string(),
        format!(
            "- For {} write ONE unified diff in git format (nothing else around it) and send it with the KesherAI connector's {CODE_SUBMIT_TOOL} tool: task_id exactly the \"task_id\" given under {} heading, diff = the whole diff{}.",
            if many { "each task" } else { "the task" },
            if many { "its" } else { "the" },
            if many { ". One call per task; never merge two tasks into one diff" } else { "" }
        ),
        "- If the tool answers with a reason, fix exactly that and send once more.".to_string(),
        closing(items),
    ]
    .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_code_rules_match_kesher_tools() {
        // `kesher-tools/src/chat_code.rs` has a `code_rules` of its own; the two texts stay equal.
        let expected = [
            "KesherAI code rules (a small, low-risk change; follow them exactly):",
            "- Answer with ONE unified diff in git format (what `git diff` prints: \"diff --git a/<path> b/<path>\", \"--- a/<path>\", \"+++ b/<path>\", \"@@\" hunks with 3 lines of context) and nothing else: no explanation, no Markdown around it.",
            "- Change only the allowed paths above, at most the number of files named in the task (never more than 4). A new file is \"new file mode 100644\" with \"--- /dev/null\".",
            "- The files shown are the current ones on main: the diff must apply to exactly that text (keep every context line as shown, with its spaces and tabs).",
            "- No binary files, no renames, no deleting files you were not told to change, no executable or symlink files.",
            "- Never write secrets, keys, tokens, e-mail addresses or personal paths (a user folder of any computer); no new dependencies; do not change package versions.",
            "- Match the code around the change: its indentation, quotes and naming. Every public function gets a TSDoc comment. Text a user sees is Hebrew and English (L(he, en)), and works on a 390 px phone.",
            "- Keep it small: only what the goal and the done-when line need. Do not reformat or rename anything else.",
        ]
        .join("\n");
        assert_eq!(code_rules(), expected);
    }
}
