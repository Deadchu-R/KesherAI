# NumberMatch — צמד מספר לאישורים מסוכנים

Boards for `apps/web/src/chat/NumberMatch.tsx` (the number-match gate inside both approval cards, `ChatCards.tsx` and
`ControlApproval.tsx`), at the state of inbox task `r-20261218-45` / `0a`. Each frame has a Hebrew RTL and an English LTR
version at 390 px (phone) and 1280 px (desktop), and every frame also shows the in-chat view (the approval card as a card
in the conversation message, and opened into the chat's side panel).

The component itself draws no page: it returns the panel above the approval buttons, the gate on Approve (`blocked`),
the body fields for the answer, and an error hook (`fail`) with the server's refusal text. So every board here is an
approval card with that panel, not a page of its own.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PcCode | Computer, chat card | בקשת סוכן מסוכנת: הכרטיס מציג קוד גדול 47 ולאישור יש רמז שהמספר מוצג רק כאן | Agent asks a high-risk step: the card shows the big code 47 and Approve, with a note the number is shown only here |
| PhonePick | Phone, chat card | הטלפון מקבל בקשה מסוכנת: שלושה מספרים לבחור, סמן מסומן כברירת מחדל ואישור פעם אחת עד שהמספר נבחר | The phone gets a risky ask: three numbers to pick from, one pre-selected, and one-time Approve until the number is picked |
| PhoneRemembered | Phone, chat card | הטלפון מקבל בקשה מסוכנת: מסומן "לזכור את המכשיר 30 יום", אישור בלחיצה אחת ואחריה כרטיס ללא מספר | The phone gets a risky ask: "remember this device 30 days" is ticked, one tap approves, and the next card has no number |
| WrongNumber | Phone, chat card | הטלפון בוחר מספר שגוי: הכרטיס שומר את הבחירה ומציג את שגיאת הדחייה מהשרת | The phone picks a wrong number: the card keeps the pick and shows the server's denial error |
| SpentCode | Phone, chat card | הקוד פג תוקף או נוצל: אין מספרים לבחור, אישור מושבת ונשארת רק דחייה | The code ended or was used: no numbers to pick, Approve is off and only Deny stays |
| PhoneBlocked | Phone, chat card | הגדרת "חסימת אישורים מסוכנים מהטלפון" פעילה: הכרטיס מציג הודעה ואישור מוסתר, רק דחייה | The "block high-risk approvals from the phone" setting is on: the card shows the note and hides Approve, Deny only |
| EditCard | Computer, chat card | בקשה עם גרסה לעריכה: קוד המספר נשאר מוצג וגם גרסה ערוכה עוברת את צמד המספר | An ask with an editable version: the code stays shown and the edited version goes through the number match too |
| SettingsDevices | Settings page, desktop and phone | הגדרות › טלפון › מכשירים מקושרים לאישורים: רשימת מכשירים, ימי חיוב ובחירת "גם לפעולות שלא ניתן לבטל" | Settings › Phone › Devices paired for approvals: the device list, pairing days and "also for steps that cannot be undone" |

## Copy

Every string below is copied from `apps/web/src/chat/NumberMatch.tsx` at `45418e5` (Hebrew is wrapped in `he$` and so is
shown verbatim; English as written in the code).

### The panel above the approval buttons

| State | Hebrew | English |
| --- | --- | --- |
| Computer, high-risk ask, code shown | קוד לאישור מהטלפון | Code for approving from the phone |
| Computer, code line | 47 | 47 |
| Computer, note | מוצג רק כאן. מי שמאשר מהטלפון צריך לבחור את המספר הזה. | Shown only here. Whoever approves from the phone must pick this number. |
| Phone, ask still waiting | בקשה מסוכנת: בחרו את המספר שמוצג במחשב כדי לאשר. | Risky ask: pick the number shown on the computer to approve. |
| Phone, choices | 47 · 12 · 83 | 47 · 12 · 83 |
| Phone, remember device | לזכור את המכשיר הזה 30 יום: אישור בלחיצה אחת, בלי מספר | Remember this device for 30 days: approve with one tap, no number |
| Phone, code ended | הקוד פג תוקף או נוצל. | The code ended or was used. |
| Paired device, later ask | מכשיר מקושר לאישורים: לחיצה אחת מספיקה | Paired for approvals: one tap is enough |
| Phone, ask is computer-only | אישור פעולה מסוכנת רק מהמחשב | High-risk steps are approved on the computer only |

### Errors (`fail`, from the server's answer to the approval)

| Answer | Hebrew | English |
| --- | --- | --- |
| 403 wrong number | המספר שגוי: הבקשה נדחתה. | Wrong number: the ask was denied. |
| 403 computer only | אישור פעולה מסוכנת רק מהמחשב | High-risk steps are approved on the computer only |
| 409 code spent | הקוד פג תוקף או נוצל. דחו, או בקשו שוב במחשב. | That code ended or was used. Deny, or ask again on the computer. |
| 428 no pick yet | בחרו קודם את המספר שמוצג במחשב. | Pick the number shown on the computer first. |

### Approval card buttons (unchanged, shown for context)

| | Hebrew | English |
| --- | --- | --- |
| Allow once | אשר פעם אחת | Allow once |
| Deny | דחה | Deny |
| Edited version | אשר את הגרסה הערוכה | Allow the edited action |

### Settings › Phone › Devices paired for approvals (`ApprovalDevicesSection.tsx`)

| | Hebrew | English |
| --- | --- | --- |
| Section title | מכשירים מקושרים לאישורים | Devices paired for approvals |
| Summary | מכשיר שמאשר ממחשב או מטלפון מקושר פעם אחת צריך מספר רק עוד פעם אחד, אחרי שהתקופה שלו חולפת. | A device that approved once from this computer or from a paired phone needs the number only one more time, after its period runs out. |
| Pairing period | תקופת צימוד (ימים) | Pairing period (days) |
| Checkbox | לבקש את המספר גם ממכשיר מקושר לפעולות שאי אפשר לבטל (מחיקה, תשלום, שליחה החוצה) | Still ask the number on a paired device for steps that can't be undone (delete, payment, sending out) |
| Device row | <label> · הותאם <date> · פג <date> · השתמש לאחרונה <date> · מכשיר זה | <label> · paired <date> · ends <date> · last used <date> · this device |
| Remove | הסר | Remove |
| Loading | …טוען מכשירים… | …loading devices… |
| Error | לא ניתן לטעון או לשמור את הרשימה. | The list could not be loaded or saved. |

## Before and after

The board below is the state before inbox task `r-20261218-45` (`NumberMatch.tsx` as added in `d6bf2c8`). The layout did
not change; the copy on the phone did, and one new panel appeared. The two columns are meant to be read side by side.

| Frame | Before (5.12) | After (45 · 0a) |
| --- | --- | --- |
| Computer code panel | Same: "קוד לאישור מהטלפון" + the 2-digit code + the note. | Same, unchanged. |
| Phone pick line | בקשה מסוכנת: בחרו את המספר שמוצג במחשב כדי לאשר. | Same, unchanged. |
| Remember the device | Not there: every ask on the phone was a number. | New checkbox under the three numbers: "לזכור את המכשיר הזה 30 יום…" (ticked by default). |
| Paired device | Not there: no pairing. | New note on later asks: "מכשיר מקושר לאישורים: לחיצה אחת מספיקה". |
| Wrong number (403) | המספר שגוי: הבקשה נדחתה. | Same text, but the ask was already denied on the server. |
| Computer-only refusal | Not there. | New: "אישור פעולה מסוכנת רק מהמחשב" (403, and the phone-blocked note). |
| Settings | Settings › Phone held only the "number match" toggle. | Settings › Phone adds "מכשירים מקושרים לאישורים": the device list, the pairing period and the irreversible-steps checkbox. |

## Style rules

- The panel uses the card's own tokens only: `.nm-box` (the card's surface and radius), `.nm-code` (the display size,
  tabular numerals, `dir="ltr"`), `.nm-choices` (a wrapping row, 44 px targets), `.nm-err` (the error colour).
