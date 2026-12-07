# Board UpdateInParts: the "Update in parts" box on the Updates page and in the chat (new board, gets the newest marker)

Screen: Updates page, the box "Update in parts" / "עדכון בחלקים" (`apps/web/src/PartsUpdateBox.tsx`, text in `parts-update-view.ts`, styles `parts-update.css`) on the computer and on the phone (the same page over remote), plus the chat's Updates card status line and the compact box inside the Updates side panel (`AppUpdatesSurface.tsx`). Code: commit 646bc3a. New board, no old board to keep beside it.

## What it does
When only one part of KesherAI changed (the server and/or the interface), only that part is downloaded (a few MB instead of the full installer), its signature is checked, and only the server restarts; the window stays open. If it fails, the previous version stays and the full installer is used instead. It acts straight away (no model turn).
- Title: "Update in parts" / "עדכון בחלקים", with a line puzzle-piece icon (no emoji; the chat card's status line today shows an emoji, draw a line icon there instead).
- Explanation: "When only part of KesherAI changed, only that part is downloaded (a few MB instead of the full installer) and only the server restarts." / "כשרק חלק מ-KesherAI השתנה, מורידים רק אותו (כמה MB במקום ההתקנה המלאה) ומפעילים מחדש רק את השרת."
- Running version line: `0.6.580` (LTR, mono) plus " · from updated parts" / " · מחלקים מעודכנים" when it came from parts.
- Buttons: "Check" / "בדוק"; "Update only the changed part" / "עדכן רק את החלק שהשתנה" (primary, only when an update in parts is offered); "Reload the page" / "טען מחדש את הדף" (primary, after a new interface part). Disabled while working.

## Content (each a separate visible frame)
1. Idle, up to date: "No new part: up to date" / "אין חלק חדש: הגרסה עדכנית", Check button only.
2. Checking: "Looking for a new part…" / "בודק אם יש חלק חדש…", buttons disabled, a busy indicator.
3. Offer: "Version 0.6.581: only the server changed (4.2 MB)" / "גרסה 0.6.581: רק השרת השתנה (4.2 MB)", with "Update only the changed part"; also a version where "the server and the interface" / "השרת והממשק" changed.
4. Full installer needed: "Version 0.6.581: the full installer is needed (this version needs a newer app)" / "גרסה 0.6.581: נדרשת התקנה מלאה (גרסה זו צריכה אפליקציה חדשה יותר)"; also the reasons "the part did not start last time" / "בפעם הקודמת החלק לא עלה" and "parts cannot be swapped here" / "כאן אי אפשר להחליף חלק".
5. Asking first while work runs: the confirm "Work is running now. The update restarts the server and stops it (you can continue it after the update). Update anyway?" / "יש עבודה שרצה עכשיו. העדכון יפעיל מחדש את השרת ויעצור אותה (אפשר להמשיך אותה אחרי העדכון). לעדכן בכל זאת?" with Update anyway and Cancel (12 px apart), drawn as an in-app dialog.
6. Downloading with progress: "Downloading the server: 42%" / "מוריד את השרת: 42%", a progress bar with the percent also as text.
7. Unpacking: "Signature and file checked, unpacking…" / "החתימה והקובץ נבדקו, פורס…"; Switching: "Switching to the new version…" / "מחליף לגרסה החדשה…".
8. Server restarting: "Restarting only the server (the window stays)…" / "מפעיל מחדש רק את השרת (החלון נשאר)…".
9. Done: "Updated to 0.6.581: only the server (4.2 MB)" / "עודכן ל-0.6.581: רק השרת (4.2 MB)"; and the done-with-new-interface version with "Reload the page".
10. Failed, falls back: "The update in parts did not work; the previous version stays. Using the full installer. (signature mismatch)" / "העדכון בחלקים לא הצליח, הגרסה הקודמת נשארה. ממשיך עם ההתקנה המלאה. (signature mismatch)" as an error with an icon; and "Could not check for an update in parts (offline)" / "לא ניתן לבדוק עדכון בחלקים (offline)".
11. In the chat: the Updates card at 390 px with the parts status line (offer, downloading 42%, restarting, done, failed), plus loading and error (with Retry).
12. In the chat: the Updates side panel with the compact box (no title) at 390 px and 1280 px, and its full-screen view; downloading and Reload states.

## Layout
- 390 px (phone and the phone in remote) and 1280 px; Hebrew RTL and English LTR at both.
- Buttons 44 px tall, 8 px apart, wrap to a second row at 390 px instead of shrinking. The long Hebrew explanation, failure line and reasons wrap inside the card.
- Version numbers, sizes (MB), percents and error codes isolated LTR (`<bdi dir="ltr">`, versions mono).

## Rules (short)
The app's own tokens (`--panel`, `--panel-2`, `--raised`, accent ring), line icons, no emoji in titles, no orange glow, no marker on the design; the big "השינוי הכי חדש" note beside the board (never on it), earlier boards gray "עודכן". Status never by colour alone. Every frame visible on the canvas. No text leaves its box at 390 px or 1280 px.
