# KesherAI Mobile (React Native, minimal)

ארבע יכולות, כל אחת פועלת בעצמה דרך ה-API הקיים של `packages/core` (בלי נקודות קצה חדשות):

- **אישורי Push** — `/api/approvals` ולאישור/דחייה `/api/inbox/answer` (אותו מסלול של עמוד ההתראות).
- **Streaming diffs** — `/api/conversations/:id?since=N` כל 3 שניות; ה-diffs של כתיבות הקבצים מוצגים חיים.
- **העלאת קבצים** — קטעים ל-`/api/conversations/:id/editor-upload` (אותו מסלול של העורכים; בשם מנוקה והרחבות מותרות בלבד).
- **הכתבה מקומית** — WAV 16 kHz נשלח ל-`/api/speech`; whisper.cpp במחשב מתמלל (המודל נשאר במחשב, לא בטלפון).

ההגדרה: כתובת השרת (`http://<ip>:3717`) ומזהה צ'אט — בשני שדות בראש המסך.

הקוד כאן הוא מקור TypeScript בלבד (`src/`): `App.tsx` (מסך וטאבים), `api.ts` (הלקוח), `dictate.ts` (המרת דגימות ל-WAV ו-recorder). מודולים נטיביים (בוחר קבצים, מיקרופון) מתחברים נקודתית ב-`Upload` ו-`Dictate`. בדיקה מקומית: `pnpm -s typecheck` בתיקייה זו.
