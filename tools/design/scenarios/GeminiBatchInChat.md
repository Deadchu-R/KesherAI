# GeminiBatchInChat — כרטיס האצווה ל-Gemini בצ'אט

Boards for `apps/web/src/pages/GeminiBatchInChat.tsx` (`GeminiBatchInChatCard`, commit 7ddfb24). Static board
`GeminiBatchInChat.html`: Hebrew RTL and English LTR at 390 px (phone), and a section `id="in-chat"` ("בתוך הצ'אט")
with the card inside the chat, at most 560 px wide. Tokens only (same set as ModelTeamCheck). The component is not
mounted in a route yet, so this is an HTML board and not a JSON scenario.

The card is `.gbatch-inchat` (`.card.stack`, `data-state`): a header row (📦 title, ↻ Refresh) and one of five states
from `batchCardState`. Buttons are 44 px; long text wraps.

## Frames (each in Hebrew and English)

| Frame | Board title (עברית) | Board title (English) |
| --- | --- | --- |
| Before | לפני: כרטיס הסטטוס הישן, טקסט בלבד ו״למשימות ›״ בלי התקדמות ובלי פעולות | Before: the old status card, text only and Tasks › with no progress and no actions |
| Loading | טעינה: שתי שורות שלד ו״טוען את מצב האצווה…״ | Loading: two skeleton rows and "Loading the batch…" |
| Empty | ריק: ״אין פריטים באצווה כרגע.״ | Empty: "Nothing in the batch right now." |
| Error | שגיאה: ״לא הצלחנו לטעון את האצווה.״ וכפתור ״נסו שוב״ | Error: "Could not load the batch." with a Try again button |
| In progress | בטיפול: 2 מתוך 8 בטיפול ב-Gemini, ייבוא וביטול | In progress: 2 of 8 in progress at Gemini, Import and Cancel |
| Done | הושלם: ״✓ הכול הושלם.״ אחרי ייבוא או ביטול | Done: "✓ All done." after Import or Cancel |

All titles are under 160 characters.

## Behaviour shown

- Loads `/api/gemini-batch` and polls every 15 s; ↻ reloads at once.
- In progress (any row with `state: "sent"`): `<progress>` of sent over all rows, plus ⬇ Import (marks the sent items
  done) and ✕ Cancel (puts them back to waiting). Nothing is sent as a chat message.
- Done shows after Import or Cancel when none are left in progress; error wins over every other state.
