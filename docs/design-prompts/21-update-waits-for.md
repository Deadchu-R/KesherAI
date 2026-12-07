# Board UpdateWaitsFor: what the update waits for, by name, on every Updates place (update of UpdateInParts and the Updates page; old boards stay beside it)

Screens: the Updates page (`apps/web/src/pages/UpdatesPage.tsx`), the "Update in parts" box (`PartsUpdateBox.tsx`), the chat's Updates card and side panel (`AppUpdatesSurface.tsx`), the phone (the same pages over remote), and the desktop tray's "Restart and update" message box (`apps/desktop/src/update-confirm.ts`). The list and its words: `UpdateWaitList.tsx` + `update-waits.css`, text in `packages/shared/src/update-waits.ts`, served by `GET /api/updates/waiting`. Old boards (UpdateInParts frame 5 with the bare confirm, the Updates page) stay beside the new one.

## What it does
Whenever an update is held back until the computer is free, every Updates place lists what is in progress and why it waits, live (read every 5 s): working chats by title, a chat waiting for the user, self-work with its goal, each download by name, the running agent task, study calls, a compiling engine editor, a running game (game mode), an install already running, and background builds (marked "does not hold it": they keep running through the update). It acts directly, no model turn.
- Each item: bold "what" line (e.g. "Chat working: Fix the hub" / "צ'אט עובד: Fix the hub"), and under it the "why" in muted text (e.g. "The update restarts KesherAI and stops it midway; afterwards "Continue what was running" brings it back." / "העדכון מפעיל מחדש את KesherAI ועוצר אותו באמצע; אחרי העדכון "המשך מה שרץ" מחזיר אותו."). A thin start-side bar: warning colour for items that hold, good colour for builds that go on; the words say it too (status never by colour alone).
- After "Update now" / "Update only the changed part" finds work running, the old confirm() is replaced by an in-page box: title "The update waits for 3 things running now" / "העדכון מחכה ל-3 דברים שרצים עכשיו", one sentence on what restarts (KesherAI, or only the server for parts), the list, and buttons "Wait (installs when the computer is free)" / "חכה (יותקן כשהמחשב יתפנה)" (primary), "Update now anyway" / "עדכן עכשיו בכל זאת" (red outline), "Close" / "סגור". When the work ends while it is open: "The work ended: the update can go ahead" / "העבודה הסתיימה: אפשר לעדכן" with "Update now".

## Content (each a separate visible frame)
1. Updates page, waiting for a free moment: the existing pills row, then the named list (2 chats, 1 download, 1 background build), then "Waiting for a free moment (since 21:40)".
2. The choice box after "Update now" on the Updates page: 3 items, Wait / Update now anyway / Close.
3. The same box when an install is already running: no "Update now anyway", with the note "An update is already installing, so there is no "Update anyway"." / "עדכון כבר מותקן עכשיו, לכן אין "עדכן בכל זאת".".
4. The box after the work ended: "Nothing holds the update now." / "שום דבר לא מעכב את העדכון עכשיו." with Update now.
5. "Update in parts" box with the choice box (restarts only the server).
6. In the chat: the Updates card at 390 px with the line "Waiting for: Chat working: Fix the hub · Download: qwen.gguf +1" / "מחכה ל: ...".
7. In the chat: the Updates side panel with the named list at 390 px and 1280 px, and full screen.
8. Desktop tray: the system message box "The update waits for 2 things running now", the list as "• what / why" lines, buttons Wait and Update now anyway.
9. Long names: a 80-character Hebrew chat title and a long download name wrapping inside the item at 390 px.

## Layout
- 390 px (phone and the phone in remote) and 1280 px; Hebrew RTL and English LTR at both.
- Items 6 px apart, 8 px padding, 8 px radius; buttons 44 px tall, 8 px apart, wrap to a second row at 390 px. Names in `<bdi>` so mixed Hebrew/English titles keep their order.

## Rules (short)
The app's own tokens, line icons, no emoji in titles, no orange glow, no marker on the design; the big "השינוי הכי חדש" note beside the board (never on it), earlier boards gray "עודכן". Every frame visible on the canvas. No text leaves its box at 390 px or 1280 px.
