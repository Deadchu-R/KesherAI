# Board GamePausesLocal: Settings › Computer "Automatic light profile" (full game mode) and the chat line while a game runs (update, gets the newest marker)

Screen: the "Automatic light profile" / "פרופיל קל אוטומטי" card in Settings › Computer (`apps/web/src/LightProfileSection.tsx`), the same card on the phone over remote (switches read-only there), and the chat's status line (`apps/web/src/chat/ModelsBackLine.tsx`). Update of the existing light profile board: keep the old board next to the new one, unchanged. Scenario only, not rendered here.

## What changed
A game (any store, or a program started from a game library folder, a full-screen app, or a process working the graphics card hard) now stops everything local at once: the running local task is paused and put back (it goes on after the game, not failed), every model on the graphics card and the run watchdog's model are unloaded, a new local model start gets a short message, cloud models go on. Everything comes back once the game has been closed for the chosen minutes.
- New row: "Come back once the game is closed for" / "לחזור אחרי שהמשחק סגור" with a select 1 / 3 (default) / 5 / 10 / 15 min ("3 min" / "3 דק'").
- New switch: "Stop a local run already going at once and put it back (it goes on after the game, not failed)" / "לעצור מיד ריצה מקומית שכבר רצה ולהחזיר אותה לתור (ממשיכה אחרי המשחק, לא נכשלת)" (on by default).
- Changed switch text: "Stop new local work: a local model start (chat on the big model, tools, tasks, pictures and video) gets a short message; cloud tasks go on" / "לעצור עבודה מקומית חדשה: הפעלת מודל מקומי (צ'אט במודל הגדול, כלים, משימות, תמונות ווידאו) מקבלת הודעה קצרה; משימות בענן ממשיכות".
- Changed explanation: "Full game mode: a game, a full-screen program or a program working the graphics card turns it on at once; it ends once the game has been closed for the minutes you chose, and a minute later the chat model comes back." (and the Hebrew in the code).

## Content (each a separate visible frame)
1. Idle: "Light profile: idle, the computer is free", all switches, the minutes select at 3.
2. A game runs (GTA5): the status line on, "freed: chat model, run watchdog", "waits: local tasks and media jobs", a line "Paused: self-work: <goal>".
3. In the chat at 390 px and 1280 px: the status line "A game is running (GTA5): local models are paused until a few minutes after it closes. Cloud models still work." / "משחק פועל (GTA5): המודלים המקומיים מושהים עד כמה דקות אחרי שהוא נסגר. מודלים בענן ממשיכים לעבוד." with its × close (44 px target).
4. A refused start in the chat: the error bubble with the same message.
5. After: the existing "✓ The game closed: the models are back" line.
6. The phone (remote): the card read-only, same frames 1-2.

## Rules (short)
The app's own tokens, line icons, no emoji in titles, no orange glow, no marker on the design; the big "השינוי הכי חדש" note beside the board; Hebrew RTL and English LTR at 390 px and 1280 px; numbers and game names isolated LTR (`<bdi>`); status never by colour alone; no text leaves its box; every frame visible on the canvas.
