# ModelTeamSection · צוות המודלים

> Settings › Chats › The model team: translator, tool cap, small-model routing, short answers, memory guard, distill (off by default), light jobs, stuck hint.
> הגדרות › צ'אטים › צוות המודלים: מתרגם, תקרת כלים, ניתוב למודל קטן, תשובות קצרות, שמירת זיכרון, קיצור פלט (כבוי כברירת מחדל), עבודות קלות, רמז לתקיעה.

## Boards / לוחות

### ModelTeamSectionFull
- **Title / כותרת:** הגדרות › צ'אטים › צוות המודלים: המתרגם, כלים מלאים בכל סבב, המודל הקטן, תשובות קצרות, זיכרון, עבודות קלות
- **Title EN:** Settings › Chats › The model team: the translator, tools per turn, the small model, short answers, memory, light jobs
- **Route:** `#/settings/chats`
- **Viewports:** desktop, phone (390 px)
- **Locale:** he
- **Height:** desktop 1000 · phone 1900
- **Steps:** wait `#settings-model-team`, then top `#settings-model-team`
- **Mocks:** `/api/model-team` (distill false), `/api/models`, `/api/models/local`, `/api/light-jobs`

### ModelTeamSectionFullEn
- **Title / כותרת:** הגדרות › צ'אטים › צוות המודלים באנגלית
- **Title EN:** Settings › Chats › The model team in English
- **Route:** `#/settings/chats`
- **Viewports:** desktop, phone (390 px)
- **Locale:** en
- **Height:** desktop 1000 · phone 1900
- **Steps:** wait `#settings-model-team`, then top `#settings-model-team`
- **Mocks:** same as Full

### ModelTeamSectionTranslator
- **Title / כותרת:** צוות המודלים: מודל תרגום קטן (TranslateGemma) נבחר כמתרגם, ותקרת כלים 16
- **Title EN:** The model team: a small translation model (TranslateGemma) picked as the translator, and a 16-tool cap
- **Route:** `#/settings/chats`
- **Viewports:** desktop, phone (390 px)
- **Locale:** he
- **Height:** desktop 1000 · phone 1900
- **Steps:** wait `#settings-model-team`, then top `#settings-model-team`
- **Mocks:** `/api/model-team` with translator set to TranslateGemma path and toolCap 16

### ModelTeamSectionDistill
- **Title / כותרת:** צוות המודלים: "לקצר פלט ארוך" פעיל עם בורר המודל המקצר, ועבודות קלות שנעצרו בגלל משחק
- **Title EN:** The model team: "Shorten long output" on with its model picker, and light jobs held back by a game
- **Route:** `#/settings/chats`
- **Viewports:** desktop, phone (390 px)
- **Locale:** he
- **Height:** desktop 1000 · phone 1900
- **Steps:** wait `#settings-model-team`, then scroll to `#settings-model-team h3`
- **Mocks:** `/api/model-team` with distill true and distillModel set; `/api/light-jobs` with lastSkip "game"
- **Note:** Distill is off by default in code (`useState(false)`); this board shows the ON state with the conditional model picker visible.

### ModelTeamSectionOff
- **Title / כותרת:** צוות המודלים כשהכול כבוי: המתרגם כבוי וכל המתגים כבויים
- **Title EN:** The model team with everything off: the translator off and every switch off
- **Route:** `#/settings/chats`
- **Viewports:** desktop, phone (390 px)
- **Locale:** he
- **Height:** desktop 1000 · phone 1900
- **Steps:** wait `#settings-model-team`, then top `#settings-model-team`
- **Mocks:** `/api/model-team` with translator "off", all booleans false, distill false

### ModelTeamSectionLoading
- **Title / כותרת:** צוות המודלים בטעינה: החלק לא מוצג עד שהתשובה מגיעה (אין שלד), רק סרגל הצ'אט שמתחתיו
- **Title EN:** The model team loading: the part is not drawn until the answer comes (no skeleton), only the chat bar under it
- **Route:** `#/settings/chats`
- **Viewports:** desktop, phone (390 px)
- **Locale:** he
- **Height:** desktop 1000 · phone 1900
- **Steps:** waitMs 2500
- **Mocks:** `/api/model-team` delayed 30 s (component returns null while loading)

### ModelTeamSectionError
- **Title / כותרת:** צוות המודלים כשהשרת נכשל: החלק נעלם בלי הודעה (אין מצב שגיאה)
- **Title EN:** The model team when the server fails: the part is missing with no message (there is no error state)
- **Route:** `#/settings/chats`
- **Viewports:** desktop, phone (390 px)
- **Locale:** he
- **Height:** desktop 1000 · phone 1900
- **Steps:** waitMs 2500
- **Mocks:** `/api/model-team` returns status 500

## Component notes / הערות קוד

- **File:** `apps/web/src/settings/ModelTeamSection.tsx`
- **Commit:** 2dab81a — added query-aware compression of long command output (distill), off by default.
- **Distill behaviour:** checkbox toggles `distill`; when true, a second `<select>` appears for `distillModel` (lists local GGUF files). Output over 3000 chars is sent with the user's goal to a small model; agent receives only errors, files, numbers and the last line. Security errors, keys and explicitly requested full output are never shortened. Measure shown on Usage page.
- **Default state:** `distill = false`, `distillModel = ""`. When false, no model picker is rendered.
- **Light jobs:** rendered via `<LightJobsRow>` when `/api/light-jobs` resolves; hidden while null.
- **Loading / error:** component returns `null` until `/api/model-team` resolves; no skeleton, no error banner.
- **All titles ≤ 160 characters.** Both Hebrew and English provided. Phone viewport is 390 px; desktop uses the in-chat view.