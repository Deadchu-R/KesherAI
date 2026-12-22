# MemoryRecall — איזה זיכרון נכלל בתשובה

Boards for `apps/web/src/chat/MemoryRecall.tsx` (the memory indicator in the conversation, rendered from the
`memory_recall` event in `pages/Conversation.tsx`), at the state of inbox task `r-20261221-111` / `53f8a04`. Each frame
has a Hebrew RTL and an English LTR version at 390 px (phone) and 1280 px (desktop), and every frame also shows the
in-chat view (the chip as a line in the conversation, opened inline under the answer).

The component draws no page: it is a closed `details` chip ("Memory included in context") in the `.memory-chips` row.
Opened, it loads `/api/memory` once, lists only the facts whose ids were captured when the turn prompt was built, and lets
the user edit one fact (a `PUT` with the old fact as `expected`). Edits apply to future replies only.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| Closed | Phone, in chat | תשובה עם זיכרון: מתחת להודעה שורה סגורה "זיכרון שנכלל בהקשר", בלי לטעון כלום עד הפתיחה | An answer with memory: a closed "Memory included in context" line under the message, nothing loaded until opened |
| Loading | Phone, in chat | הפתיחה הראשונה: השורה נפתחת ומציגה "טוען זיכרון…" עד שהרשימה מגיעה | First open: the line expands and shows "Loading memory…" until the list arrives |
| Facts | Phone, in chat | הרשימה פתוחה: כותרת נושא ומתחתיה הפריט, כפתור עריכה לכל פריט, הערה שהעריכה תחול על תשובות עתידיות וקישור לניהול זיכרון | Open list: a topic title with its fact, an Edit button per fact, a note that edits apply to future replies, and a Manage memory link |
| Editing | Phone, in chat | עריכת פריט: שדה טקסט עד 300 תווים, שמירה וביטול; שמירה מושבתת כשהשדה ריק | Editing a fact: a text field up to 300 characters, Save and Cancel; Save is off while the field is empty |
| Saving | Phone, in chat | בזמן שמירה: השדה והכפתורים מושבתים, ובסיום הרשימה מתעדכנת בנוסח החדש | While saving: the field and buttons are off, and when it ends the list shows the new wording |
| SaveFailed | Phone, in chat | השמירה נכשלה: הודעת שגיאה מעל הרשימה, העריכה נשארת פתוחה והטקסט לא אבד | Saving failed: an error above the list, the edit stays open and the text is kept |
| SomeGone | Phone, in chat | חלק מהפריטים נמחקו מהזיכרון: מוצגת הערה, והפריטים שנשארו ברשימה | Some facts were removed from memory: a note shows and the remaining facts stay listed |
| LoadFailed | Phone, in chat | טעינת הזיכרון נכשלה: הודעת שגיאה וקישור לניהול זיכרון | Memory could not load: an error and the Manage memory link |
| Desktop | Computer, in chat | אותו כרטיס במחשב: השורה בעמודת השיחה והרשימה פתוחה מתחת לתשובה, רוחב מלא | The same card on the computer: the line in the conversation column and the list open under the answer, full width |

## Copy

Every string is copied from `apps/web/src/chat/MemoryRecall.tsx` at `53f8a04` (Hebrew goes through `he$`, so it shows
verbatim; English as written in the code).

| State | Hebrew | English |
| --- | --- | --- |
| Chip (summary) | זיכרון שנכלל בהקשר | Memory included in context |
| Loading | טוען זיכרון… | Loading memory… |
| Load error | טעינת הזיכרון נכשלה | Could not load memory |
| Some facts gone | חלק מהפריטים כבר אינם בזיכרון | Some recalled facts are no longer in memory |
| Note | הנוסח העדכני בזיכרון. עריכות יחולו על תשובות עתידיות. | Current wording in memory. Edits apply to future replies. |
| Edit button | עריכה | Edit |
| Field label | פריט זיכרון | Memory fact |
| Save / Cancel | שמירה / ביטול | Save / Cancel |
| Save error | השמירה נכשלה. אפשר לסגור ולפתוח שוב כדי לטעון את הזיכרון העדכני. | Could not save. Close and reopen to load the current memory. |
| Link | ניהול זיכרון | Manage memory |

## Before and after

The screen is new in `53f8a04`: before it, a reply that used memory showed nothing about it, so there is no old board to
set beside the new one.

| Frame | Before | After (111) |
| --- | --- | --- |
| Under an answer that used memory | Nothing. | A closed chip line "זיכרון שנכלל בהקשר". |
| Seeing the facts | Only the Memory page, with no link to the turn. | The facts used for this answer, opened in place. |
| Correcting a fact | Memory page only. | Edit inside the chip; the old fact is sent as `expected`, so a changed fact is refused, not overwritten. |

## Style rules

- Tokens only: the chip is `.memory-chip` in the `.memory-chips` row; `.memory-recall` is block, wraps long words
  (`overflow-wrap: anywhere`), the list is a grid with `gap: var(--sp-2)` and `padding-inline-start: 1.4em`, and the
  field is full width. Buttons use `.chip-text`. No hard-coded hex, no shadow.
- Hebrew is RTL and the English frame LTR; topic titles and fact text use `dir="auto"`, so a Hebrew fact in an English
  UI (and the other way round) reads correctly. Indent uses the logical `padding-inline-start`.
- At 390 px the list is one column, the field is full width with Save and Cancel under it, and each target is 44 px high.
- Status is text, not colour alone: loading is `role="status"`, errors are `role="alert"`; the summary is a real
  `summary`, so it opens by keyboard.
- Open item for the code: the summary starts with a 🧠 emoji (`aria-hidden`). The design rules allow no emoji in the UI,
  so the boards draw the chip with the token icon instead; the code should follow.
- The in-chat view is the chip as a line under the assistant message; it does not open the side panel.
