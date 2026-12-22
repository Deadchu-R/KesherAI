# ResearchMoveMode — העברה למחקר מעמיק / רגיל

Boards for `apps/web/src/pages/ResearchMove.tsx` (the "Move to deep / regular research" button, its "Moved · Undo"
line) at 390 px (phone) and 1280 px (desktop). Each frame has a Hebrew RTL and an English LTR version. Design prompt:
`docs/design-prompts/11-research-move-button.md`. The page shows the full view and, in its own section
(`id="in-chat"`), the in-chat card.

## Full view

Screen: Tasks › Research and Tasks › Deep Research, on a research task row. Dark KesherAI design (`--bg`, `--panel`,
`--border`, `--accent`), no horizontal scroll at 390 px or 1280 px.

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneDefault | Phone | שורת מחקר: כפתור "עוד" של 44 px שפותח את "העבר למחקר מעמיק" | A research row: a 44 px "More" that opens "Move to deep research" |
| PhoneMoving | Phone | מעביר: כפתור עם מחוון בשם "מעביר…" | Moving: the button with a named spinner "Moving…" |
| PhoneError | Phone | שגיאה: "לא הצלחתי להעביר." וכפתור נסה שוב | Error: "Could not move it." and a Retry button |
| PhoneBlocked | Phone | חסום: הכפתור מושבת והסיבה במילים | Blocked: the button is disabled and the reason is in words |
| PhoneUndo | Phone | "הועבר למחקר מעמיק" עם ביטול ל-8 שניות | "Moved to Deep Research" with Undo for 8 seconds |
| DesktopDefault | Computer | הכפתור בשורה, בסוף השורה | The button inline at the row end |
| DesktopBlocked | Computer | כפתור מושבת עם הסיבה לידו | A disabled button with its reason beside it |
| DesktopUndo | Computer | שורת ביטול מעל הרשימה | The Undo line above the list |

## Layout

- 390: the button is a full-width secondary action under the row's text, never overflowing; long topic titles wrap
  inside the row (`overflow-wrap: anywhere`). 1280: inline at the row end.
- Button min height 44 px; the "More" trigger is at least 44 × 44 px.
- A mode chip on each row (Regular / Deep): icon + word, so the mode is clear on the other tab too.
- The number goes first in the name everywhere (`#76 …`), isolated LTR (`<bdi dir="ltr">`).
- The Undo line is a card (`--panel`, 1 px `--border`, `--radius`), not a blocking dialog; it stays 8 seconds.

## In chat {#in-chat}

<section id="in-chat">

### בתוך הצ'אט (In chat)

The research card as it appears in the conversation: a compact card up to **560 px** wide (full width below that),
dark `--panel` fill, 1 px `--border`, `--radius`, no shadow, no horizontal scroll at 390 px or 1280 px.

| Frame | Board title (עברית) | Board title (English) |
| --- | --- | --- |
| InChatCard | כרטיס מחקר בצ'אט: מספר ראשון, תגית מצב, וכפתור "העבר למחקר מעמיק" אחד | A research card in the chat: number first, a mode chip, and one "Move to deep research" button |
| InChatMoved | אחרי ההעברה: "הועבר למחקר מעמיק" עם ביטול | After the move: "Moved to Deep Research" with Undo |
| InChatBlocked | כבר נשלח ל-Gemini: הכפתור מושבת והסיבה במילים | Already sent to Gemini: the button is disabled, the reason in words |

- Header: `#76` + the title (wraps, up to two lines), mode chip on the end.
- One primary action only; "Open" for the full research view is a secondary link.
- On a phone the card fills the chat column; on the computer it stops at 560 px and aligns to the message start.

</section>

## Copy

| State | Hebrew | English |
| --- | --- | --- |
| Move to deep (on a regular row) | העבר למחקר מעמיק | Move to deep research |
| Move to regular (on a deep row) | העבר למחקר רגיל | Move to regular research |
| More | עוד | More |
| Moving | מעביר… | Moving… |
| Error | לא הצלחתי להעביר. | Could not move it. |
| Retry | נסה שוב | Retry |
| Moved | הועבר למחקר מעמיק | Moved to Deep Research |
| Undo | ביטול | Undo |
| Blocked (sent) | כבר נשלח ל-Gemini, החזר אותו להמתנה קודם | Already sent to Gemini, return it to waiting first |
| Mode chip | רגיל / מעמיק | Regular / Deep |

## Notes

- Hebrew first, `dir="rtl"` at the root; English is the LTR twin of the same board at both sizes. Arrows that point
  mirror; the undo arrow and spinner stay.
- No emoji in titles or labels in the boards (the code's 🔭 / 📄 are drawn as icons). Status is never colour alone.
- Motion: 120–200 ms ease-out; `prefers-reduced-motion` turns it off.
