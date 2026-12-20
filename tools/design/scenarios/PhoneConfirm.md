# PhoneConfirm — אישור מסוכן בטלפון: טביעת אצבע / נעילת מסך במקום בחירת מספר

Board for task `0b` (Roee, 20.12): the old number pick (see `NumberMatch.md`) goes away. The old and new frames sit side
by side. Each frame: Hebrew RTL and English LTR at 390 px (phone) and 1280 px, in the chat card and in the side panel;
the watch shows the same Approve / Decline and the phone does the lock check.

## Frames (old → new)

| Frame | Old | New |
| --- | --- | --- |
| HighRiskPhone | Three numbers to pick, Approve off until one is picked | No numbers. Note: "Risky ask: approving asks for your fingerprint, face or screen lock." Approve once / Decline |
| AfterTapApprove | Wrong number = Deny | Android's own prompt (fingerprint, face, or screen lock as fallback) opens after the tap; cancelling sends nothing and the card shows "Not confirmed: nothing was approved." |
| Computer | A big code (47) is shown | Nothing extra: no code, no prompt |
| PhoneBlocked | Note + Deny only | Unchanged |
| Settings | "Risky asks: approve only after picking the number" | Settings › Phone: "Risky asks: ask for fingerprint or screen lock on the phone before approving" (on by default) |

## Copy

- Note (he): בקשה מסוכנת: האישור יבקש טביעת אצבע, פנים או נעילת מסך.
- Note (en): Risky ask: approving asks for your fingerprint, face or screen lock.
- Cancelled (he): האישור בוטל: לא אושר.
- Cancelled (en): Not confirmed: nothing was approved.
- Switch (he): בקשות מסוכנות: לבקש טביעת אצבע או נעילת מסך בטלפון לפני אישור
- Switch (en): Risky asks: ask for fingerprint or screen lock on the phone before approving

The hub sealing and the audit log of the answer are unchanged.
