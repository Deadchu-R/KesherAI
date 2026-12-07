# Board TaskChatWriting: the small model's reply shows while it writes (update, gets the newest marker)

Screens: the dispatcher chat on the Tasks page (`#/task-inbox`, side panel on the computer, full screen on the phone), the lead chat "🧭 שיחת ניהול" (`#/lead`), and the hub's Task chat on the phone. Keep the existing "Task chat on the CPU model" board next to it (old board beside the new one).

## What it does
After the owner sends a message, the small model on the CPU starts answering. Until now the chat only showed "Working on it…". Now a bubble on the PC's side shows the reply as it is written, a few times a second, with a small "כותב…" / "Writing…" line under it. When the answer is done, the normal answer bubble (with its proposal card, Apply / Cancel, the lead chat's "Sent to" line) replaces the writing bubble in the same place. If no text came yet, the old "Working on it…" line stays. Nothing here needs a tap.

## Content
- Writing bubble: the same shape and side as a PC answer bubble, but a dashed border and slightly faded, so it reads as "not final". The text grows from the start of the line (RTL in Hebrew, LTR in English, mixed text by `dir="auto"`). Under it: "כותב…" / "Writing…" in small muted text, and a subtle three-dot or caret hint that does not move the layout.
- The chip row and the message box stay as today; the send button is disabled while the model writes.
- States, each its own frame: (1) waiting, no text yet ("עובד על זה…" / "Working on it…"); (2) writing, one short line; (3) writing, a long reply of several lines with one long unbroken word or path; (4) done: the answer bubble with a proposal card replacing it; (5) error: the writing bubble gone and the error toast ("The chat did not answer. Try again." / "הצ'אט לא ענה. נסו שוב."); (6) the lead chat's answer with the "Sent to: Task chat · Open" line.

## Layout
- 390: the chat is full screen; the bubble fills the log width, the long word wraps (never leaves the bubble), the log scrolls to keep the growing bubble in view above the chips and the message box.
- 1280: the dispatcher chat as the side panel of the Tasks page; the lead chat as its own page.
- Hebrew (RTL) and English (LTR) at both widths. The phone in remote (connected to the PC) looks the same as the PC.
- In the chat: the dispatcher chat also opens as a side panel from the main chat; show the writing bubble inside that panel at 390.

## Rules (short)
The app's own tokens (`--panel`, `--panel-2`, `--border`, accent ring), no emoji in titles, no orange glow, no marker on the design; the "השינוי הכי חדש" note beside the board. No text leaves its box at 390 or 1280. Status never by colour alone (the dashed border plus the "Writing…" word). Screen readers hear only the final answer once, not every growing piece.
