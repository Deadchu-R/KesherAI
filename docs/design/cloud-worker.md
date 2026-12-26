# GhostCLI בלי שום מחשב דולק: עובד קטן בשרת Oracle Always Free (26.12.2026)

`tools/cloud-task/worker.mjs` רץ בשרת של בעל המאגר. כל 2 דקות (systemd timer) הוא בודק ב-GitHub אם יש משימה,
מריץ **אחת**, ודוחף רק ענף `gcli/cloud-*` חדש. שום פורט לא נפתח: כל התקשורת יוצאת מהשרת.
הלולאה, שומר הדליפות, הקבצים הסגורים והעצירה על 403 הם אלה של `ghostcli-task.mjs` (ראו `cloud-providers.md`).
זה לא self-hosted runner של Actions, ואסור להפוך אותו לכזה.

## לפני הכול
- **שאלו את התמיכה של GhostCLI** אם מותר: סקריפט אוטומטי בשרת שלכם, בזמן שהמחשב כבוי, בקשה אחת בכל רגע.
  הכללים שלהם לא מתירים זאת במפורש. בלי תשובה חיובית עונים `no` בהתקנה, ושום דבר לא רץ.
- **מגבלות Oracle לא אומתו ממקור רשמי** (docs.oracle.com היה חסום). לפי תקצירי חיפוש בלבד:
  שני שרתי `VM.Standard.E2.1.Micro` (כל אחד 1/8 OCPU ו-1GB); Arm A1 ירד ב-2026 ל-2 OCPU ו-12GB; אחסון 200GB בסך הכול.
  בדקו בדף [Always Free Resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm), ובקונסול
  בחרו רק מה שמסומן **Always Free-eligible**.

## התקנה (פעם אחת)
1. **חשבון:** נרשמים ב-oracle.com/cloud/free (דורש כרטיס אשראי לאימות). לא משדרגים ל-Pay As You Go.
2. **שרת:** Compute > Instances > Create. Image: ‏Ubuntu 24.04. Shape: ‏`VM.Standard.E2.1.Micro` (או A1 עם 1 OCPU ו-6GB).
   Boot volume: ברירת המחדל. מוסיפים מפתח SSH ציבורי ובוחרים כתובת ציבורית.
3. **טוקן GitHub:** ‏Settings > Developer settings > Fine-grained tokens. רק המאגר הזה, עם תאריך תפוגה:
   Contents (קריאה וכתיבה), Issues (קריאה וכתיבה), Variables (קריאה). **בלי** Workflows, Actions או Administration.
4. **במאגר:** מוודאים ש-Issues מופעל.
5. **בשרת** (SSH):
   ```
   sudo apt-get update && sudo apt-get install -y git
   sudo git clone --depth 1 --branch wip/cloud-worker https://github.com/<owner>/KesherAI.git /opt/gcli-worker
   sudo bash /opt/gcli-worker/tools/cloud-task/install.sh
   ```
   הסקריפט שואל: שם המאגר, הטוקן, מפתח GhostCLI, והאם GhostCLI אישרו. המפתחות נשמרים רק ב-`/etc/gcli-worker.env`
   בשרת (קריאה ל-root בלבד). לא מדביקים אותם בצ'אט, ב-issue או במאגר.
6. **כתובת:** בסוף ההתקנה מודפסת הכתובת הציבורית. מאשרים אותה בלוח של GhostCLI (קוד במייל).
7. **לסגור את הדלת:** אחרי שהכול עובד, אפשר למחוק את חוק ה-SSH (פורט 22) ב-Security List. אז אין לשרת שום כניסה.

## משימה מהטלפון
1. כשהמחשב לא משתמש ב-GhostCLI: בדפדפן, Settings > Secrets and variables > Actions > Variables:
   `GHOSTCLI_PC_OFF` = `true`. **מחזירים ל-`false` לפני שהמחשב משתמש שוב.** שום דבר לא בודק את המחשב לבד.
