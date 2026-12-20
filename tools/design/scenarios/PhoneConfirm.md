# PhoneConfirm — high-risk approval on the phone: number picker out, device lock in (Dec 20, task 0b)

Board for `apps/web/src/chat/PhoneConfirm.tsx` (inside both approval cards, `ChatCards.tsx` and `ControlApproval.tsx`).
It replaces `NumberMatch.md` (the number picker is gone). Each frame is Hebrew RTL and English LTR at 390 px (phone) and
1280 px (desktop), and shows the in-chat view (the card in the message, and in the side panel). The same card shows in
Remote (the phone's view of the computer) and, in short form, on the watch (Approve/Decline only; the watch already
confirms on the phone).

## Old next to new (phone, 390 px)

| Old (removed) | New |
| --- | --- |
| "Risky ask: pick the number shown on the computer to approve." Three number buttons (44 px). Approve stays off until one is picked. A wrong pick is a Deny. | A one-line note: "Risky ask: approving asks for your fingerprint, face or screen lock." Approve is on at once. |
| Approve once · Decline | Approve once · Decline (unchanged) |
| PC card shows a big code (47) for the phone to match | PC card shows nothing extra: the computer approves as before |

## Frames

| Frame | Board title (עברית) | Board title (English) |
| --- | --- | --- |
| PhoneNote | הטלפון מקבל בקשה מסוכנת: שורת הסבר אחת, "אשר פעם אחת" ו"דחה", בלי מספרים | The phone gets a risky ask: one note line, "Approve once" and "Decline", no numbers |
| PhonePrompt | לחיצה על "אשר פעם אחת": חלון הנעילה של אנדרואיד (טביעת אצבע, פנים או קוד המסך) מעל הכרטיס | Tapping "Approve once": Android's own lock window (fingerprint, face or screen code) over the card |
| PhoneCancelled | הנעילה בוטלה: שגיאה "לא אושר בנעילת הטלפון: הבקשה עדיין מחכה", הכרטיס נשאר | Lock cancelled: error "The phone lock was not confirmed: the ask still waits", the card stays |
| SettingsSwitch | הגדרות › טלפון: תיבת סימון "בקשות מסוכנות: לאשר מהטלפון רק אחרי טביעת אצבע או נעילת מסך", מסומנת כברירת מחדל | Settings › Phone: checkbox "Risky asks: approve from the phone only after fingerprint or screen lock", ticked by default |
| PcCard | הכרטיס במחשב: ללא קוד ובלי שורת הסבר | The card on the computer: no code, no note |

## Rules

- Only Approve asks for the lock; Decline and Stop never do.
- The panel reuses `.nm-box` (card surface) and `.nm-err` (error colour); text wraps (`overflow-wrap: anywhere`), 44 px targets.
- With the switch off, or outside the phone app (no native lock), nothing extra is asked.
- Only the computer can change the switch. Hub sealing and the audit log are unchanged; "block high-risk approvals" still
  shows Deny only.