- Status is not colour alone: the picked number is `aria-pressed` and gets the primary style; the error is `role="alert"`
  and reads as text.
- No emoji in the panel, no hard-coded hex, no shadow on the flat card.
- At 390 px the three choice buttons wrap in one row (64 px wide each) and the remember line wraps under them; the code
  panel keeps its two lines.
- The in-chat view is the same panel inside the approval card, both as a message card and opened into the side panel.

## Next (inbox task 0b, Roee 20.12): no number on the phone, device lock instead

Design board first, old next to new. The number-match step is removed from the high-risk approval card on the phone
(and on the watch and in the remote view, where the same card shows). Approve once and Deny stay. A high-risk Approve on
the phone asks for the phone's own confirmation: Android BiometricPrompt (fingerprint or face), with the device
credential (PIN, pattern, password) as the fallback. Normal-risk approvals are unchanged and ask for nothing extra.
Hub sealing and the audit log are unchanged. Every frame has Hebrew RTL and English LTR at 390 px.

| Frame | Old (number match) | New (device lock) |
| --- | --- | --- |
| Phone, high-risk card | Panel "בקשה מסוכנת: בחרו את המספר שמוצג במחשב כדי לאשר." + three numbers (47 · 12 · 83) + "remember device" tick; Approve stays off until a number is picked. | No panel, no numbers, no tick. The card shows the action, then "אשר פעם אחת" and "דחה". Approve is enabled at once. |
| Tap Approve (switch on) | Sends the picked number with the approval. | The system sheet opens: "אשרו עם טביעת אצבע או נעילת המכשיר" / "Confirm with your fingerprint or device lock". Success sends the approval. |
| Cancel or fail the sheet | Not there. | The card stays as it was and nothing is sent. One line under the buttons: "האישור בוטל. לא נשלח דבר." / "Confirmation cancelled. Nothing was sent." Deny works without the sheet. |
| No lock on the phone | Not there. | Approve works with one tap and a note: "אין נעילה במכשיר: האישור בלחיצה אחת." / "No device lock set: approval is one tap." |
| Computer, high-risk card | Big code 47 with the "מוצג רק כאן…" note. | No code, no note. Same Approve / Deny. |
| Watch and remote view | Number choice drawn inside the card. | Same card without numbers; Approve on the watch hands over to the phone sheet. |
| Wrong number / spent code errors | 403, 409, 428 texts. | Gone with the step. |
| Settings › Phone | "Number match" toggle and the "מכשירים מקושרים לאישורים" section. | Switch "אישור בטביעת אצבע או נעילת מכשיר" / "Confirm approvals with fingerprint or device lock", on by default, high-risk steps only. Off: Approve is one tap. |

### New copy

| State | Hebrew | English |
| --- | --- | --- |
| Sheet title | אישור פעולה מסוכנת | Approve a high-risk step |
| Sheet subtitle | אשרו עם טביעת אצבע או נעילת המכשיר | Confirm with your fingerprint or device lock |
| Cancelled | האישור בוטל. לא נשלח דבר. | Confirmation cancelled. Nothing was sent. |
| No lock set | אין נעילה במכשיר: האישור בלחיצה אחת. | No device lock set: approval is one tap. |
| Settings switch | אישור בטביעת אצבע או נעילת מכשיר | Confirm approvals with fingerprint or device lock |
| Settings hint | רק לפעולות מסוכנות. כבוי: לחיצה אחת מאשרת. | High-risk steps only. Off: one tap approves. |

### Style rules for the new frames

- The card keeps its own tokens; the removed panel leaves no gap (buttons move up, 44 px targets, wrap at 390 px).
- The system sheet is drawn by Android, not by the app: the board shows it as a labelled placeholder, not a mock-up.
- The cancel note is `role="status"` text, not colour alone. No emoji, no hard-coded hex.