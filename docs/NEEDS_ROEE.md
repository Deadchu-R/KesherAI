# מה מחכה לך (עודכן 23.12; לפי סדר הקטגוריות)

קודם לוודא שבמחשב ובטלפון מותקנת 0.6.680 לפחות. עוד הוראות: docs/DEVICE_CHECKS.md, docs/TEST_CHECKLIST_0A.md.

## Owner's answers (27.12, night)
Nothing here approves other libraries, large model downloads, installs on the owner's PC or putting the hub live.

1. Tonight's version: a remote or category 16 part stuck at 08:00 (Israel) is left out and goes in the next one; all
   tests still pass. (16)
2. MapLibre and the OurAirports subset, about 200 KB each: yes (7, TR-7 and TR-8).
3. SymPy as an optional download, only with the tool: yes (3, H1).
4. `mcpb validate` in the GitHub checks: yes (8, C2).
5. spessasynth: yes, after a licence and size check (13).
6. The phone keeps messages written while the PC is off and sends them later: yes (9).
7. More Rust libraries for zip and images: no; K51, K79 and K123 stay in TypeScript (16, decided).
8. A setting that lets models stay on during an update, and the same for providers, with a way to turn it off. The
   app's working-hours rule wins only over local models (they load the PC), and the setting's text says so; providers
   are not held by the local working hours (no separate provider hours for now). Suggested off by default; a model left on
   must be found again or closed after the update (row a-04). Not in tonight's version. (12)
9. Firefox add-on id: kesherai@deadchu-r.github.io (15).

## בדיקות במכשירים
- 0a התראות התקדמות: להריץ משימה של GhostCLI, ‏OpenCode, ‏Codex או Claude Code. בטלפון: התראה אחת לכל משימה, עם שם המבצע, זמן שנותר ושעת סיום, שמתעדכנת ונסגרת בסוף. כפתור "עצור" בהתראה באמת עוצר.
- 0a עדכון שנכשל: אם עדכון לא הותקן, בהפעלה הבאה מופיעה הודעה "העדכון לא הותקן" (בטלפון התראה). לבדוק כשזה קורה.
- 0a סריקות אחסון (Windows): בריאות המחשב > "סרוק" ו"מקום בכוננים". האפליקציה והטלפון ממשיכים להגיב; אישור Windows אחד לסריקה המהירה; אחר כך מופיע "גדל מאז".
- 0a משימה תקועה: הגדרות > תיבת משימות > שעות עבודה: "לעצור לבד משימה שנתקעה". ריצה בלי התקדמות נעצרת וחוזרת לתור.
- 0a עדכון עצמי אמיתי במחשב: ההורדה, ההחלפה והחזרה לגרסה קודמת עובדות.
- 0a Companion: אייקון ותפריט בעברית ליד השעון; נסגר בעדכון וחוזר; אחרי סגירת KesherAI לוחצים "הפעל" מהטלפון; Ctrl+Alt+K פותח צ'אט מהיר.
- 0a רשימות: בתחתית תיבת המשימות, "פריטים ברשימת העבודה בלי משימה"; ובלשונית המחקר מחקרי Gemini עם מספר ומצב.
- 0b כמה מסכים: מהטלפון, שליטה מרחוק, עם 2+ מסכים (אחד משמאל לראשי, קנה מידה שונה): בחירת מסך, "הכול", והקשה שנוחתת במקום הנכון.
- 0b לכידה מהירה: במחשב, הגדרות > המחשב > שליטה מרחוק > "Faster capture" > Measure, ואז מהטלפון לפי docs/REMOTE_CAPTURE.md. עוד לא רץ אף פעם.
- 0c שעון: הטלפון > הגדרות > שעון > התקנה על השעון. אחר כך: אישור/דחייה מהשעון (פעולה מסוכנת מאושרת רק בטלפון), רשימת צ'אטים ותשובה מהשעון.
- 6 ננו: בצ'אט בטלפון לכתוב "ננו תענה רק כשהמחשב כבוי" ולראות שההגדרה השתנתה. בלשונית הקול: איכות תרגום ותקציר בעברית.
- 9 טלפון (אם עוד לא): לצמד מחדש כל מחשב ולהתחבר שוב ל-Google; התחברות ברשת הביתית ודרך הענן.
- 12 Claude Code: משימה חדשה רצה כברירת מחדל על Sonnet בחשיבה בינונית; אפשר לשנות בהגדרות > תיבת משימות ובצ'אט.
- 13 עורך סאונד: זמזום לתווים בלי שהמסך נתקע; מחוון שחרור למגביל; מדי הערוצים זזים בניגון.
- 15 פתיחה: במחשב ובטלפון המסך הראשון עולה מהר יותר ולא קופץ.
- 15 עדכון בחלקים: אם עוד לא הגדרת ב-GitHub את PARTS_MIN_SHELL (Settings > Variables, גרסת המתקין המלא), להגדיר; בגרסה הבאה העדכון צריך להיכנס בלי מתקין מלא.

