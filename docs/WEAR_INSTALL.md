# KesherAI on a watch (Wear OS) - install and test / התקנה ובדיקה בשעון

Status: test build, not released. Wear OS 3 or newer (API 30+), paired with an Android phone that has the KesherAI app.
סטטוס: גרסת בדיקה. צריך Wear OS 3 ומעלה, מצומד לטלפון אנדרואיד שיש בו את KesherAI.

If the watch is not Wear OS (Apple Watch, Garmin, Samsung Tizen, Fitbit, Xiaomi band): the app cannot be installed.
Use the light path that needs no watch app: the phone's ask notifications show Approve / Deny buttons on the watch.
אם השעון אינו Wear OS (אפל, גרמין, טיזן ישן, פיטביט, צמיד שיאומי) אי אפשר להתקין. עובדים עם התראות הטלפון: כפתורי אישור / דחייה על השעון, בלי אפליקציה.

## Easiest: from the phone, no computer / הדרך הקלה: מהטלפון, בלי מחשב
The KesherAI phone app carries the watch app inside it and installs it on the watch by itself over the home Wi-Fi.
אפליקציית KesherAI בטלפון מכילה את אפליקציית השעון ומתקינה אותה בשעון לבד, דרך ה-Wi-Fi של הבית.

Phone app > Settings > Watch > "Install on watch" / בטלפון: הגדרות > שעון > "התקנה בשעון". One step per screen:
1. Your watch: the phone finds the paired Wear OS watch. Battery above 30% or on the charger.
2. Developer options on the watch: Settings > System > About > Versions, tap "Build number" 7 times.
3. Same Wi-Fi: the watch joins the phone's network (not a guest network); keep the watch's Wi-Fi on.
4. Wireless debugging: Developer options > "ADB debugging" and "Wireless debugging" on, tap "Allow".
5. Pair: on the watch "Pair new device"; type the 6-digit code into the phone (the address fills in by itself).
   Older watches with only "Debug over Wi-Fi": "Already paired / only Debug over Wi-Fi", then tap "Allow" on the watch.
6. Install: about a minute; stay on the screen and keep the watch awake. It opens on the watch when done.
   After sending, the phone reads the installed version back from the watch (`dumpsys package`, else
   `pm list packages --show-versioncode`) and shows it; a different version is an error to retry, not "done".
7. Done: turn "Wireless debugging" and "ADB debugging" off again (battery, and no open door on the Wi-Fi).
   The Done screen shows this as a highlighted reminder; a saved-watch update ends with the same line.

Wear OS 4 / 5: "Wireless debugging" appears only after "ADB debugging" is on. Galaxy Watch (One UI Watch): developer
options come from Settings > About watch > Software information > "Software version" (7 taps).

Version check and errors (12.12): the install step compares the APK inside the phone with the version on the watch and
offers Install, Update, "Up to date" (with "Install again anyway") or nothing when the watch has a newer build. Each
known failure shows its cause, an extra hint where useful (connection refused: wireless debugging off or the port
changed; the phone's VPN / other-network hint; a repeated VERSION_MISMATCH: uninstall on the watch) and recovery
buttons: Type a new code, Pair again, Check Wi-Fi again, Fix the address, Try again, Start over.
Logic: `apps/web/src/settings/wear-diagnose.ts` (tests `wear-diagnose.test.ts`); no native change.
גרסה ושגיאות: מסך ההתקנה משווה את הגרסה שבטלפון לזו שבשעון ומציע התקנה, עדכון או "מעודכן". לכל תקלה מוכרת יש הסבר וכפתור לתיקון, ובסוף תזכורת לכבות ניפוי באגים.

Remembered watches (09.12): after a successful install the phone keeps the watch's name, its last address and port and
when it was last reached, in the app's own storage (the WebView's localStorage inside the app; never synced, never in
git; only private Wi-Fi addresses are accepted; up to 5 watches). Settings > Watch then opens on "Your watch: <name>" with
"Connect and update" and "Forget" (and "Install on another watch" for a second one). Connect tries the saved address
first and skips the pairing code (the watch still trusts the phone). If nothing answers (the address changed after a
Wi-Fi or DHCP change) the phone looks for the watch on the Wi-Fi (mDNS, as the guide does), tries what it finds and saves
the new address. Only when that fails too it asks for the address by hand, calmly. The pairing code is asked again only
when the watch says it does not know the phone (adb "unauthorized"). Forget removes it from the phone only.
Logic: `apps/web/src/settings/wear-saved.ts` (tests `wear-saved.test.ts`), screen `SavedWatches.tsx`; no native change.
שעונים שזכור להם: אחרי התקנה מוצלחת הטלפון שומר שם, כתובת ופורט אחרונים וזמן בדיקה אחרון בלבד, בזיכרון הפרטי של האפליקציה.
הגדרות > שעון נפתח ב"השעון שלך" עם "התחברות ועדכון" ו"לשכוח". הכתובת השתנתה: הטלפון מחפש את השעון ברשת ושומר את החדשה; רק אם גם זה נכשל מבקשים כתובת, בנימוס. קוד צימוד נדרש שוב רק אם השעון לא מכיר את הטלפון.

