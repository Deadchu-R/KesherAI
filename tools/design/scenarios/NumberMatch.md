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
## Next (0b): no number picker, phone confirms with fingerprint or device lock

Roee, 20.12: remove the number-match step from high-risk approval cards on the phone. Approve once and Decline stay.
The phone asks for its own confirmation instead (Android BiometricPrompt, device credential as fallback), for
high-risk approvals only, so a stray tap cannot approve. Hub sealing and the audit log do not change.
Old and new frames are read side by side, Hebrew RTL and English LTR, at 390 px (phone, remote) and on the watch.

| Frame | Old (now) | New (0b) |
| --- | --- | --- |
| Phone, high-risk card | "בקשה מסוכנת: בחרו את המספר שמוצג במחשב כדי לאשר." + 3 numbers (47 · 12 · 83) + "לזכור את המכשיר הזה 30 יום". Approve off until a number is picked. | No numbers and no remember checkbox. Card shows the action, then "אשר פעם אחת" / "דחה". |
| Tap Approve (switch on) | Needs the pick first, else 428 "בחרו קודם את המספר…". | System sheet opens: title "אישור פעולה מסוכנת" / "Approve a high-risk step", subtitle "אמתו עם טביעת אצבע או נעילת המכשיר" / "Confirm with your fingerprint or device lock", Cancel "ביטול" / "Cancel". |
| Confirm OK | Approve sent with the picked number. | Approve sent; card shows the usual "אושר" state. |
| Cancel or failed | Wrong number: ask denied (403). | Sheet closes, card stays open and Approve is still available; note "האישור בוטל, לא אושר דבר" / "Confirmation cancelled, nothing was approved". No denial. |
| No lock set on the phone | Not there. | Approve works with one tap, and a note "אין נעילת מכשיר: אישור בלחיצה אחת" / "No device lock: one-tap approval". |
| Computer card | Big code 47 and note "מוצג רק כאן…". | Code panel removed; the card is the plain approval card. |
| Watch | Approve hidden or phone-only for high risk. | Watch shows the ask with Decline and "אשר בטלפון" / "Approve on phone"; the biometric sheet opens on the phone. |
| Settings › Phone | Toggle "number match" and "מכשירים מקושרים לאישורים". | Number-match toggle and paired-devices list removed. New switch (on by default): "לאשר פעולות מסוכנות בטביעת אצבע או נעילת מכשיר" / "Confirm high-risk steps with fingerprint or device lock". Off: one-tap approve. |

Rules for the new frames:
- Low and medium risk cards never show the sheet; only high risk does.
- The switch is per phone, on by default, and sits in Settings › Phone with the same row style as other switches.
- The sheet is the system's own, so no custom colours; the card only shows the cancel note (`role="alert"`, text, not colour alone).
- At 390 px the two buttons stack full width at 44 px height; the cancel note wraps under them.
- Copy is Hebrew-first with `he$`, English as written, no emoji.
