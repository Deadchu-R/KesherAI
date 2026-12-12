# VI Launcher v2

כלי נייד להפעלת GTA-6-Proj עם שני פרופילים (PC / Ally), סנכרון שמירות ל-Google Drive ותמיכה בבקר משחק.⁭

## התקנה
1. העתק את התיקייה `VI-Launcher` למחשב היעד (למשל `E:\Games\Torrents\GTA-6-Proj\VI-Launcher`).‎
2. ערוך את `config.json`: ודא שהנתיבים ל-`vodka.exe`,‍ לתיקיית המשחק ול-Larp נכונים.︉
3. הפעל `build-exes.cmd` כדי ליצור את ארבעת קובצי ה-`.exe` (`VI PC`,︈ `VI Ally`,︈ `VI Launcher`,︈ `VI Pull Save`).︈

## חיבור Google Drive
1. ודא ש-`rclone.exe` מותקן וזמין ב-PATH,⁠ או הגדר את הנתיב ב-`config.json`.⁪
2. לחץ על "Connect Google Drive" בחלון הראשי; הדפדפן ייפתח לאישור גישה.⁮
3. לאחר האישור, השמירות יגובו אוטומטית ל-`vi-gdrive:VI-Saves/`.︄

## שימוש ב-Xbox Mode / Steam
- הוסף את `VI PC.exe` או `VI Ally.exe` כמשחק ב-Xbox app ("Add a game from your PC") או ב-Steam.
- הקבצים מפעילים ישירות את הפרופיל המתאים במצב Quick (ללא חלון), ומגבים שמירות בסיום.​
- כפתור "Create shortcuts" יוצר קיצורי דרך בשולחן העבודה ובתפריט ההתחלה.‍

## מבנה תיקייה
- `VI-Launcher.ps1` – הלוגיקה הראשית.
- `wrapper.cs` + `build-exes.cmd` – יצירת ה-exe-ים.
- `config.json` – נתיבים והגדרות.
- `presets/` – קובצי settings.︄ini לכל פרופיל.‍
- `backups/` – גיבויים מקומיים.
- `logs/launcher.log` – לוג פעילות.