2. באפליקציית GitHub: המאגר > Issues > חדש. כותרת שמתחילה ב-`gcli:` , והמשימה עצמה בגוף ההודעה (רק הגוף נשלח למודל).
3. תוך כ-2 דקות ה-issue נסגר (נלקח), ובסוף נוספת תגובה עם קישור לענף. GitHub לא שולח התראה על תגובה שנכתבה
   עם הטוקן שלכם: נכנסים לבדוק. כדי להריץ שוב: Reopen.

רק issue שבעל המאגר כתב וערך לבדו נלקח. issue שאפליקציה כתבה בשמו נדחה. תגובות לא נקראות.

**מה גלוי לכולם (המאגר ציבורי):** כותרת וגוף ה-issue (מרגע פתיחתו, לפני כל בדיקה), תגובת העובד, שם הענף, ה-commit
והקוד. לא לכתוב שם שום דבר פרטי. יומן השרת נשאר בשרת. אנשים אחרים יכולים לפתוח issues, והם לא יורצו.

## תקלות
- יומן: `journalctl -u gcli-worker -n 30`.
- 401 או 403 מ-GhostCLI: העובד נעצר לגמרי. מתקנים (כתובת או מפתח), ואז `sudo rm /var/lib/gcli-worker/blocked`.
- עדכון העובד (לא קורה לבד, בכוונה): `sudo git -C /opt/gcli-worker pull && sudo bash /opt/gcli-worker/tools/cloud-task/install.sh`.
- שינוי מפתח: `sudo nano /etc/gcli-worker.env`.

## בנייה מחדש (Oracle מחזירה מכונות בטלות)
לפי תקצירים (לא אומת): מכונה Always Free שבטלה 7 ימים (מעבד ורשת מתחת ל-20%, ובזיכרון ב-A1) עלולה להיעצר.
העובד כמעט תמיד בטל, אז זה צפוי. **לא מייצרים עומס מזויף.** קודם מנסים Start בקונסול. אם השרת אבד:
שלבים 2, 5, 6 (כ-15 דקות, זו הערכה). אין בשרת שום דבר חשוב: המשימות והתוצאות ב-GitHub, וצריך ביד רק את הטוקן
והמפתח (טוקן חדש אם אבד). Reserved Public IP בקונסול (לבדוק שהוא ללא חיוב) שומר על אותה כתובת.

## סיכונים
- אישור הכתובת ב-GhostCLI חל על כל הרשת של הספק (ASN): מפתח שדלף יעבוד מכל שרת ב-Oracle Cloud.
- הטוקן יכול לכתוב לכל ענף, גם `main` ו-`release` (ש-push אליו בונה שחרור). רק הקוד של העובד מגביל ל-`gcli/cloud-*`.
  מי שפורץ לשרת מקבל את הטוקן ואת המפתח. הגבלה חזקה יותר (לא נבדקה): חשבון GitHub נפרד למכונה עם ruleset
  שמתיר לו רק `gcli/**`.
- קוד שהמודל כתב לא נבדק. לקרוא את הענף לפני PR: ב-PR ה-CI מריץ אותו. שינוי בתיקיות ש-GitHub מריץ בכל push
  (`disk-scan`, `remote-capture`) לא נדחף.
- לא להפעיל את העובד ואת ה-workflow ‏`ghostcli-task.yml` יחד: אין ביניהם תור משותף.

## מה נבדק
בדיקות עם ספק מזויף ומאגר git מקומי בלבד. **לא נבדקו** על שרת אמיתי: `install.sh`, היחידות של systemd,
קריאות GitHub האמיתיות (כולל שאפליקציית GitHub בטלפון לא מסומנת כ-"אפליקציה"), ו-GhostCLI.

**Language and weight:** Node without packages (the runtime the loop already uses), no daemon: a oneshot every two
minutes. Nothing new runs on the PC.