## לוחות עיצוב שאושרו (אישרת ב-24.12, כל שבעת הנושאים)
אין כאן מה לאשר. מצב הבנייה ב-docs/WORK_LIST.md ("Design boards approved 24.12").

## החלטות שלך
- Codex: לבטל את Plus לפני החידוש, אלא אם המספרים אומרים להשאיר.

## לידיעה (אין מה לעשות)
- אישרת ב-24.12 שלוש ספריות ל-kesherd בלבד: `rustls`, ‏`aws-lc-rs`, ‏`rustls-platform-verifier` (חיבורי HTTPS החוצה). נוספו; אף ספרייה ישירה אחרת. פירוט ורישיונות: docs/KESHERD.md, "Outbound HTTPS".
- D5 (24.12): אישרת את כל השלבים (א עד ה). התנאים, כולל אישורים בטלפון וב-hub, בראש docs/D5_DECISION.md. נבנה: תוכניות הקול. את התקנת מנוע הקול kesherd לא מריץ (הוא לא כותב לתיקיית המנועים), ולכן האפליקציה מתקינה בעצמה. kesherd עדיין כבוי כברירת מחדל.
- ההחלטות מ-24.12:
  - agent/c3 (בדיקת כרטיס המסך כל 30 שניות): אישרת למזג. לא מוזג, כי מאז 23.12 כבר בודקים פעם בדקה כשאין כלום על הכרטיס, ומיזוג היה מחזיר ל-30 שניות.
  - ניסיון Windows להתראה כשהתוכנה לא עולה ולנעילת סריקת הדיסק: מאושר, רק כשאתה ליד המחשב.
  - הפנייה הניטרלית בדף הלימוד: נשארת.
  - `.kesher/automerge.yml`, ‏R1–R11 וה-commit הישן עם ה-Gmail: אחרי Rust, ואז לשאול שוב.
  - `cargo test` ו-`cargo clippy` רצים במחשב בלי לשאול: מאושר, בלי התקנת ספריות.
- kesherd והגדרות (D3): אישרת ב-24.12 ש-kesherd יכול לענות על שינוי בהגדרות כתיקון שהאפליקציה מחילה ושומרת. רק האפליקציה כותבת את קובץ ההגדרות. נבנה; kesherd עדיין כבוי כברירת מחדל.
- r-20261202-22 (משימת עיצוב ב-Gemini code): הבדיקות של הענף claude/r-20261202-22-gemini-code-r2 רצו ב-23.12: 51/51 עברו, ו-typecheck עבר. עוד לא מוזג.

- **תוסף Firefox, לפני ההגשה הראשונה:** המזהה הארוז הוא `kesherai@deadchu-r.github.io` אבל ב־`manifest.json` כתוב `kesherai@kesherai.app` (אי אפשר לשנות אחרי הגשה). איזה? וגם לבדוק את הצהרת איסוף הנתונים (כתוב "none" אף שטקסט מהדף נשלח לאפליקציה המקומית).


## חבילות Rust לקישורי ה-hub ולספקי הענן (K22, 23.12)
ההמלצה: להשאיר ב-TypeScript עד ש-kesherd צריך לעבוד בלי Node. אין רווח מהירות שמצדיק את זה עכשיו. לאשר או לדחות:
- [ ] A. `rustls` + `aws-lc-rs` + `rustls-platform-verifier` (הצפנה ו-TLS; בערך ‎+3.4MB‎, מוסיף קוד C לבנייה). בלי זה K23 ו-K24 נשארים ב-TypeScript.
- [ ] B. `ureq` (לקוח HTTPS; ‎+0.3MB‎). ההמלצה: כן, אם A אושר.
- [ ] C. `flate2` (דחיסת gzip; ‎+0.07MB‎). ההמלצה: כן, אם עושים את K23.
- [ ] D. `tungstenite` (לקוח WebSocket). ההמלצה: לא, נרחיב את הקוד שלנו.
- [ ] E. `serde_json` (קריאת JSON). ההמלצה: לא, יש קורא משלנו.

הפרטים: RESEARCH_LOG, ‏"2026-12-23 — Crates for Rust hub links".
