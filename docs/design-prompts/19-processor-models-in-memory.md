# Board ProcessorModelsInMemory: the Processor card's "Models in memory" section and its chat surface (update, gets the newest marker)

Screen: the Processor card in Settings and in PC Health, the new section "Models in memory" / "מודלים בזיכרון" (`apps/web/src/ModelLifecycle.tsx`, mounted from `ProcessorCard.tsx`), on the computer and on the phone (the same card over remote), plus the chat surface `processor` (tool `processor_status`: a card and a side panel). Code: commit ba81da8. Update of the board ProcessorCardHealth (`tools/design/scenarios/pc-health-cpu.json`): keep the old board next to the new one, unchanged.

## What it does
Models on the processor are off by default: a model loads only when a task or chat needs it and unloads after its idle minutes; every use restarts the count. The section lists every llama-server process with its real memory, who started it, why and since when. One left from an earlier run is stopped by itself; one that is not KesherAI's gets a warning and a Stop button. Everything acts directly, without the model.
- Section title: "Models in memory" / "מודלים בזיכרון", line chip/memory icon (no emoji).
- Switch: "Keep models loaded" / "להשאיר מודלים טעונים", state "off (default)" / "כבוי (ברירת מחדל)" or "on" / "פועל". Draw it with its text state, never colour alone.
- Explanation under it (off): "A model loads only when a task or chat needs it, and unloads after its minutes without use. Every use starts the count again." / "מודל נטען רק כשמשימה או צ'אט צריכים אותו, ונפרק אחרי הדקות שלו בלי שימוש. כל שימוש מתחיל את הספירה מחדש." (on): "The gate's model loads at start and stays loaded while the gate is on." / "מודל השער נטען בהפעלה ונשאר טעון כל עוד השער פועל."
- "Minutes until unload" / "דקות עד פריקה", drawn open (no collapsed frame): a number field per role: Task chat (processor) / צ'אט משימות (מעבד) 5, Gate (processor) / השער (מעבד) 5, Run watchdog (processor) / שומר הריצה (מעבד) 10, Translator / מתרגם, Search by meaning / חיפוש לפי משמעות; a read-only line "Main model (graphics card): 5 min (Settings › load on demand)" / "המודל הראשי (כרטיס המסך): 5 דק' (הגדרות › טעינה לפי צורך)"; hint "0 = keep loaded (processor models only)." / "0 = להשאיר טעון (רק למודלים על המעבד)." Minimum 1.
- Process list, one row each: name/role, real memory (`1.8 GB`, `640 MB`, LTR), owner ("CPU pool" / "מאגר המעבד", "KesherAI", a named role), why, "since 14:05" / "מאז 14:05", PID (LTR, mono).

## Content (each a separate visible frame)
1. Empty (the default now): switch off, minutes, and "No llama-server is running." / "אין llama-server פועל." drawn as a calm empty state: "No model is loaded" / "אין מודל טעון".
2. Two loaded: task chat 1.8 GB (CPU pool, since 14:05) and the gate 640 MB, both owned by KesherAI.
3. Left over: a row "Left from an earlier run (stopped by itself)" / "נשאר מהפעלה קודמת (נעצר לבד)" with a muted stopping state.
4. Not owned: a warning box with an icon "1 llama-server process(es) are not KesherAI's and hold 7.3 GB." / "1 תהליכי llama-server לא שייכים ל-KesherAI ותופסים 7.3 GB." and the row marked "Not KesherAI's" / "לא של KesherAI" with a danger "Stop" / "עצור" button (aria "Stop process 12345"); plus Stopping… and Stopped / failed states.
5. Switch on: the "on" text and its explanation.
6. Loading and error (could not read the processes, with Retry).
7. In the chat: the `processor` card at 390 px (title, switch state, count and total memory, the not-owned warning with Stop) and the side panel at 390 px and 1280 px with the full section.

## Layout
- Settings and PC Health at 1280 px; the phone (and the phone in remote) at 390 px; Hebrew RTL and English LTR at both.
- At 390 px a process row stacks: name and memory on top, owner/why/since below, Stop on its own 44 px row; nothing leaves its box. Long role names wrap.
- Sizes, PIDs, times and minutes isolated LTR (`<bdi dir="ltr">`).

## Rules (short)
The app's own tokens (`--panel`, `--panel-2`, `--raised`, accent ring), line icons, no emoji in titles, no orange glow, no marker on the design; the big "השינוי הכי חדש" note beside the board (never on it), earlier boards gray "עודכן"; the old ProcessorCardHealth board stays next to the new one. 44 x 44 px targets, 8 px apart. Status never by colour alone. Every frame visible on the canvas. No text leaves its box at 390 px or 1280 px.
