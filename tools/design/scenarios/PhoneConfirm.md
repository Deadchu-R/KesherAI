# PhoneConfirm — אישור מסוכן בטלפון: טביעת אצבע במקום בחירת מספר

Replaces the number-match gate (`NumberMatch.md`, kept next to this file as the "before" board) for the approval cards
(`ChatCards.tsx`, `ControlApproval.tsx`) via `apps/web/src/chat/PhoneConfirm.tsx`. Roee, 20.12: no number to pick; Approve
once / Deny stay. Each frame has a Hebrew RTL and an English LTR version at 390 px (phone) and 1280 px, in the chat card,
opened into the side panel, in remote, and where the watch shows approvals.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneRisky | Phone | בקשה מסוכנת: שורה אחת "האישור יבקש טביעת אצבע או נעילת מכשיר", אשר פעם אחת ודחה, בלי מספרים | Risky ask: one line "Approve will ask for your fingerprint or device lock", Allow once and Deny, no numbers |
| PhonePrompt | Phone | חלון המערכת של טביעת האצבע (או קוד הנעילה) מעל הכרטיס | The system fingerprint prompt (or device lock) over the card |
| PhoneCancelled | Phone | האימות בוטל: "האישור בוטל. לא אושר." והכרטיס ממשיך לחכות | Confirmation cancelled: "Confirmation cancelled. Not approved." and the card keeps waiting |
| PhoneNoLock | Phone | אין אימות במכשיר או בדף: "לחצו שוב על האישור כדי לאשר" | No lock or insecure page: "Tap Approve again to confirm" |
| PhoneBlocked | Phone | חסימת אישורים מסוכנים מהטלפון פעילה: רק דחייה | Block high-risk approvals on: Deny only |
| PcCard | Computer | בלי שורת אימות ובלי קוד: אשר פעם אחת ודחה | No confirm line and no code: Allow once and Deny |
| Settings | Settings › Phone | מתג "בקשות מסוכנות: לאשר מהטלפון רק אחרי טביעת אצבע או נעילת מכשיר", פעיל כברירת מחדל | Switch "Risky asks: approve from the phone only after fingerprint or device lock", on by default |

## Before and after

| Frame | Before (NumberMatch) | After |
| --- | --- | --- |
| PC card | Big 2-digit code + note | Nothing extra |
| Phone card | Three numbers, Approve off until one is picked | One note line, Approve on; the prompt appears on tap |
| Wrong pick | Server denies the ask | Not there |
| Settings | "pick the number shown on the computer" | "fingerprint or device lock" (same place, same default) |

## Copy (as in `PhoneConfirm.tsx` and `BiometricToggle.tsx`)

- בקשה מסוכנת: האישור יבקש טביעת אצבע או נעילת מכשיר. / Risky ask: Approve will ask for your fingerprint or device lock.
- האישור בוטל. לא אושר. / Confirmation cancelled. Not approved.
- אין כאן טביעת אצבע או נעילת מכשיר. לחצו שוב על האישור כדי לאשר. / No fingerprint or device lock here. Tap Approve again to confirm.
- אישור פעולה מסוכנת רק מהמחשב / High-risk steps are approved on the computer only

## Style rules

- Reuses `.nm-box` (flat card surface) and `.nm-err` (error colour, `role="alert"`); no new tokens, no hex, no emoji.
- The note wraps (`overflow-wrap: anywhere`) at 390 px; buttons keep their 44 px targets.
- The hub sealing and the audit log are unchanged: the card still sends the same answer to the same route.
