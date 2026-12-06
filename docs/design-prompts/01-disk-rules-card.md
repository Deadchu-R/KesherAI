# Board PcHealthDiskImportRules: cleaner-rules import card (new)

Screen: PC Health > Disk manager (`#/health/disk`), a new card "Cleaner rules" / "חוקי ניקוי". Draw it as part of the disk manager page (context above and below, dimmed) and as a card inside the chat (surface `pc-health-disk`).

## What it does
The user imports a CCleaner winapp2.ini or BleachBit CleanerML file as TEXT only. The card lists the rules found, what is skipped, and which are allowed. Nothing runs by itself; every cleanup goes to the 7-day quarantine with undo.

## Content
- Title row: "Cleaner rules" / "חוקי ניקוי", a small count chip ("12 rules" / "12 חוקים"), button "Import file" / "ייבוא קובץ" and "Paste text" / "הדבק טקסט".
- Safety line, always visible: "Folders and file-name masks only. Never commands or registry. Everything goes to quarantine for 7 days." / "תיקיות ומסכות שמות קבצים בלבד. אף פעם לא פקודות או רישום. הכול עובר להסגר ל-7 ימים."
- Rule rows (6 examples): name, source chip (winapp2 / CleanerML), what it targets as an isolated LTR path or mask (`%LOCALAPPDATA%\Temp`, `*.log`, a RECURSE rule), size found (tabular numbers), a state chip with icon + word: Allowed / Needs a check / Skipped, and a switch per rule.
- Skipped section: rows with the reason in words ("runs a command", "touches the registry", "outside your folders", "a mask that is too wide"), no switch.
- Result strip after "Check": total reclaimable, "Clean to quarantine" primary button, secondary "Undo last".
- States: empty (what to do, 2 example chips: "winapp2.ini", "CleanerML"), loading (name what is being read), error (file not text / too big, with a Retry), done.

## Layout
- 1280: card in the page's grid beside the drive map; rule rows are a table with columns name / target / size / state / switch.
- 390: one column; each rule is a two-line row (name + state on top, target below, wrapping, never escaping the box); buttons stacked full width; the Clean button in the thumb zone (sticky bottom bar of the card).
- Draw: empty, loaded, skipped section open, error. Hebrew and English for each at both widths. Plus the in-chat card (compact: count, reclaimable, one button).
