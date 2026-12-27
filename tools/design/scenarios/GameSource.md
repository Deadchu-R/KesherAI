# GameSource — קוד המשחק

Boards for `apps/web/src/engine/GameSource.tsx` (the game-source editor for Unity and Unreal projects), at the state of
main commit `624770e` (U6 G2: the file, discard, save, compile and symbol/error-jump buttons use the shared
`Button` from `apps/web/src/ui/Button.tsx`). Each frame has a Hebrew RTL and an English LTR version at 390 px (phone),
and every frame also shows the in-chat view (the editor opened from a chat card, inside the chat's side panel).

The screen is a toolbar (project select, file search, file select), a file list, the code editor, and a side column
with the outline and the compile errors. Only the buttons changed in this commit: the look moves from per-screen
button styles to the shared button. The layout and the words did not change.

## Frames

| Frame | Device | Board title (עברית) | Board title (English) |
| --- | --- | --- | --- |
| PhoneDefault | Phone | קוד המשחק: בחירת פרויקט וקובץ, עורך קוד ושלוש פעולות: בטל שינויים, שמור, קמפל | Game source: pick a project and file, a code editor and three actions: discard, save, compile |
| PhoneChanged | Phone | קובץ ששונה: בטל שינויים ושמור נעשים פעילים, קמפל נשאר ראשי | A changed file: Discard and Save become active, Compile stays primary |
| PhoneCompiling | Phone | קומפילציה רצה: כפתור הקמפול כבוי עד שהיא נגמרת | Compile running: the Compile button is off until it ends |
| PhoneErrors | Phone | שגיאות קומפילציה: כל מספר שורה הוא כפתור קישור שקופץ לקוד | Compile errors: every line number is a link button that jumps to the code |
| PhoneEmpty | Phone | אין פרויקט: הודעה רגועה ובחירת פרויקט | No project: a calm message and a project picker |
| InChatPanel | In-chat | עורך הקוד בתוך השיחה: אותן פעולות, בלוח הצד של הצ'אט | The code editor inside the chat: the same actions, in the chat's side panel |
| BeforeAfter | Phone | לפני ואחרי: הכפתורים עוברים לרכיב המשותף | Before and after: the buttons move to the shared component |

## Layout (tokens only)

- Page: `--bg`; panels `--panel`, 1 px `--border`, `--radius`. One column at 390 px; the file list goes into the
  file select, the side column goes under the editor.
- Actions row: "Discard changes" (default Button), "Save" (default Button), "Compile" (`variant="primary"`:
  `--accent` fill, `--accent-contrast` text). Each is at least 44 px high on a phone; the row wraps, never scrolls.
- File list items are default Buttons; the open file is marked `on` (`--accent-soft` fill and 2 px `--accent` ring).
  File paths are isolated LTR (`dir="ltr"`, mono).
- Outline symbols and error line numbers are `variant="link"` Buttons (`--accent` text, underline on focus/hover),
  with the line number in mono, `tabular-nums`.
- Disabled: 40% opacity, `not-allowed`; the reason is also in the title text (never colour alone).
- Focus: 2 px `--accent` ring on every button. Motion 120–200 ms ease-out; `prefers-reduced-motion` turns it off.

## Copy

| State | Hebrew | English |
| --- | --- | --- |
| Project | פרויקט | Project |
| Find a file | חיפוש קובץ… | Find a file… |
| File | קובץ | File |
| Discard | בטל שינויים | Discard changes |
| Save | 💾 שמור | 💾 Save |
| Saved | נשמר. | Saved. |
| Compile ok | ✅ מתקמפל בלי שגיאות. | ✅ Compiles with no errors. |
| Errors in file | N שגיאות בקובץ הזה. | N error(s) in this file. |
| Unity closed | Unity סגור, אז הקוד לא קומפל. | Unity is closed, so nothing was compiled. |
| Save first | שמרו קודם את הקובץ הזה. | Save this file first. |

Words are as in the code today; the board shows the placeholder `N` as written.

## Before and after

The two columns are meant to be read side by side. The look of the buttons changed; the layout and words did not.

| Element | Before (screen's own button styles) | After (`624770e`, shared Button) |
| --- | --- | --- |
| File list item | Plain `button` with the screen's `.on` style | Button, same `.on` marking, 44 px on a phone |
| Discard / Save | Plain buttons, own border and padding | Default Button: `--panel` fill, 1 px `--border`, shared radius and focus ring |
| Compile | Plain button with an accent class | `variant="primary"` Button |
| Outline symbol, error line | Plain buttons styled as links | `variant="link"` Button |
| Disabled | Screen-specific dimming | Shared disabled state (40%, `not-allowed`) |

## Notes

- Hebrew first, `dir="rtl"` at the root; English is the LTR twin. The code editor itself stays LTR in both.
- Paths, line numbers, symbols and error codes are isolated LTR.
- No new emoji: the two in the Save and compile-result strings are the code's existing words.
- Status is never colour alone: errors and warnings carry a word and an icon.
