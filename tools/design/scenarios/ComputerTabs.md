# ComputerTabs Refreshed — טאבי המחשבים בשורת הכלים

Boards for `apps/web/src/ComputerTabs.tsx` (the tabs for the user's other computers, in the top bar of the desktop app),
at the state of inbox task `r-20261224-94` / commit `243e31d` (branch `gcli/r-20261224-94-16`).

The change of `243e31d` is internal only: the 60-second refresh now uses `startVisiblePoll` from
`apps/web/src/visible-poll.ts` instead of a plain `setInterval`, so the refresh stops while the window is hidden
and resumes when it comes back. The look did not change: the same `.pc-tabs` strip, the same selected tab, the same
LEDs and the same offline wording. The before and after boards below are therefore the same picture, drawn side by
side so the reviewer can see that nothing moved.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| BeforeDesktopHe | Computer, Hebrew | טאבי המחשבים בשורת הכלים: המחשב הזה מסומן, מחשב מחובר עם ↗ ומחשב לא זמין עם "· לא זמין" | Computer tabs in the top bar: this computer selected, a linked computer with ↗ and an offline one with "· offline" |
| BeforeDesktopEn | Computer, English | Computer tabs in the top bar, LTR: this computer selected, a linked computer with ↗ and an offline one with "· offline" | Computer tabs in the top bar, LTR: this computer selected, a linked computer with ↗ and an offline one with "· offline" |
| AfterDesktopHe | Computer, Hebrew | טאבי המחשבים אחרי 243e31d: אותו מראה בדיוק, הרענון כל 60 שניות נעצר כשהחלון מוסתר | Computer tabs after 243e31d: the same look, the 60-second refresh stops while the window is hidden |
| AfterDesktopEn | Computer, English | Computer tabs after 243e31d, LTR: the same look, the 60-second refresh stops while the window is hidden | Computer tabs after 243e31d, LTR: the same look, the 60-second refresh stops while the window is hidden |
| AfterPhoneHe | Phone, Hebrew | טלפון 390 בעברית: הטאבים מוגבלים ל-40vw וגוללים אופקית, בלי שום שינוי במראה | Phone 390 in Hebrew: the tabs are capped at 40vw and scroll sideways, with no change in the look |
| AfterPhoneEn | Phone, English | Phone 390 in English: the tabs are capped at 40vw and scroll sideways, with no change in the look | Phone 390 in English: the tabs are capped at 40vw and scroll sideways, with no change in the look |
| InChatCard | Chat, card | כרטיס הצ'אט: שורת הטאבים ככרטיס בהודעת הצ'אט, באותו מראה ובאותו מצב נבחר | The chat card: the tab strip as a card in the chat message, the same look and the same selected state |
| SidePanel | Chat, side panel | חלונית הצד: שורת הטאבים הפתוחה בפאנל הצ'אט, רכיב אחד בשלוש הצגות | The side panel: the tab strip opened in the chat's side panel; one component, three views |

## Before and after

The two columns are meant to be read side by side. The look is identical; only the refresh behaviour changed.

| Frame | Before (`243e31d~1`) | After (`243e31d`) |
| --- | --- | --- |
| DesktopHe | `setInterval(load, 60_000)` runs even while the window is hidden | `startVisiblePoll(load, 60_000)` pauses while the window is hidden and resumes when it returns |
| DesktopEn | Same as the Hebrew board, LTR | Same as the Hebrew board, LTR |
| PhoneHe | Same strip, capped at `40vw` under 640 px | Same strip, capped at `40vw` under 640 px |
| PhoneEn | Same strip, capped at `40vw` under 640 px | Same strip, capped at `40vw` under 640 px |
| InChatCard | The strip as a card in the chat message | The strip as a card in the chat message |
| SidePanel | The strip opened in the chat's side panel | The strip opened in the chat's side panel |

## Layout (from `styles.css`, `.pc-tabs`)

- Strip: `display: flex`, gap 2 px, `max-width: 46%` (40 vw under 640 px), horizontal scroll with no scrollbar,
  2 px padding, `--r-2` radius, `--bg` fill and a 1 px `--border` outline.
- Tab: 26 px high, 10 px side padding, 6 px gap, transparent fill, `--muted` text; the selected tab (`.on`) gets
  `--raised` fill and `--text` colour. Hover on an unselected, enabled tab turns the text to `--text`.
- LED: `.hub-led.ok` for a reachable computer, `.hub-led.off` for one that is not; the LED never carries meaning
  alone, the word next to it does.
- Online tab: name plus `↗` (opens in its own window). Offline tab: name plus `· לא זמין` / `· offline`, disabled
  at 0.55 opacity.
- The strip renders only in the desktop app, only when there is another computer, and never on a remote host.
- The selected tab is always "המחשב הזה" / "This computer", with the host name after a `·` when one is given.

## Copy

Every string is copied from `apps/web/src/ComputerTabs.tsx` at `243e31d` (Hebrew verbatim, English as in the code).

| | Hebrew | English |
| --- | --- | --- |
| Strip label (`aria-label`) | המחשבים שלי | My computers |
| This computer | המחשב הזה | This computer |
| Opens in its own window (`title`) | נפתח בחלון משלו | Opens in its own window |
| Not reachable now (`title`) | לא זמין כרגע | Not reachable now |
| Offline suffix | · לא זמין | · offline |

## Style rules

- Tokens only, as in `styles.css`: `--bg`, `--border`, `--raised`, `--text`, `--muted`, `--r-2`. No hard-coded hex,
  no one-off radius or size, no shadow on the flat strip.
- Hebrew RTL and English LTR at 390 px (phone) and 1280 px (desktop); names are `dir="auto"`, the `↗` and the
  offline suffix are `aria-hidden` so the screen reader reads the name and the state once.
- Status is never colour alone: the LED is paired with `↗` or the word "לא זמין" / "offline".
- Motion: none of its own; the refresh is silent, and the strip only re-renders when the list changes.
