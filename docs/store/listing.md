# Listing texts for Edge Add-ons and addons.mozilla.org

## Name

KesherAI

## Summary (132 characters max)

- **English:** Your local AI beside every page: chat with it, ask about the page, and let it do browser tasks you approve.
- **עברית:** הבינה המלאכותית המקומית שלך ליד כל דף: שיחה, שאלה על הדף, ומשימות בדפדפן שאתה מאשר.

## Category

Edge: Productivity. Firefox: Other (or "Search Tools").

## Description (English)

KesherAI is a free, open-source AI app that runs on your own computer. This extension connects your browser to it.

- A side panel (Alt+K) with KesherAI's chat beside any page.
- "Ask about this page": the page's text goes to a chat in your KesherAI app.
- "Lens": mark part of a page and ask about it, search, translate or summarize it.
- "Save to course": keep a page's text in your study material.
- Browser tasks you ask KesherAI to do (open a page, read it, click, type, take a screenshot) in your own browser.
- Each site is allowed by you, the first time a task needs it.

The extension talks only to the KesherAI app on the same computer (127.0.0.1), with a key you paste from its settings.
It never types into password or payment card fields. Models you set up in KesherAI may run on your computer or in a
cloud service you chose; that choice and what it receives are made in the app, not in the extension.

Needs the KesherAI app: https://github.com/Deadchu-R/KesherAI

## תיאור (עברית)

KesherAI היא אפליקציית בינה מלאכותית חינמית וקוד פתוח שרצה על המחשב שלך. התוסף מחבר אליה את הדפדפן.

- חלונית צד (Alt+K) עם הצ'אט של KesherAI ליד כל דף.
- "לשאול על הדף הזה": הטקסט של הדף נשלח לשיחה באפליקציה שלך.
- "עדשה": מסמנים חלק בדף ושואלים עליו, מחפשים, מתרגמים או מסכמים.
- "לשמור לקורס": שומר את טקסט הדף בחומרי הלימוד.
- משימות בדפדפן שביקשת (פתיחת דף, קריאה, לחיצה, הקלדה, צילום) בדפדפן שלך.
- כל אתר מאושר על ידך, בפעם הראשונה שמשימה צריכה אותו.

התוסף מדבר רק עם אפליקציית KesherAI באותו מחשב (127.0.0.1), עם מפתח שמדביקים מההגדרות שלה. הוא אף פעם לא מקליד
בשדות סיסמה או כרטיס אשראי. מודלים שהגדרת ב-KesherAI יכולים לרוץ על המחשב או בשירות ענן שבחרת; הבחירה הזאת נעשית
באפליקציה ולא בתוסף.

נדרשת אפליקציית KesherAI: https://github.com/Deadchu-R/KesherAI

## Single purpose

Connect the browser to the KesherAI app on the same computer, to chat beside a page and do the browser tasks the user
asks for.

## Permission reasons

- `tabs`: list the open tabs, find the page in front for the side panel, and open a tab when the user's task asks to.
- `scripting`: read a page's text, mark a region (Lens), and click or type, only for the user's request.
- `storage`: keep the connection key and port.
- `alarms`: keep the connection to the local app alive.
- `sidePanel`: show KesherAI's chat beside the page (Edge and Chrome; Firefox uses its sidebar).
- `activeTab`: read the current page when the user presses "Ask about this page".
- `tabGroups`: keep the tabs KesherAI works in together in one "KesherAI" group (not in the Firefox package).
- `debugger`: optional, nothing at install; asked the first time a task needs exact page structure, console, network,
  keys or screenshots, only on sites the user allowed; detaches after 5 idle minutes (not in the Firefox package).
- `<all_urls>`: optional, nothing at install; one site is asked the first time a task needs it, all sites only if the
  user presses "Allow on all sites".

Remote code: none. All code is in the package.

## Privacy statement (English)

The extension collects no data for its makers and sends nothing to them. It reads the tabs and pages you ask KesherAI to
work with (address, title, text, and a screenshot when a task needs one) and the page you ask about in the side panel.
That content goes only to the KesherAI app on your own computer (127.0.0.1), over a connection that needs your key. The
app may pass it to the AI model you chose there, which can be a cloud service. The extension keeps only the connection
key and port, in the browser's local storage. It does not sell or share data, or use it for ads or credit decisions.

## הצהרת פרטיות (עברית)

התוסף לא אוסף נתונים בשביל היוצרים שלו ולא שולח להם דבר. הוא קורא את הלשוניות והדפים שביקשת מ-KesherAI לעבוד איתם
(כתובת, כותרת, טקסט, וצילום כשמשימה צריכה) ואת הדף ששאלת עליו בחלונית הצד. התוכן נשלח רק לאפליקציית KesherAI על המחשב
שלך (127.0.0.1), בחיבור שדורש את המפתח שלך. האפליקציה עשויה להעביר אותו למודל שבחרת בה, שיכול להיות שירות ענן. התוסף
שומר רק את מפתח החיבור והפורט, באחסון המקומי של הדפדפן. הוא לא מוכר ולא משתף נתונים, ולא משתמש בהם לפרסום או לאשראי.

## Privacy policy URL

https://github.com/Deadchu-R/KesherAI/blob/main/PRIVACY.md

## Data-collection answers

Website content only, for the user's own requests, to the app on the same computer. Not sold, not transferred to third
parties by the extension, not used for unrelated purposes.

**Check before submitting to Firefox:** the manifest declares `data_collection_permissions: none`. Mozilla may count
sending page content to a local app as data transmission; read its current policy and change the manifest if it does.
