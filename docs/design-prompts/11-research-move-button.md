# Board ResearchMoveMode: "Move to deep / regular research" (update, gets the newest marker)

Screen: Tasks > Research and Tasks > Deep Research tabs, on a research task row. Keep the existing research tab boards next to it.

## What it does
A research task's mode (regular or deep) is decided by its topic alone. A button moves a task to the other mode (waiting tasks only) without losing it. Also available through the connector (`kesher_research_move`) and cancel (`kesher_cancel`).

## Content
- On a regular research row: button "Move to deep research" / "העבר למחקר מעמיק". On a deep row: "Move to regular research" / "העבר למחקר רגיל". The number goes FIRST in the name everywhere (`#76 ...`).
- Confirmation line (not a blocking dialog): "Moved to Deep Research" / "הועבר למחקר מעמיק" with "Undo" for 8 seconds.
- Disabled states with the reason in words: already asked at Gemini ("Already sent to Gemini, return it to waiting first"), done.
- A mode chip on each row (Regular / Deep) with icon + word, so the mode is clear on the other tab too.
- Overflow menu variant on the phone (the button lives under "More" with a visible 44 px trigger) and the in-chat research card variant.
- States: moving (spinner named), error (could not move, Retry), done.

## Layout
- 390: the button is a full-width secondary action under the row's text, never overflowing; 1280: inline at the row end.
- Hebrew and English at both widths; long topic titles wrap inside the row.
