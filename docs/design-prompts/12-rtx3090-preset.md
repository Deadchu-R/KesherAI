# Board ModelLoadSettings3090: "Use RTX 3090 settings" in a model's load settings (update, gets the newest marker)

Screen: Models > the model's gear (load settings dialog). Keep the existing load-settings board next to it.

## What it does
One button fills the dialog's fields with a ready-made, fast set for an RTX 3090: flash attention on, 8-bit context memory, batch 2048 / micro-batch 512, and threads = physical cores minus two (only when the computer is known; a phone over remote sets no thread count). It never saves by itself and never forces anything: the user can change any field, then Save or Save and reload.

## Content
- A secondary button "Use RTX 3090 settings" / "טען הגדרות RTX 3090" above the "More llama.cpp arguments" field, with one line under it: "A suggestion, never forced: flash attention, 8-bit context memory and batches of 2048/512. Change anything before saving." / the Hebrew line.
- After a tap: the filled fields get a short "from preset" mark (icon + word, not colour alone) and the arguments field shows `-b 2048 -ub 512 -t 14` (LTR, monospace). A "Reset" keeps its place.
- States: before, after tap (fields filled, not saved), saved ("Saved. Used the next time this model loads" or "loading again"), and the phone-over-remote variant (no `-t`).

## Layout
- 390: the dialog is one column, the button full width, the hint wraps under it; nothing wider than the dialog. 1280: the dialog is 560 px, the button sits left (right in Hebrew) with the hint beside or under it.
- Hebrew (RTL) and English (LTR) at both widths; the model name and every argument isolated LTR (`<bdi dir="ltr">`).
- In the chat the Models page opens as a card/panel: show the dialog inside the panel at 390 as well.