Update later: the same screen, "Install again / update" (no new pairing; the watch keeps its data, same signing key).
Needs: Android 10+ phone, Wear OS 3+ watch, both on the same Wi-Fi. Nothing leaves the local network: the phone talks
to the watch's private IP only. Each problem is explained on the screen (wrong code, watch asleep, other signing key,
no space…); "Details" shows the technical line to send Claude.
How it works: [RESEARCH_LOG.md](RESEARCH_LOG.md) 2026-12-08; code `apps/android/plugins/notify/android/src/{core,main}/java/dev/kesherai/wearinstall`.

## From a computer (the older way) / מהמחשב (הדרך הישנה)

## 1. Get the APK / להשיג את ה-APK
- Fast test build: GitHub > Actions > "Wear OS test build" > Run workflow > open the run > download the artifact `KesherAI-wear` (unzip: `KesherAI-wear.apk`).
- Or, after any phone build: the release `android-latest` has `KesherAI-wear.apk` (only when the watch part built). The same file is inside the phone APK (`assets/wear/`).
- בנייה מהירה: Actions > "Wear OS test build" > Run workflow > להוריד את `KesherAI-wear` ולפתוח את ה-zip. או מהשחרור `android-latest`.
- Both are signed with the same key as the phone app (needed: the watch and phone talk over the Data Layer only with the same app id and key).

## 2. Enable ADB on the watch / להפעיל ADB בשעון
1. Settings > System > About > Versions: tap "Build number" 7 times (developer options on).
2. Settings > Developer options: turn on "ADB debugging" and "Debug over Wi-Fi". The watch shows its IP and port, e.g. `192.168.1.50:5555`.
3. The watch and the PC must be on the same Wi-Fi.
(עברית: הגדרות > מערכת > אודות > גרסאות, 7 לחיצות על "Build number"; אחר כך אפשרויות מפתח > "ניפוי באגים ב-ADB" ו"ניפוי באגים ב-Wi-Fi". אותו Wi-Fi כמו המחשב.)

## 3. Connect and install / חיבור והתקנה
```
adb connect <watch-ip>:<port>
adb -s <watch-ip>:<port> install -r KesherAI-wear.apk
```
On the first connect, accept the "Allow debugging" prompt on the watch (tick "Always"). Updates: run the same install again (`-r`).
בחיבור הראשון לאשר את החלון "Allow debugging" בשעון. עדכון: אותה פקודת install.
No `adb`? Install Android platform-tools (Google's page) on the PC; nothing else is needed.

## 4. Pair with the phone app / צימוד עם אפליקציית הטלפון
1. Install or update the KesherAI phone app (release `android-latest`), sign in / connect it to the computer (QR in Settings > Phone).
2. The watch must be paired to that phone in the Wear OS app (normal watch pairing). Nothing to type on the watch: the phone sends approval cards over the Wear Data Layer.
3. Open KesherAI on the watch once (it then shows "no approvals waiting").
4. On the computer, trigger an ask (a chat that wants to run a command or edit a file). The card should reach the watch.

## 5. What the watch app does today / מה האפליקציה עושה
- Shows an approval card: title, question, risk, countdown.
- Deny is first and the default; Approve is press-and-hold for 1.5 s.
- High-risk asks (dangerous command, sensitive step, screen control): Approve stays on the phone (number match). The watch shows Deny and "Open on phone".
- Refuses Approve when the watch is locked (off the wrist) or has no screen lock; an expired card refuses both.
- A Tile "Approvals waiting" and a watch-face complication with the pending count ("!" when one needs the phone).
- Nothing is polled; the watch sleeps until a card arrives.

## 6. What to check / מה לבדוק
1. The app installs, opens, shows the empty state; Hebrew and English text readable on the round screen (nothing cut off).
2. A normal ask appears on the watch within a few seconds, with a vibration.
3. Deny from the watch: the computer's card shows denied.
4. Approve with a short tap does nothing; press-and-hold 1.5 s approves; the computer continues.
5. A high-risk ask: no Approve on the watch, "Open on phone" opens the ask in the phone app.
6. Take the watch off the wrist (or lock it): Approve is refused.
7. Let a card expire: both buttons refuse; answering on the phone first makes the watch show it as answered.
8. Add the Tile and the complication; the count rises and falls with the cards.
9. Battery: after a few hours idle, nothing unusual in the battery screen.
10. Reinstall over the old build keeps working (same key). Report anything off with a screenshot (`adb exec-out screencap -p > watch.png`).

Files: `apps/android/wear/` (README, CONTRACT.md), workflows `.github/workflows/android.yml` and `wear.yml`.
