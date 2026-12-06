# Board RunsAttemptsFold: one row per task, earlier attempts folded inside (update, gets the newest marker)

Screen: Runs (`#/runs`), the list beside the transcript. Keep the existing Runs board next to it (old board beside the new one).

## What it does
A task that ran more than once (another model, a retry) shows as ONE row: its newest run. A line "2 earlier attempts" / "2 ניסיונות קודמים" under the row opens the older runs inside it; each older run shows its model, its own state (done / failed) and how long it took. Tapping any of them opens its transcript. If a link opens an older run, its row opens by itself.

## Content
- Row (as today): task title, time taken, agent and model, failure chip, last step, branch.
- Fold toggle under the row: arrow icon + "N earlier attempts"; collapsed and open states drawn as separate frames; keyboard focus ring visible.
- Attempt line: state dot + the state word, model name (LTR), duration. A failed attempt carries its short failure chip.
- States: one run (no toggle), several runs collapsed, several open, an attempt picked, empty list, loading, cannot reach the PC.

## Layout
- 390: attempts indented 14 px, full width, 44 px high; names cut with an ellipsis and the full name shown in the transcript header; the toggle is a 44 px target. 1280: same, list left and transcript right.
- Hebrew (RTL) and English (LTR) at both widths; model names and branches isolated LTR.
- In the chat the Runs page opens as a panel: show the same list inside the panel at 390.
