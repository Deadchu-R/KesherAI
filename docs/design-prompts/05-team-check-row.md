# Board ModelTeamCheck: team check per chat (update, gets the newest marker)

Screen: the model menu of a chat (phone and computer) gets a "Team check" row; under a checked answer a grey note. The existing board ModelTeamCheck (Settings > Model team card, "Who checks the answer") stays next to the new frames.

## What it does
A critic model checks the answer before it is shown. Per chat the row overrides the global switch: Settings (follow the global switch) / On / Off. After a checked answer a grey note shows what the critic did.

## Content
- Menu row: label "Team check" / "בדיקת צוות", the current value as a word and icon ("Settings: Off" / "לפי ההגדרות: כבוי", "On", "Off"), tap opens a 3-option picker (radio, 44 px rows) with one-line explanations; the chosen one has a check mark.
- Grey note under the answer (small, muted but at least 4.5:1): "Checked by a critic: Qwen3 (found 1 mistake, fixed)" / "נבדק על ידי מבקר: Qwen3 (נמצאה טעות אחת, תוקנה)"; variants: "no issues", "could not check" (with Retry). Model name isolated LTR.
- Quote evidence variant: "A quote was not found in this chat's tool results" as a visible line (icon + words).
- States: global switch off and the chat on, no second model loaded (the row explains "Load a second model to use Auto critic"), checking in progress ("Checking..."), done.

## Layout
- 390: menu as a bottom sheet; note wraps under the answer bubble inside its width.
- 1280: dropdown menu; the note is aligned with the answer text.
- Hebrew and English at both widths; also show the in-chat view (the answer bubble with its note).
