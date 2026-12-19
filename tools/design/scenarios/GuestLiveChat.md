# GuestLiveChat — צ'אט חי של אורח בדסקטופ, חלונית צד וטלפון

Boards for `apps/web/src/GuestLiveChat.tsx` (the owner's chat as a guest sees it: messages as they arrive, the answer as
it is written, who is typing, and a composer when the owner allows replies), at the state of inbox task
`r-20261201-161` / commit `2655596`. Each frame has a Hebrew RTL and an English LTR version at 390 px (phone) and
1280 px (desktop), and every board also shows the in-chat view (the guest page is a card in the shared-chat message
and opened into the chat's side panel).

The screen is a live view inside the guest app (`GuestApp.tsx`): the message history, the writing answer while the
owner's model works, the typing line, an error, and a composer when `replies.canSend` (otherwise the muted line with
the server's reason, e.g. the daily limit). It draws no header of its own: the guest app's page frame sits above it.

## The change of r-20261201-161 (what the after boards show)

The look of the messages did not change. What changed is how a screen reader follows the live chat:

| | Before (`6fb2064`) | After (`265559699`, r-20261201-161) |
| --- | --- | --- |
| The history | A plain `stack`: no role, no live region. | `div.guest-log` with `role="log"`, `aria-live="off"`, `aria-busy={live.busy}` and the label "היסטוריית השיחה" / "Chat history". |
| The writing answer | `.msg.guest-writing` with `aria-live="polite"`: every streamed fragment was announced over and over. | No live region on the message: the stream never speaks. |
| "Answering…" | `p.muted.small role="status"` inside the stream area. | Same element, now inside the log with `aria-busy` on it; the visual state is unchanged. |
| Answer ready | Nothing announced. | New permanent `sr-only` `role="status" aria-live="polite" aria-atomic` that says once, when `busy` goes false: "התשובה מוכנה" / "The answer is ready". |
| Typing line, error, composer | Unchanged (`role="status"`, `role="alert"`, textarea + Send). | Unchanged. |

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| AfterPhoneHe | Phone, Hebrew | טלפון 390 בעברית: התמליל ב-role log בלי aria-live בזמן הזרמה, ושורה סמויה אחת "התשובה מוכנה" כשהתשובה מוכנה | Phone 390 in Hebrew: the transcript is a role log with no aria-live while it streams, and one hidden "The answer is ready" line when it ends |
| AfterPhoneEn | Phone, English | Phone 390 in English: the same board LTR; the writing answer carries no live region and the ready line is screen-reader only | Phone 390 in English: the same board LTR; the writing answer carries no live region and the ready line is screen-reader only |
| AfterDesktopHe | Computer, Hebrew | דסקטופ בעברית: אותה הזרמה בלי להודיע על כל קטע; aria-busy מסמן טעינה על התמליל עצמו | Desktop in Hebrew: the same stream, silent; aria-busy marks loading on the transcript itself |
| AfterDesktopEn | Computer, English | Desktop in English: the same board LTR at the desktop width | Desktop in English: the same board LTR at the desktop width |
| InChatCard | Chat, card | הכרטיס בצ'אט: הקומפוננטה ככרטיס בהודעת הצ'אט המשותף, באותו תמליל חי ובקומפוזר | The chat card: the component as a card in the shared-chat message, the same live transcript and composer |
| SidePanel | Chat, side panel | חלונית הצד: התמליל הפתוח בפאנל הצ'אט, זה רכיב אחד בשלוש הצגות | The side panel: the transcript opened in the chat's side panel; one component, three views |

## Copy

Every string is copied from `apps/web/src/GuestLiveChat.tsx` at `265559699` (Hebrew verbatim, English as in the code).

### Messages and names

| | Hebrew | English |
| --- | --- | --- |
| Loading | טוען… | Loading… |
| Owner | הבעלים | Owner |
| The owner typing | הבעלים | The owner |
| This guest's messages | את/ה | You |
| Loading (error fallback) | (the error text) | (the error text) |
| Removed guest message | (הבעלים מחק את ההודעה) | (removed by the owner) |
| Log label (`guest-log`) | היסטוריית השיחה | Chat history |
| Answering (busy, nothing written yet) | עונה… | Answering… |
| Ready (new, sr-only status) | התשובה מוכנה | The answer is ready |
| Typing, one name | {name} מקליד/ה… | {name} is typing… |
| Typing, several names | {names} מקלידים… | {names} are typing… |

### Composer (only when `replies.canSend`)

| | Hebrew | English |
| --- | --- | --- |
| Textarea label | הודעה לשיחה | Message to the chat |
| Placeholder | כותב/ת בתור {name}… | Writing as {name}… |
| Send | שלח | Send |
| Tools note | הבעלים מאשר כל פעולה של כלי שהודעה שלך מבקשת. | The owner approves every tool action your message asks for. |
| No-tools note | הודעות של אורחים נענות בלי כלים. | Guests' messages are answered without tools. |
| Replies closed (`replies.why`) | (the server's reason) | (the server's reason) |

## Style rules

- Tokens only, as in `styles.css`: the log and messages are flat, on `--bg` with `--panel`/`--raised` surfaces; the guest
  bubble keeps its 3 px `--accent` start stripe (`.msg.user.from-guest`) and `--raised` fill; the writing answer keeps
  its 0.85 opacity (`.guest-writing`). No new colour, no shadow on the flat messages.
- The ready line is `.sr-only`: 1 px, clipped, never visible; the visible "answer ready" state is the message itself
  appearing, so the screen reader gets the word once and the eye gets the text.
- The typing line keeps its `✎` glyph with the word next to it (the icon never carries meaning alone).
- Type: body `--fs-4`, names and meta `--muted` 12 px (`.guest-from`), composer buttons 44 px on the phone row.
- Hebrew RTL and English LTR at 390 and 1280; message text is `dir="auto"`, IDs and times isolated.
- Motion: none of its own; the writing answer appears as text arrives, the ready line is silent.