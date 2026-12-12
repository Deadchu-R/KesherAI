# מסך ההובלה: מה מחכה, אישורים מיידיים וכרטיסי בוקר · Lead surface live panel

- **קבוצה / Group:** סוכנים · Agents
- **קובץ קוד / Source:** `apps/web/src/pages/LeadSurface.tsx`, `apps/web/src/pages/LeadLive.tsx`

## תיאור לטלפון 390 פיקסל · 390 px phone view

- **עברית:** המסך בנוי כטור אחד ב-390 פיקסל: למעלה כרטיס "מה מחכה" כפריט נפתח (`details`) עם סכום חי של "X מחכות · Y רצות · Z צריכות אותך", ותחתיו שורות משימה שנשברות לשורה שנייה בלי לגלול לצד — כל שורה פותחת את המשימה בלוח המשימות. מתחת: כרטיסי החלטות שמחכות (משימה תקועה עם כפתור "עצור", גרסה חדשה עם "התקן עכשיו", מכסה של קלוד עם "הרץ"), כרטיסי הצעות הבוקר ("החל" / "שלח לקלוד לפיצול" / "סגור" / "אחר כך"), כרטיס היום, ואז אישורים עם כפתורי "אשר" / "דחה" בשורה אחת שנשארים בהישג יד. סרגל הכותרת של הפאנל מכיל כפתור פתיחה למסך מלא (⛶) וסגירה (✕) בצד הנכון ברוחב מלא בלבד. בעברית כל ההודעות מימין לשמאל עם `<bdi>` סביב טקסט עברי ומספרי שלבים.
- **English:** One column at 390 px: a "What is waiting" `details` card on top with the live sum "X waiting · Y running · Z need you", then task rows that wrap to a second line instead of scrolling sideways — each row opens the task on the board. Below: decision cards (a stuck task with Stop, a waiting release with Install now, Claude's weekly quota with Run), morning proposal cards (Apply / Send to Claude to split / Close / Later), the daily card, then approvals whose Approve / Deny buttons stay within reach in one row. The panel header has a full-screen toggle (⛶) shown only at full width and a close (✕) on the right. Hebrew is right-to-left with `<bdi>` around Hebrew text and step counters.

## תיאור בצ'אט · In-chat view

- **עברית:** כרטיס ה-`lead_status` בתוך הודעת צ'אט מציג את ספירות "מה מחכה" מהמחשב החי ואת האישורים המחכים — "אשר" / "דחה" פועלים מיד דרכו (POST `/api/inbox/answer`) בלי לשלוח הודעת צ'אט ובלי סבב מודל. כפתור "פתח" מרחיב את הפאנל הצדדי עם אותו `LeadLive`: פאנל מה מחכה, כרטיסי פרואקטיבי, הצעות בוקר, כרטיס היום, אישורים, ערוץ קלוד последние 6 ההודעות וזרם אירועי המשימות (עד 12 כרטיסים, `aria-live="polite"`). שורה נפתחת לכל משימה עם שם המבצע ושלב n/m.
- **English:** The `lead_status` card inside a chat message shows the live "what is waiting" counts from the PC and the approvals waiting — Approve / Deny act at once through it (POST `/api/inbox/answer`) with no chat message and no model turn. Its Open button expands the side panel with the same `LeadLive`: the what-is-waiting panel, proactive cards, morning proposals, the daily card, approvals, the Claude channel (last 6 messages) and the task-event stream (up to 12 cards, `aria-live="polite"`). One tappable row per task with the executor name and step n/m.
