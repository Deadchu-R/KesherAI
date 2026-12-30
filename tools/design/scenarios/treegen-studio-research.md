# 11 · מנועי משחק: TreeGen Studio (ProcThreeTree) — עצים וצמחייה פרוצדורליים

> **מצב המסירה:** הריצה הזו מוגבלת לקבצים תחת `tools/design/scenarios/**` בלבד, בלי רשת ובלי התקנות.
> לכן המחקר והלוח נכתבים כאן; העתקה ל־`docs/RESEARCH_LOG.md` ול־`docs/WORK_LIST.md` היא צעד של KesherAI/רועי.
> כל המספרים שמסומנים **הערכה** הם תכנוניים, לא מדידות — המדידות על ה־3090 ממתינות להרשאת רשת/התקנה.

## 1 · מה זה TreeGen Studio

- **מקור:** `github.com/SamG-Coder/ProcThreeTree` (TreeGen Studio), רישיון **MIT**.
- **ערימה:** Three.js **r187** + WebGL2, Vite. כלי דפדפן עצמאי — אין תלות ב־Unity/Unreal.
- **ספרייה:** **156 מינים** — עצים, שיחים, עשבים ופרחים פראיים.
- **יצירה:** מבוסס **seed** (זרע) — אותו זרע + אותם פרמטרים נותנים את אותו עץ; מתאים ל־JSON recipe.
- **חומרים:** עריכת PBR (albedo/normal/roughness) ישירות בממשק.
- **יער:** עד **100k עצים** עם impostors (תמונות שטוחות מרוחקות) כדי לשמור על ביצועים.
- **LOD:** פאנל LOD — עד **6 משבצות** (meshes) לעץ, עם ספי מרחק.
- **תצוגה:** תצוגה path-traced (קווי־אור) לתצוגה מקדימה איכותית.
- **ייצוא:** JSON recipe, GLB/glTF/OBJ+MTL, חבילת LOD עם ספים + אטלס impostor, 7 טקסטורות PBR, PNG של ה־viewport.

## 2 · המתחרים (מחקר ראשון)

| מתחרה | מה הוא עושה | חולשה מול TreeGen |
|---|---|---|
| **SpeedTree** (SpeedTree LLC) | סטנדרט התעשייה; עץ אחד, עריכה ידנית מלאה, ייצוא לכל המנועים | יקר (רישיון), עץ אחד בכל פעם, אין seed/פרוצדורלי אמיתי |
| **Unreal PCG / Procedural Foliage** | פיזור פרוצדורלי על Landscape; LODs ידניים | דורש עץ קיים; אין יצירת מינים |
| **Unity Terrain Trees** | עצים מובנים ב־Terrain + LOD Group | מוגבל ל־LOD Group פשוט; אין impostor אטלס |
| **Godot plugins** (למשל ProceduralTree) | תוספים קהילתיים, GDScript | פחות מינים, אין ייצוא LOD מלא |

**המסקנה:** TreeGen Studio הוא היחיד שמשלב יצירת מינים פרוצדורלית + seed + LOD עד 6 + impostor אטלס + ייצוא GLB אחד. הוא משלים את SpeedTree ולא מחליף אותו.

## 3 · הצעה: אפליקציה צדדית אופציונלית (קטגוריה 16)

- **התקנה רק כשמשתמשים:** מופיעה בעמוד האפליקציות (`#/apps`) ככרטיס "TreeGen Studio" עם כפתור התקנה; בלי התקנה אין עלות דיסק/זיכרון.
- **הפעלה:** דרך KesherAI בלבד (כמו שאר האפליקציות הצדדיות, r-20261215-102) — דרך IPC/MCP, בלי דפדפן נפרד.
- **שימוש מסוכני משחק:** הסוכן שולח prompt → KesherAI מחשב seed + פרמטרים → JSON recipe → TreeGen מייצר → GLB/LOD חוזר לפרויקט.
- **חיבור ל־terrain:** משימות r-20261215-222 (Unreal Landscape / Unity Terrain, מחקר #99 Terrabanana) — terrain + צמחייה ביחד: ה־terrain נוצר, ואז TreeGen מפזר עצים עליו לפי גובה/שיפוע.

## 4 · צינור ייצוא למנועים

| מנוע | יעד | מה נכנס |
|---|---|---|
| **Unreal** | Foliage / PCG | GLB עם LODs + impostor atlas; ספי מרחק מה־LOD panel |
| **Unity** | Terrain Trees / LOD Group | GLB → LOD Group עם 6 רמות; impostor כ־billboard |
| **Godot** | MultiMeshInstance3D | GLB + LODs; impostor כ־billboard |

**מדידות (ממתינות להרשאה):** זמן ייבוא של עץ אחד ויער של 100 עצים, FPS ב־3090, VRAM. להערכה: ייבוא GLB אחד ~1–3 שניות; יער 100 עצים ~10–30 שניות.

## 5 · תצוגה חיה (live view)

- לפי כלל התצוגה החיה (r-20261218-12): TreeGen מוצג כמשטח חי בתוך KesherAI, לא כחלון נפרד.
- הסוכן רואה את התצוגה, המשתמש רואה אותה, וה־seed/פרמטרים נשמרים ב־JSON recipe.

## 6 · משימות המשך (ל־WORK_LIST)

1. **11a** — התקנת TreeGen Studio כ־side app (קטגוריה 16) + כרטיס ב־`#/apps`.
2. **11b** — צינור ייצוא Unreal: GLB + LODs + impostor atlas → Foliage/PCG.
3. **11c** — צינור ייצוא Unity: GLB → LOD Group + Terrain Trees.
4. **11d** — צינור ייצוא Godot: GLB → MultiMeshInstance3D.
5. **11e** — חיבור ל־terrain (r-20261215-222): פיזור לפי גובה/שיפוע.
6. **11f** — מדידות על ה־3090: זמן ייבוא + FPS + VRAM.
7. **11g** — תצוגה חיה (r-20261218-12) + seed/פרמטרים ב־JSON recipe.

## 7 · לוח עיצוב

הלוח `TreeGenStudio` נמצא בקובץ `treegen-studio.json` בתיקייה זו: עמוד האפליקציות עם כרטיס TreeGen Studio (לא מותקן → כפתור התקנה), ומסך ה־studio עם בחירת מין, seed, פרמטרים וייצוא.
