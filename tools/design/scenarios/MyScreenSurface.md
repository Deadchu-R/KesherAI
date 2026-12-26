# MyScreenSurface — המסך שלי בתוך הצ'אט

Boards for `apps/web/src/MyScreenSurface.tsx` (the `my_screen` chat surface: the Home inside the chat), at the state of commit `3a429d9` on `main` (Home: calendar events, 5-minute filter, edit mode, tool blocks, empty start, chat card). Each frame has a Hebrew RTL and an English LTR version at 390 px (phone), and every board shows the in-chat view (the card in the message, and the panel opened in the chat's side panel).

The file has two parts and no page of its own: `MyScreenCard` (the card in the message) and `MyScreenPanel` (the side panel, through `StatusPanel`). Both answer through the same API calls as the Home (`useNeeds`, `useToday`), and both end with the link "Open my screen" (`#/`).

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneCard | Phone 390 px, chat card | כרטיס המסך שלי בצ'אט: מה מחכה עם מספר, שלושת הראשונים וקישור למסך המלא | The My screen card in the chat: what waits with a count, the first three, and a link to the whole screen |
| PhoneCardEmpty | Phone 390 px, chat card | כרטיס ריק: אין כרגע מה לאשר או לענות, והקישור למסך נשאר | Empty card: nothing to approve or answer right now, and the link to the screen stays |
| PhonePanel | Phone 390 px, side panel | חלונית המסך שלי: מחכה לך עם סינון של 5 דקות, ומתחתיה היום מהיומן | The My screen panel: waiting for you with the 5-minute filter, and today from the calendar below it |
| PhonePanelQuick | Phone 390 px, side panel | "יש לי 5 דקות" פעיל: רק מה שלוקח עד 5 דקות, עם הערה שזו הערכה | "I have 5 minutes" on: only what takes up to 5 minutes, with a note that it is an estimate |
| PhonePanelToday | Phone 390 px, side panel | היום בחלונית: אירועי היומן המחובר, או שורה שאומרת שאין יומן מחובר | Today in the panel: the connected calendar's events, or a line saying no calendar is connected |
| InChatBoth | In-chat, card and panel | המסך שלי בתוך השיחה: כרטיס קצר בהודעה וחלונית מלאה בצד, אותו רכיב | My screen inside the chat: a short card in the message and a whole panel beside it; one component |

## Before and after

The screen is new in `3a429d9` (the file was added there), so there is no old board to show next to the new one. The look it shares with `HomeLive` (cards, accent stripe, warn tone for approvals) did not change. What the new boards add to the Home surfaces:

| Part | Before (`3a429d9^`) | After (`3a429d9`) |
| --- | --- | --- |
| Chat card | No My screen surface | "What waits · N", up to three need cards, link "Open my screen" |
| Side panel | No My screen surface | Title "My screen", waiting list with categories and the 5-minute chip, today's schedule, link "Open my screen"; full-size toggle |

## Layout

- Card: `.card.stack.status-card.home-cols.home-narrow`, `--panel` background, 1 px `--border`, `--radius`, no shadow. One section: bold heading, up to three `NeedCard`s (`slice(0, 3)`), then the link.
- Panel: `StatusPanel` with a home icon, the title, the full-size toggle (`full` / `onFull`) and class `my-screen-panel`; inside, one `home-cols home-narrow` section with `HomeNeeds`, `HomeToday` and the link. At 390 px it is one column, so the panel and the card read the same.
- Need cards: approval cards use the warn tone with "Allow" as the one primary button and "Deny" as secondary; question cards have an "Answer" / "Open" link. Each shows the estimated minutes and how long it has waited. The "I have 5 minutes" chip is `aria-pressed` and uses `--accent-soft` when on.
- Rows are 44 px high on a phone; buttons keep their size when busy. Never colour alone: counts and states are also in words.
- Hebrew first, `dir="rtl"` at the root; English is the LTR twin. Titles of chats, times and durations are isolated LTR (`<bdi dir="ltr">`). Pointing arrows mirror; check and clock icons stay. Motion 120–200 ms ease-out, off under `prefers-reduced-motion`. No emoji in titles, labels or buttons (the code's panel icon is drawn as a line icon on the board). Tokens only (`--panel`, `--border`, `--accent`, `--accent-soft`, `--warn`, `--radius`, `--sp-*`).

## Copy

Every string is copied from `MyScreenSurface.tsx`, `HomeNeeds.tsx` and `HomeToday.tsx` at `3a429d9`.

| State | Hebrew | English |
| --- | --- | --- |
| Card heading | מה מחכה · N | What waits · N |
| Empty | אין כרגע מה לאשר או לענות. | Nothing to approve or answer right now. |
| Open | פתח את המסך שלי | Open my screen |
| Panel title | המסך שלי | My screen |
| Waiting heading | מחכה לך · N | Waiting for you · N |
| 5-minute chip | יש לי 5 דקות | I have 5 minutes |
| 5-minute note | מוצג רק מה שלוקח עד 5 דקות (הערכה). | Showing only what takes up to 5 minutes (an estimate). |
| Approval title | אישור: purpose / reason / tool | Approve: purpose / reason / tool |
| Allow / Deny | אשר / דחה | Allow / Deny |
| Answer / Open | ענה / פתח | Answer / Open |
| Today heading | היום · N | Today · N |
| All day | כל היום | All day |
| Minutes | N דק׳ | N min |
| When free | כשפנוי | When free |
| Nothing today | אין שום דבר בלוח הזמנים להיום. | Nothing on the schedule today. |
| No calendar | אין יומן מחובר. חיבור יומן | No calendar connected. Connect a calendar |

## Notes

- Every board title above is at most 160 characters.
- Edit mode (order and hide blocks) and the tool blocks belong to the full Home, not to this surface; the chat card and panel show only waiting and today.
