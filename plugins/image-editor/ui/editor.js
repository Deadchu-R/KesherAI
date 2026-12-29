// KesherAI's image editor: layers, brushes, selections, filters, and the
// local picture model (new layer from words, repaint a selection, enlarge).
// A plugin page with no build step: it talks to KesherAI only through
// window.kesher (kesher.js). Read it as an example of an app plugin.
/* global window, document, kesher, Image, Path2D, Blob, URL, requestAnimationFrame, getComputedStyle, Event, matchMedia, addEventListener, devicePixelRatio, ResizeObserver, setInterval, setTimeout, innerWidth, clearTimeout, PointerEvent, removeEventListener, ImageData, structuredClone, queueMicrotask, Option */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);

  // ---------- words (English / Hebrew) ----------
  const HE = {
    exportLayers: "ייצוא שכבות…", lyT: "ייצוא שכבות", lyHint: "קובץ לכל שכבה או קבוצה גלויה ברמה העליונה, בארכיון ZIP אחד", lyFmt: "פורמט", lyQ: "איכות", lyFill: "רקע ל-JPEG", lyGo: "ייצא", lyNone: "אין שכבות גלויות לייצוא", lyBusy: "מייצא שכבות…", lyDone: "יוצאו {n} קבצים", lyFail: "לא הצלחתי לכתוב את הקבצים",
    editIn: "ערוך ב…", editInT: "פותח את העורך השני; \"חזרה ל…\" שם מחזירה אותך", make3d: "צור מודל תלת ממד מזה", make3dHint: "חפץ אחד, במחשב שלך", making3d: "יוצר את מודל התלת ממד… (כמה דקות, במחשב שלך)", model3dDownloading: "מודל התלת ממד בהורדה (עיגול ההורדות); נסה שוב כשיסתיים.",
    new: "חדש…", open: "פתח תמונה…", openRecent: "פתח אחרונים…", placeChat: "הוסף מהקבצים של הצ׳אט…", placeBank: "הוסף מבנק היצירות…", fromProject: "פתח מפרויקט משחק…", hPlace: "הוספת תמונה", openProject: "פתח פרויקט…", saveProject: "שמור פרויקט", export: "ייצא PNG", fit: "התאם",
    brushH: "מברשת", hardness: "קשיחות", flow: "אטימות", selectionH: "בחירה", selAll: "הכל", selNone: "בטל", selInvert: "הפוך", selGrow: "הרחב", selShrink: "צמצם", wandNew: "חדשה", wandAdd: "הוסף", wandSub: "הסר", wandContig: "רק האזור הצמוד", wandLayer: "רק השכבה הזו", wandHint: "הקש על צבע · Shift מוסיף · Alt מסיר", wandNone: "לא נבחר כלום; נסה סבילות גבוהה יותר", hWand: "שרביט קסמים", hSelGrow: "הרחבת הבחירה", featherPx: "מריחה", selFeather: "מרח קצוות", selSmooth: "החלק", hSelFeather: "מריחת קצוות הבחירה", hSelSmooth: "החלקת קצוות הבחירה", selNeed: "אין בחירה; בחר משהו קודם", gradLinear: "ישר", gradRadial: "מעגלי", gradReverse: "הפוך", gradNoGroup: "לתיקייה אין צבע משלה; ציירו את המעבר על המסכה שלה", gradStopV: "מוצג", gradTarget: "צייר על", gradOnMask: "מסכה", gradOnColour: "צבע", gradStopC: "צבע העצירה", gradHintColour: "גרור על התמונה: הצבעים והשקיפות של העצירות נצבעים על השכבה", hGradientColour: "מעבר צבע על השכבה", gradStopDel: "✕ עצירה", gradHint: "גרור על התמונה: המסכה מראה בהתחלה ומסתירה בסוף", maskGradient: "מעבר", hGradient: "מעבר צבע במסכה", gradAdded: "נוספה מסכה והמעבר צויר עליה. אפשר לצייר עליה עוד.", hSelShrink: "צמצום הבחירה", clear: "נקה",
    aiH: "AI (מודל התמונות שלך)", promptPh: "תאר מה לצייר…", aiLayer: "שכבה חדשה ממילים", aiInpaint: "צייר מחדש את הבחירה", strength: "כמה לשנות", aiUpscale: "הגדל פי 4", aiNoBg: "✂ הסרת רקע", aiExpand: "⤢ הרחבה ב-AI", expandAll: "‎+25% מכל הצדדים", expandSame: "התמונה כבר בצורה הזאת", hExpand: "הרחבה", expandLayer: "הקצוות שהורחבו", tapSel: "🎯 בחירה בהקשה", tapWorking: "מחפש את האובייקט… (Segment Anything במחשב)", tapNone: "לא נמצא שם כלום; הקש באמצע האובייקט", tapDone: "נבחר. Shift והקשה מוסיפים; שורת המשימות עובדת עליו.", maskH: "מסכה", maskApply: "החל", maskInvert: "הפוך", maskDelete: "מחק", hMask: "הוספת מסכה", hMaskApply: "החלת מסכה", hMaskInvert: "היפוך מסכה", hMaskDelete: "מחיקת מסכה", maskThumb: "המסכה: לבן מראה, שקוף מסתיר. הקש כדי לצייר עליה", maskHint: "מציירים עכשיו על המסכה: המכחול מראה, המחק מסתיר. הקש על התמונה הקטנה כדי לחזור לצייר על השכבה.", noBgWorking: "מסיר את הרקע… (BiRefNet במחשב)", noBgSetup: "מתקין את מסיר הרקע… (פעם אחת)", noBgLayer: "בלי רקע", hNoBg: "הסרת רקע",
    filtersH: "פילטרים (לשכבה הפעילה)", apply: "החל", layersH: "שכבות", layerOpacity: "אטימות שכבה",
    newH: "תמונה חדשה", width: "רוחב", height: "גובה", whiteBg: "רקע לבן", cancel: "ביטול", create: "צור",
    background: "רקע", layer: "שכבה", aiWorking: "המודל מצייר… (זה יכול לקחת דקה)", upscaling: "מגדיל…", needSelection: "קודם בחר אזור (מלבן, אליפסה או לאסו).", needPrompt: "כתוב מה לצייר.",
    saved: "נשמר", done: "מוכן", noLayer: "אין שכבה פעילה",
    pPhoto: "צילום", pPixel: "פיקסלים", pAi: "AI", pGame: "משחק", openAffinity: "פתח ב-Affinity", size: "גודל", toAi: "צייר מחדש עם AI…", tolerance: "סבילות",
    styleH: "סגנונות שכבה", sShadow: "צל", sGlow: "זוהר", sStroke: "מסגרת", sPreset: "סגנון מוכן", sPreSoft: "צל רך", sPreSticker: "מדבקה", sPreNeon: "זוהר ניאון", sPrePressed: "שקוע", sInner: "צל פנימי", sBevel: "שיפוע ותבליט", sSoften: "ריכוך", sAltitude: "גובה האור", sDirection: "כיוון", sUp: "בולט", sDown: "שקוע", sBevIn: "בתוך הקצה", sBevOut: "מחוץ לקצה", sBevWhere: "מיקום השיפוע", sHighlight: "צבע האור", sShade: "צבע הצל", sOverlay: "כיסוי צבע", sOpacity: "אטימות", sAngle: "זווית", sDistance: "מרחק", sBlur: "טשטוש", sSpread: "פיזור", sSize: "גודל", sPos: "מיקום", sOutside: "בחוץ", sInside: "בפנים", sCenter: "באמצע", sColour: "צבע", sClear: "הסר הכול", sAdj: "לשכבת התאמה אין סגנונות.", sHint: "הסגנונות לא משנים את הפיקסלים של השכבה; כבה אותם והשכבה כמו שהייתה.",
    lqMode: "סוג", lqPush: "דחיפה", lqBloat: "ניפוח", lqPucker: "כיווץ", lqTwirl: "סחרור", lqRestore: "שחזור", lqNothing: "אין מה לשחזר: קודם עצבו את השכבה.", lqStrength: "עוצמה", lqHint: "גרור כדי לדחוף את התמונה · ניפוח וכיווץ: הקש או גרור", hLiquify: "עיצוב נוזלי", lqNoMask: "אי אפשר לעצב על מסכה.", lqFreeze: "הקפאה", lqThaw: "הפשרה", lqThawAll: "הפשר הכול", rbT: "מברשת ליטוש קצה", rbRange: "טווח", rbShift: "הזזת קצה", rbRestore: "שחזור", rbNothing: "אין מה לשחזר: השכבה עוד לא לוטשה", rbHint: "צבע על הקצה הרך של החיתוך כדי להצמיד אותו לקצה האמיתי · אפשר לחזור על אותו מקום", rbNoMask: "אי אפשר ללטש מסכה.",
    exportSizes: "ייצוא לפי גדלים…", xpT: "ייצוא לפי גדלים", xpQ: "איכות", xpHint: "סמן גדלים, ויורד קובץ אחד (ZIP) עם כולם", xpFill: "רקע ל-JPEG", xpCustom: "גודל משלך", xpWPh: "רוחב", xpHPh: "גובה", xpCover: "למלא ולחתוך", xpContain: "כל התמונה, עם שוליים", xpMax: "הצלע הארוכה", xpCustomHint: "רוחב ריק = בלי גודל משלך. גובה ריק = ריבוע.", xpGo: "ייצא", xpNone: "סמן לפחות גודל אחד", xpDone: "יוצאו {n} קבצים", xpBusy: "מייצא…", xpFail: "לא הצלחתי לכתוב את הקובץ",
    reT: "ליטוש קצה", reHint: "מצמיד את קצה החיתוך לקצה האמיתי בתמונה ומנקה צבעי רקע מהשוליים", reRadius: "טווח", reDetail: "דיוק", reShift: "הזזת קצה", reContrast: "חדות", reDecon: "נקה צבע בשוליים", reBefore: "לפני (מקור)", rePrevH: "תצוגה חיה על עותק קטן", reApply: "החל", reBig: "השכבה גדולה מדי לליטוש (מעל 12 מגה־פיקסל)", rfDone: "הקצה עבר ליטוש", reNothing: "אין קצה רך לליטוש בשכבה הזו", reName: "ליטוש קצה…",
    rtMode: "מצב", rtSpot: "ריפוי נקודתי (אוטומטי)", rtHeal: "מכחול ריפוי (ממקור)", rtClone: "שיבוט", rtSetSource: "קבע מקור", rtAll: "דגימה גם מהשכבות שמתחת", rtAligned: "מיושר", rtNeedSource: "קודם קבע מקור: Alt והקשה, או הלחצן \"קבע מקור\" ואז הקשה.", rtSourceSet: "המקור נקבע. צייר על הפגם.", rtHint: "ריפוי נקודתי: הקש על פגם · ריפוי ושיבוט: קבע מקור ואז צייר", rtNoSource: "לא נמצא מקום מתאים בקרבת הפגם", rtPick: "מקור", hRetouch: "ריפוי ושיבוט", rtNoMask: "אי אפשר לשבט או לרפא על מסכה.",
    fxUnsharp: "חידוד (Unsharp mask)", fxVignette: "וינייטה", fxGrain: "גרעין פילם", fxLens: "טשטוש עדשה (לפי מסכה)", fxTilt: "טילט-שיפט", fxBlur: "טשטוש גאוסיאני", fxKindL: "אפקט", fAmount: "כמות", fRadius: "רדיוס", fThreshold: "סף", fSize: "גודל", fFeather: "ריכוך", fRound: "עגלגלות", fColour: "צבע", fCenter: "מיקום", fBand: "רצועה חדה", fAngle: "זווית", fxLensNote: "מסכת השכבה קובעת איפה מטשטשים: לבן = הכי הרבה טשטוש, שחור = חד. הוסף מסכה עם ◐ וצייר עליה. בלי מסכה הכול מטשטש באופן שווה.", fxTiltNote: "רצועה חדה לרוחב התמונה; ככל שמתרחקים ממנה הטשטוש גדל.", fxGrainNote: "אותו גרעין בכל פעם עבור דגם אחד; \"דגם חדש\" משנה אותו.", fxNewGrain: "דגם חדש", fxReset: "אפס", hFx: "שכבת אפקט", fxHint: "המחוונים משנים את השכבה הזו בזמן אמת. אפשר להסתיר, למסך או להגביל אותה בכל רגע.", fxAddT: "הוסף שכבת אפקט", fxAddB: "＋ אפקט",
    gGroup: "קבוצה", gGroupT: "קבוצה: הכנס את השכבה לתיקייה חדשה", gUngroupT: "פרק את הקבוצה", gMoveTo: "העבר לקבוצה", gNone: "ללא קבוצה", gPass: "מעבר דרך", gOpen: "פתח את הקבוצה", gClose: "סגור את הקבוצה", gEye: "הצג או הסתר את הקבוצה", gGrip: "גרור לתוך קבוצה או החוצה ממנה", gGripF: "גרור את התיקייה", gMove: "הזזה בין קבוצות", gDelete: "מחיקת קבוצה", hGroup: "קבוצה חדשה", gDeep: "אי אפשר לקנן קבוצות עמוק יותר.", hUngroup: "פירוק קבוצה", gMerge: "שתי השכבות לא באותה קבוצה. העבר אחת לקבוצה של השנייה קודם.", gLast: "בתמונה צריכה להישאר לפחות שכבה אחת מחוץ לקבוצה הזו.", gMade: "הקבוצה נוצרה. גרור שכבה בידית ⋮⋮ או השתמש ב\"העבר לקבוצה\" כדי להוסיף עוד.",
    layerClip: "הגבל לשכבה שמתחת", hLayerClip: "הגבלה לשכבה שמתחת (מסכת חיתוך)",
    tColor: "צבע", tAdjust: "התאמות", rangeAll: "הכול", curveHint: "הקש להוספת נקודה וגרור אותה; גרור החוצה כדי להסיר.", curveReset: "קו ישר", curveChan: "ערוץ", curveAria: "עקומה: הקש להוספת נקודה, גרור להזזה, גרור החוצה או הקש פעמיים להסרה", rangeGroup: "טווח צבע", tAi: "AI", tLayers: "שכבות", tHistory: "היסטוריה", adjustHint: "לשכבה הפעילה, בתוך הבחירה.",
    affinityChanged: "נשמר ב-Affinity.", bringBack: "החזר כשכבה", addAdj: "כשכבת התאמה", adjClip: "הגבל לשכבה שמתחת", hAdjClip: "הגבלת התאמה לשכבה שמתחת", adjNo: "את זה אפשר רק להחיל, לא לשמור כשכבה.", hAdj: "שכבת התאמה", hCurve: "נקודת עקומה", curveFull: "עקומה שומרת עד 16 נקודות.", adjHint: "המחוון משנה את השכבה הזאת. אפשר להסתיר או למסך בכל רגע.", adjMerge: "שכבת התאמה נשארת שכבה. שטח את התמונה כדי לאפות אותה.", adjOnAdj: "זו שכבת התאמה; השתמש במחוון.", reWork: "מעבד…", dnBefore: "לפני", dnAfter: "אחרי", dnCancel: "ביטול", dnNote: "תצוגה של חלק בגודל מלא; 'החל' עובד על כל התמונה.", dnProgress: "מעבד… {pct}%", dnTexture: "מצב טקסטורה", dnOn: "פעיל", dnOff: "כבוי (ברירת מחדל)", dnMap: "סוג מפה", dnMapAlbedo: "אלבדו (צבע)", dnMapNormal: "נורמל", dnMapRough: "חספוס", dnMapHeight: "גובה", dnMapAo: "הצללה סביבתית (AO)", dnMapPacked: "ארוז (ORM, כל ערוץ לחוד)", dnTile: "בטוח לתפרים (טקסטורה חוזרת)", dnTexNote: "שומר שהקצוות ימשיכו זה את זה כשהטקסטורה חוזרת, ושומר על הפרטים.", dnStopped: "בוטל; התמונה לא שונתה.", dnFail: "ניקוי הרעש נכשל; התמונה לא שונתה.", dnGone: "השכבה השתנתה בזמן העיבוד; התוצאה נזרקה.", reDone: "ניקוי הרעש הוחל.", stDone: "התמונה יושרה ב-{deg}°.", stNone: "לא נמצאו קווים ברורים ליישור; התמונה לא שונתה.", verKeep: "השאר", verAgain: "שוב", affinityOpened: "נפתח ב-Affinity. כשתסיים: File ← Export ← PNG, ושמור באותו שם (החלף).", affinityDefault: "Affinity לא נמצא במחשב, אז הקובץ נפתח בתוכנה הרגילה לתמונות.", affinityRemote: "Affinity נפתח במחשב, לא בטלפון.",
    hCrop: "חיתוך", h_cw: "סיבוב 90° עם השעון", h_ccw: "סיבוב 90° נגד השעון", h_h: "היפוך התמונה לרוחב", h_v: "היפוך התמונה לגובה", h_lh: "היפוך השכבה לרוחב", h_lv: "היפוך השכבה לגובה", crop: "חיתוך", ratio: "יחס", cropHint: "גרור מסגרת. Enter מחיל, Esc מבטל.", apply2: "החל", free: "חופשי",
    uvGuide: "קווי UV (מדריך, לא נשמר)", paintLayer: "ציור", "back_model-editor": "חזרה למודל", fromModel: "הטקסטורה של המודל. כשתסיים: \"חזרה למודל\".",
    taskPh: "מה לעשות כאן? (ריק = מילוי שמתאים לסביבה)", pSelect: "בחירה", keysH: "קיצורים (כמו בפוטושופ)", close: "סגור",
    toChat: "שלח לצ'אט", toChatH: "שליחה לצ'אט", toChatMsg: "הודעה איתה (לא חובה)", toChatPh: "למשל: תעשה את השמיים חמים יותר", send: "שלח", sending: "שולח…", fromChat: "נפתח מהצ'אט",
    mFile: "קובץ", mEdit: "עריכה", mSelect: "בחירה", mLayer: "שכבה", mFilter: "פילטר", mAi: "AI", mView: "תצוגה",
    undo: "בטל", redo: "בצע שוב", newLayer: "שכבה חדשה", duplicate: "שכפל שכבה", mergeDown: "מזג למטה", deleteLayer: "מחק שכבה", flattenAll: "שטח תמונה", zoomIn: "הגדל תצוגה", zoomOut: "הקטן תצוגה", actual: "גודל אמיתי",
    hMove: "גרור כדי להזיז את השכבה הפעילה.", hHand: "גרור כדי להזיז את התצוגה. גלגלת: זום.", hPicker: "לחץ על התמונה כדי לקחת צבע.",
    hBrush: "מברשת", hText: "טקסט", textType: "כתוב כאן · Ctrl+Enter שומר · Esc מבטל", sizeH: "גודל התמונה…", sizeT: "גודל התמונה", sizeLock: "שמור על הפרופורציות", hShape: "צורה", s_rect: "מלבן", s_ellipse: "אליפסה", s_line: "קו", s_arrow: "חץ", shapeFill: "מלא", shapeWidth: "עובי", shapeHint: "גרירה מציירת · Shift: ריבוע, עיגול, 45°", textAsk: "המילים (\\n לשורה חדשה):", textSize: "גודל", textFont: "גופן", fSans: "רגיל", fSerif: "סריף", fMono: "מונו", fDisplay: "כותרת", textBold: "מודגש", textOutline: "קו מתאר", textHint: "לחיצה על התמונה: טקסט חדש · על טקסט: שינוי", hEraser: "מחק", hFill: "דלי", hNew: "חדש", hOpenPic: "פתיחת תמונה", hFilter: "פילטר", hAiLayer: "שכבה מ-AI", hInpaint: "ציור מחדש ב-AI", hUpscale: "הגדלה", hClear: "ניקוי", hMove2: "הזזה", hLayerProps: "מאפייני שכבה", hFromAffinity: "חזר מ-Affinity",
      hSeamless: "אטם חלקים", hNormals: "נורמלים מסובל", hOorm: "ORM", hOormHint: "מערבב חוסן, מתכת וסביבה לשורה אחת לשמירת טקסטורה.",
  };
  let he = false;
  const T = (k, en) => (he && HE[k]) || en;

  // ---------- document ----------
  const doc = { w: 1024, h: 1024, layers: [], active: 0, groups: [] }; // groups: layer-groups.js (a layer's `gid` names its group)
  let selection = null; // { path: Path2D, inverted: boolean } or null
  let nextId = 1;
  let docName = "picture";

  function makeLayer(name, w = doc.w, h = doc.h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return { id: nextId++, name, canvas: c, ctx: c.getContext("2d", { willReadFrequently: true }), visible: true, opacity: 1, blend: "source-over", x: 0, y: 0 };
  }
  const active = () => doc.layers[doc.active];
  // ---------- layer masks (Photoshop's): where the mask is clear, the layer is hidden; painting on it hides or shows ----------
  // The mask is a canvas of the layer's size whose alpha is how much shows (opaque white: all of it).
  let activeGroup = null; // the id of the picked group (its row), or null when a layer is picked
  let onMask = false; // the brush paints on the active layer's mask instead of its pixels
  function makeMask(l, fromSelection) {
    const m = document.createElement("canvas");
    m.width = l.canvas.width;
    m.height = l.canvas.height;
    const g = m.getContext("2d", { willReadFrequently: true });
    if (fromSelection) {
      // The selection's white becomes what shows: its brightness as the mask's alpha.
      g.drawImage(selectionMask(), -l.x, -l.y);
      const d = g.getImageData(0, 0, m.width, m.height);
      for (let i = 0; i < d.data.length; i += 4) { d.data[i + 3] = d.data[i]; d.data[i] = d.data[i + 1] = d.data[i + 2] = 255; }
      g.putImageData(d, 0, 0);
    } else { g.fillStyle = "#fff"; g.fillRect(0, 0, m.width, m.height); }
    return m;
  }
  /** What a layer shows: its pixels, cut by its mask when it has one. */
  function shown(l) {
    if (!l.mask) return l.canvas;
    const c = document.createElement("canvas");
    c.width = l.canvas.width;
    c.height = l.canvas.height;
    const g = c.getContext("2d");
    g.drawImage(l.canvas, 0, 0);
    g.globalCompositeOperation = "destination-in";
    g.drawImage(l.mask, 0, 0);
    return c;
  }
  // Layer styles (layer-styles.js): the styled picture of a layer is worked out once and kept until the next edit
  // (`remember` and `renderLayers` bump the stamp), so the 120 ms marching-ants redraw does not repeat the work.
  let styleStamp = 0;
  const styleCache = new WeakMap();
  /** A styled layer as one bitmap and where it goes (its mask already applied), or null for a layer with no style on. */
  function rendered(l) {
    if (!LS || l.adj || !LS.hasStyles(l.styles)) return null;
    const key = `${styleStamp}|${l.x}|${l.y}|${JSON.stringify(l.styles)}`;
    const hit = styleCache.get(l);
    if (hit?.key === key) return hit.out;
    const src = shown(l);
    const d = src.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, src.width, src.height);
    const r = LS.renderStyles(d.data, src.width, src.height, l.styles);
    const c = document.createElement("canvas");
    c.width = r.width;
    c.height = r.height;
    c.getContext("2d").putImageData(new ImageData(r.data, r.width, r.height), 0, 0);
    const out = { canvas: c, x: l.x - r.margin, y: l.y - r.margin };
    styleCache.set(l, { key, out });
    return out;
  }
  /** A clipped picture layer as one picture-sized bitmap, cut to the shape of its base (an adjustment base has no shape: the whole picture). */
  function clippedBitmap(l, base) {
    const out = document.createElement("canvas");
    out.width = doc.w;
    out.height = doc.h;
    const g = out.getContext("2d");
    const st = rendered(l);
    if (st) g.drawImage(st.canvas, st.x, st.y); else g.drawImage(shown(l), l.x, l.y);
    if (base && !base.adj) {
      g.globalCompositeOperation = "destination-in";
      const bs = rendered(base);
      if (bs) g.drawImage(bs.canvas, bs.x, bs.y); else g.drawImage(shown(base), base.x, base.y);
    }
    return out;
  }
  const copyCanvas = (src) => { const c = document.createElement("canvas"); c.width = src.width; c.height = src.height; c.getContext("2d", { willReadFrequently: true }).drawImage(src, 0, 0); return c; };

  // ---------- undo ----------
  const undoStack = [];
  const redoStack = [];
  function snapshot() {
    return {
      w: doc.w, h: doc.h, active: doc.active,
      groups: doc.groups.map((g) => ({ ...g, mask: g.mask ? copyCanvas(g.mask) : undefined })),
      layers: doc.layers.map((l) => ({ ...l, data: l.ctx.getImageData(0, 0, l.canvas.width, l.canvas.height), mask: l.mask ? copyCanvas(l.mask) : undefined, text: l.text ? { ...l.text } : undefined, adj: l.adj ? structuredClone(l.adj) : undefined, styles: l.styles ? structuredClone(l.styles) : undefined, clip: l.clip })),
    };
  }
  function restore(s) {
    // A crop or a turn changed the picture's size: fit it in view again.
    const resized = doc.w !== s.w || doc.h !== s.h;
    doc.w = s.w;
    doc.h = s.h;
    doc.active = s.active;
    doc.groups = (s.groups ?? []).map((g) => ({ ...g, ...(g.mask ? { mask: copyCanvas(g.mask) } : {}) }));
    doc.layers = s.layers.map((l) => {
      const c = document.createElement("canvas");
      c.width = l.data.width;
      c.height = l.data.height;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.putImageData(l.data, 0, 0);
      return { id: l.id, name: l.name, canvas: c, ctx, visible: l.visible, opacity: l.opacity, blend: l.blend, x: l.x, y: l.y, ...(l.adj ? { adj: structuredClone(l.adj) } : {}), ...(l.guide ? { guide: true } : {}), ...(l.mask ? { mask: copyCanvas(l.mask) } : {}), ...(l.text ? { text: { ...l.text } } : {}), ...(l.styles ? { styles: structuredClone(l.styles) } : {}), ...(l.clip ? { clip: true } : {}), ...(l.gid !== undefined ? { gid: l.gid } : {}) };
    });
    renderLayers();
    if (resized) fit(); else draw();
  }
  // History (Photoshop's History panel): each step keeps the state before it and its name.
  /** Layer id -> the layer's canvas before liquifying, for Reconstruct; any other edit (or its undo) drops them. */
  const lqBase = new Map();
  const keepLiquifyBase = (label) => { if (label !== T("hLiquify", "Liquify")) lqBase.clear(); };
  function remember(label = "Edit") {
    keepLiquifyBase(label);
    styleStamp++;
    const s = snapshot();
    s.label = label;
    undoStack.push(s);
    if (undoStack.length > 30) undoStack.shift();
    redoStack.length = 0;
    renderHistory();
  }
  function undo() {
    if (!undoStack.length) return;
    const prev = undoStack.pop();
    keepLiquifyBase(prev.label);
    const now = snapshot();
    now.label = prev.label;
    redoStack.push(now);
    restore(prev);
    renderHistory();
  }
  function redo() {
    if (!redoStack.length) return;
    const next = redoStack.pop();
    keepLiquifyBase(next.label);
    const now = snapshot();
    now.label = next.label;
    undoStack.push(now);
    restore(next);
    renderHistory();
  }
  function renderHistory() {
    const ol = $("history");
    if (!ol) return;
    ol.textContent = "";
    const add = (text, cls, onclick) => {
      const li = document.createElement("li");
      li.textContent = text;
      li.className = cls;
      li.onclick = onclick;
      ol.append(li);
    };
    add(T("hNew", "New"), undoStack.length ? "" : "now", () => { while (undoStack.length) undo(); });
    undoStack.forEach((st, i) => add(st.label, i === undoStack.length - 1 ? "now" : "", () => { while (undoStack.length > i + 1) undo(); }));
    [...redoStack].reverse().forEach((st, i) => add(st.label, "future", () => { for (let k = 0; k <= i; k++) redo(); }));
  }

  // ---------- view ----------
  const stage = $("stage");
  const view = $("view");
  const vctx = view.getContext("2d");
  const cam = { scale: 1, x: 0, y: 0 };
  let checker;
  function resize() {
    const r = stage.getBoundingClientRect();
    view.width = Math.round(r.width * devicePixelRatio);
    view.height = Math.round(r.height * devicePixelRatio);
    view.style.width = `${r.width}px`;
    view.style.height = `${r.height}px`;
    draw();
  }
  function fit() {
    const r = stage.getBoundingClientRect();
    cam.scale = Math.min((r.width - 40) / doc.w, (r.height - 40) / doc.h, 4);
    cam.x = (r.width - doc.w * cam.scale) / 2;
    cam.y = (r.height - doc.h * cam.scale) / 2;
    draw();
  }
  const toDoc = (e) => {
    const r = view.getBoundingClientRect();
    return { x: (e.clientX - r.left - cam.x) / cam.scale, y: (e.clientY - r.top - cam.y) / cam.scale };
  };
  let ants = 0;
  function draw() {
    $("taskbar").hidden = !selection;
    const d = devicePixelRatio;
    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vctx.fillStyle = "#111214";
    vctx.fillRect(0, 0, view.width, view.height);
    vctx.setTransform(d * cam.scale, 0, 0, d * cam.scale, d * cam.x, d * cam.y);
    if (!checker) {
      const c = document.createElement("canvas");
      c.width = c.height = 16;
      const x = c.getContext("2d");
      x.fillStyle = "#3a3a3a";
      x.fillRect(0, 0, 16, 16);
      x.fillStyle = "#2b2b2b";
      x.fillRect(0, 0, 8, 8);
      x.fillRect(8, 8, 8, 8);
      checker = vctx.createPattern(c, "repeat");
    }
    vctx.fillStyle = checker;
    vctx.fillRect(0, 0, doc.w, doc.h);
    vctx.imageSmoothingEnabled = cam.scale < 2;
    if (doc.groups.length || doc.layers.some((l) => (l.adj || l.clip) && l.visible)) {
      // Adjustment layers change what is under them, a clipped layer needs its base's shape, so the stack is composed first and drawn once.
      vctx.drawImage(compose(true), 0, 0);
    } else {
      for (const l of doc.layers) {
        if (!l.visible) continue;
        vctx.globalAlpha = l.opacity;
        vctx.globalCompositeOperation = l.blend;
        const st = rendered(l);
        if (st) vctx.drawImage(st.canvas, st.x, st.y);
        else vctx.drawImage(shown(l), l.x, l.y);
      }
    }
    vctx.globalAlpha = 1;
    vctx.globalCompositeOperation = "source-over";
    if (strokePreview) vctx.drawImage(strokePreview.canvas, 0, 0);
    const fl = tool === "liquify" ? active() : null, fz = fl && freezeOf(fl);
    if (fz) {
      vctx.globalAlpha = 0.45;
      vctx.drawImage(fz.canvas, fl.x, fl.y);
      vctx.globalAlpha = 1;
    }
    if (selection || draftPath) {
      vctx.lineWidth = 1 / cam.scale;
      vctx.setLineDash([5 / cam.scale, 5 / cam.scale]);
      for (const [color, offset] of [["#000", 0], ["#fff", 5]]) {
        vctx.strokeStyle = color;
        vctx.lineDashOffset = (ants + offset) / cam.scale;
        vctx.stroke(draftPath ?? selection.outline ?? selection.path);
      }
      vctx.setLineDash([]);
    }
    if (tool === "retouch" && retouchSrc) {
      // The source: a small cross, so the user sees where the texture is taken from (moves with the brush while painting).
      const o = drag?.retouch?.off, c = o && drag.last ? { x: drag.last.x + o.dx, y: drag.last.y + o.dy } : retouchSrc;
      vctx.lineWidth = 2 / cam.scale;
      for (const [col, k] of [["#000", 1.5], ["#fff", 0.75]]) {
        vctx.strokeStyle = col;
        vctx.lineWidth = k / cam.scale;
        const a = 9 / cam.scale;
        vctx.beginPath();
        vctx.moveTo(c.x - a, c.y); vctx.lineTo(c.x + a, c.y); vctx.moveTo(c.x, c.y - a); vctx.lineTo(c.x, c.y + a);
        vctx.stroke();
      }
    }
    if (cropBox) {
      // Crop (Photoshop's C): what goes is dimmed, the kept part has a frame and thirds.
      const { x, y, w, h } = cropBox;
      vctx.fillStyle = "rgba(0,0,0,0.55)";
      vctx.fillRect(0, 0, doc.w, y);
      vctx.fillRect(0, y + h, doc.w, doc.h - y - h);
      vctx.fillRect(0, y, x, h);
      vctx.fillRect(x + w, y, doc.w - x - w, h);
      vctx.strokeStyle = "#fff";
      vctx.lineWidth = 1.5 / cam.scale;
      vctx.strokeRect(x, y, w, h);
      vctx.lineWidth = 0.75 / cam.scale;
      vctx.beginPath();
      for (const k of [1, 2]) { vctx.moveTo(x + (w * k) / 3, y); vctx.lineTo(x + (w * k) / 3, y + h); vctx.moveTo(x, y + (h * k) / 3); vctx.lineTo(x + w, y + (h * k) / 3); }
      vctx.stroke();
    }
    $("zoomInfo").textContent = `${Math.round(cam.scale * 100)}%`;
  }
  setInterval(() => {
    if (!selection) return;
    ants = (ants + 1) % 10;
    draw();
  }, 120);

  // ---------- selection helpers ----------
  function selectionMask(w = doc.w, h = doc.h) {
    // White where selected, black elsewhere (what the picture model repaints).
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d");
    x.fillStyle = selection?.inverted ? "#fff" : "#000";
    x.fillRect(0, 0, w, h);
    if (selection) {
      x.fillStyle = selection.inverted ? "#000" : "#fff";
      x.fill(selection.path);
      if (selection.soft && selection.soft.length === w * h) {
        // A feathered selection (feather in select.js): its soft 0..255 map, flipped when inverted.
        const img = x.createImageData(w, h);
        for (let i = 0; i < selection.soft.length; i++) {
          const v = selection.inverted ? 255 - selection.soft[i] : selection.soft[i];
          img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255;
        }
        x.putImageData(img, 0, 0);
      }
    }
    return c;
  }
  function clipToSelection(ctx, layer) {
    if (!selection) return;
    ctx.translate(-layer.x, -layer.y);
    if (selection.inverted) {
      const p = new Path2D();
      p.rect(-1e5, -1e5, 2e5, 2e5);
      p.addPath(selection.path);
      ctx.clip(p, "evenodd");
    } else ctx.clip(selection.path);
    ctx.translate(layer.x, layer.y);
  }


  // ---------- tools ----------
  let tool = "brush";
  let strokePreview = null;
  let draftPath = null;
  let cropBox = null; // { x, y, w, h } while cropping
  let drag = null;
  let spaceDown = false;
  function setTool(t) {
    tool = t;
    $("brushRing").hidden = true;
    if (t === "retouch" && !RT) void import("./retouch.js").then((m) => { RT = m; });
    if (t === "liquify" && !LQ) void import("./liquify.js").then((m) => { LQ = m; });
    if (t === "refinebrush" && !RFB) void import("./refine.js").then((m) => { RFB = m; });
    document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === t));
    // The phone bar shows it too, whether it was chosen there or by a key.
    const paint = t === "eraser" || t === "retouch" || t === "liquify" || t === "refinebrush";
    if (t === "brush" || paint) $("phoneTool").value = t;
    const phone = t === "rect" || t === "lasso" || t === "wand" ? "select" : paint ? "brush" : t === "brush" || t === "crop" || t === "text" || t === "shape" ? t : "";
    document.querySelectorAll(".phonebar [data-phone]").forEach((x) => x.classList.toggle("on", !!phone && x.dataset.phone === phone));
    // The context bar shows this tool's options (Photoshop's options bar).
    document.querySelectorAll(".ctx").forEach((c) => c.classList.toggle("show", c.dataset.for.split(" ").includes(t)));
    $("ctxTool").textContent = document.querySelector(`[data-tool="${t}"]`)?.textContent ?? "";
    $("ctxHint").textContent = t === "move" ? T("hMove", "Drag to move the active layer.") : t === "hand" ? T("hHand", "Drag to move the view. Wheel: zoom.") : t === "picker" ? T("hPicker", "Click the picture to take its color.") : "";
    stage.style.cursor = t === "hand" ? "grab" : t === "move" ? "move" : t === "text" ? "text" : "crosshair";
    draw();
  }
  document.querySelectorAll("[data-tool]").forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));
  $("phoneTool").onchange = () => setTool($("phoneTool").value);

  function brushDab(ctx, x, y, size, color, hardness) {
    const r = size / 2;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(Math.max(0.01, Math.min(0.99, hardness)), color);
    g.addColorStop(1, color + "00");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // ---------- liquify: push, bloat, pucker, twirl (liquify.js) ----------
  /** One liquify dab on layer `l` at picture point `d` (a {@link LQ.strokeDabs} item): reads a small patch, warps it, puts it back inside the disc and the selection. */
  function liquifyDabAt(l, d, mode, r, strength) {
    const cx = d.x - l.x, cy = d.y - l.y;
    const pad = Math.ceil(r) + 3;
    const x0 = Math.max(0, Math.floor(cx) - pad), y0 = Math.max(0, Math.floor(cy) - pad);
    const pw = Math.min(l.canvas.width, Math.floor(cx) + pad + 1) - x0, ph = Math.min(l.canvas.height, Math.floor(cy) + pad + 1) - y0;
    if (pw < 3 || ph < 3) return false;
    const img = l.ctx.getImageData(x0, y0, pw, ph);
    const fz = freezeOf(l);
    let frozen = null;
    if (fz) {
      frozen = new Uint8Array(pw * ph);
      for (let y = 0; y < ph; y++) frozen.set(fz.mask.subarray((y0 + y) * fz.w + x0, (y0 + y) * fz.w + x0 + pw), y * pw);
    }
    if (mode === "restore") {
      const orig = lqBase.get(l.id).getContext("2d").getImageData(x0, y0, pw, ph);
      if (!LQ.reconstructDab(img.data, orig.data, pw, ph, cx - x0, cy - y0, r, strength, frozen)) return false;
    } else if (!LQ.liquifyDab(img.data, pw, ph, cx - x0, cy - y0, r, mode, strength, d.dx, d.dy, frozen)) return false;
    const tmp = document.createElement("canvas");
    tmp.width = pw;
    tmp.height = ph;
    tmp.getContext("2d").putImageData(img, 0, 0);
    const g = l.ctx;
    g.save();
    clipToSelection(g, l);
    // The whole patch goes back (outside the dab it is unchanged). A round clip here would be anti-aliased, and
    // clearing and drawing through its soft edge leaves a see-through ring after every dab.
    g.clearRect(x0, y0, pw, ph);
    g.drawImage(tmp, x0, y0);
    g.restore();
    return true;
  }
  /** Layer id -> what Freeze painted: the mask and the red tint that shows it. A tool setting, not a picture edit: no undo step, not saved. */
  const lqFrozen = new Map();
  function freezeOf(l) {
    const fz = lqFrozen.get(l.id);
    return fz && fz.w === l.canvas.width && fz.h === l.canvas.height ? fz : null;
  }
  /** Paints Freeze or Thaw from `from` to `to` and redraws that part of the tint. */
  function freezeStroke(l, from, to, thaw) {
    let fz = freezeOf(l);
    if (!fz) {
      if (thaw) return false;
      const w = l.canvas.width, h = l.canvas.height, canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      lqFrozen.set(l.id, (fz = { w, h, mask: new Uint8Array(w * h), canvas }));
    }
    const r = Math.min(LQ.MAX_RADIUS, Math.max(1, +$("size").value / 2));
    let any = false;
    for (const d of LQ.strokeDabs({ mode: "bloat", x: from.x, y: from.y, toX: to.x, toY: to.y, radius: r })) {
      const cx = d.x - l.x, cy = d.y - l.y;
      if (!LQ.freezeDab(fz.mask, fz.w, fz.h, cx, cy, r, thaw)) continue;
      any = true;
      const x0 = Math.max(0, Math.floor(cx - r)), y0 = Math.max(0, Math.floor(cy - r));
      const pw = Math.min(fz.w, Math.ceil(cx + r) + 1) - x0, ph = Math.min(fz.h, Math.ceil(cy + r) + 1) - y0;
      const img = new ImageData(pw, ph);
      for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) img.data.set([255, 40, 40, fz.mask[(y0 + y) * fz.w + x0 + x]], (y * pw + x) * 4);
      fz.canvas.getContext("2d").putImageData(img, x0, y0);
    }
    return any;
  }
  $("lqThawAll").onclick = () => { const l = active(); if (l) lqFrozen.delete(l.id); draw(); };
  /** The liquify stroke from picture point `from` to `to` on layer `l`; returns whether anything changed. */
  function liquifyStroke(l, from, to, mode) {
    const r = Math.min(LQ.MAX_RADIUS, Math.max(1, +$("size").value / 2));
    const strength = +$("lqStrength").value / 100;
    let any = false;
    for (const d of LQ.strokeDabs({ mode, x: from.x, y: from.y, toX: to.x, toY: to.y, radius: r })) any = liquifyDabAt(l, d, mode, r, strength) || any;
    return any;
  }
  /** Pointer down with the liquify tool: a tap bloats, puckers or twirls at once; a push waits for the drag. */
  function liquifyDown(p, l) {
    if (!l) return msg(T("noLayer", "No active layer"));
    if (l.adj) return msg(T("adjOnAdj", "This is an adjustment layer."), true);
    if (onMask && l.mask) return msg(T("lqNoMask", "You cannot liquify a mask."), true);
    if (!LQ) return msg(T("reWork", "Working…"));
    const mode = $("lqMode").value;
    if (mode === "freeze" || mode === "thaw") {
      drag.liquify = { mode };
      if (freezeStroke(l, p, p, mode === "thaw")) draw();
      return;
    }
    // Reconstruct paints back the layer as it was before the first liquify stroke (kept until another kind of edit).
    let base = lqBase.get(l.id);
    if (base && (base.width !== l.canvas.width || base.height !== l.canvas.height)) base = undefined;
    if (mode === "restore" && !base) return msg(T("lqNothing", "Nothing to reconstruct: liquify this layer first."), true);
    delete l.text;
    remember(T("hLiquify", "Liquify"));
    if (!base) lqBase.set(l.id, copyCanvas(l.canvas));
    drag.liquify = { mode };
    if (mode !== "push") liquifyStroke(l, p, p, mode);
    renderLayers();
    draw();
  }
  // ---------- refine brush: refine the edge only where the finger or mouse paints (refine.js refineBrush) ----------
  const refineOrig = new WeakMap(); // layer → its pixels before it was first refined, what "Restore" paints back
  /**
   * Redraws the refine brush's stroke from the layer as it was before the stroke (`st.base`), so a longer stroke never refines
   * the same place twice; the changed box is put back inside the selection.
   */
  function refineBrushPaint(l, st) {
    const orig = $("rbRestore").checked ? refineOrig.get(l) : null;
    const r = orig
      ? RFB.restoreBrush(st.base.data, orig.data, st.base.width, st.base.height, st.points, { size: +$("size").value, hardness: +$("hardness").value / 100 })
      : RFB.refineBrush(st.base.data, st.base.width, st.base.height, st.points, { size: +$("size").value, hardness: +$("hardness").value / 100, radius: +$("rbRange").value, detail: 0.7, shift: +$("rbShift").value / 100, contrast: 0.3, decontaminate: true });
    if (!r) return false;
    const tmp = document.createElement("canvas");
    tmp.width = r.w;
    tmp.height = r.h;
    tmp.getContext("2d").putImageData(new ImageData(r.data, r.w, r.h), 0, 0);
    const g = l.ctx;
    g.save();
    clipToSelection(g, l);
    g.clearRect(r.x0, r.y0, r.w, r.h);
    g.drawImage(tmp, r.x0, r.y0);
    g.restore();
    return true;
  }
  /** Pointer down with the refine brush: keeps a copy of the layer and refines under the first touch. */
  function refineBrushDown(p, l) {
    if (!l) return msg(T("noLayer", "No active layer"));
    if (l.adj) return msg(T("adjOnAdj", "This is an adjustment layer."), true);
    if (onMask && l.mask) return msg(T("rbNoMask", "You cannot refine a mask."), true);
    if (l.canvas.width * l.canvas.height > 12e6) return msg(T("reBig", "The layer is too big to refine (over 12 megapixels)"), true);
    if (!RFB) return msg(T("reWork", "Working…"));
    const kept = refineOrig.get(l), sized = kept && kept.width === l.canvas.width && kept.height === l.canvas.height;
    if ($("rbRestore").checked && !sized) return msg(T("rbNothing", "Nothing to restore: this layer was not refined yet"), true);
    delete l.text;
    remember(T("rbT", "Refine brush"));
    const base = l.ctx.getImageData(0, 0, l.canvas.width, l.canvas.height);
    if (!sized) refineOrig.set(l, base);
    drag.refineBrush = { base, points: [{ x: p.x - l.x, y: p.y - l.y }] };
    refineBrushPaint(l, drag.refineBrush);
    renderLayers();
    draw();
  }
  /** The next point of the refine brush's stroke (points closer than a fifth of the brush are skipped, so a long stroke stays quick). */
  function refineBrushMove(l, p) {
    const st = drag.refineBrush, q = { x: p.x - l.x, y: p.y - l.y }, last = st.points[st.points.length - 1];
    if (Math.hypot(q.x - last.x, q.y - last.y) < Math.max(1, +$("size").value / 10)) return false;
    st.points.push(q);
    return refineBrushPaint(l, st);
  }
  // ---------- retouch: Clone Stamp, Healing Brush and Spot Healing (retouch.js) ----------
  let retouchSrc = null; // where the clone / heal samples from (picture coordinates), set by Alt+tap or the Set source button
  let retouchOff = null; // the offset from the brush to the source while a stroke runs (kept between strokes when Aligned)
  let settingSource = false; // the next tap sets the source (phones have no Alt)
  /** The picture as it shows up to and including the active layer (what "All layers below" samples). */
  function composeUpToActive() {
    const hidden = doc.layers.slice(doc.active + 1).filter((u) => u.visible);
    for (const u of hidden) u.visible = false;
    try { return compose(false); } finally { for (const u of hidden) u.visible = true; }
  }
  /**
   * One dab of the retouch tool on layer `l` at picture point `p`: reads a small patch, changes it, puts it back inside the disc
   * and the selection. With `all` (a picture-sized canvas of the layers) the patch is read from it instead of the layer, so an
   * empty layer above the picture can take the repair; the result is drawn into `all` too, for the next dab.
   */
  function retouchDab(l, p, mode, off, all) {
    const r = Math.min(RT.MAX_RADIUS, Math.max(1, +$("size").value / 2));
    const cx = Math.round(p.x - l.x), cy = Math.round(p.y - l.y);
    let x0, y0, pw, ph, dst, ok = true;
    // Where the patch is read: the layer, or the picture (layer coordinates plus the layer's place).
    const from = all ? all.getContext("2d") : l.ctx, ox = all ? l.x : 0, oy = all ? l.y : 0;
    if (mode === "spot") {
      // A window of six radii round the spot: enough to find a matching place nearby.
      const reach = Math.ceil(r * 6);
      x0 = Math.max(0, cx - reach); y0 = Math.max(0, cy - reach);
      pw = Math.min(l.canvas.width, cx + reach + 1) - x0; ph = Math.min(l.canvas.height, cy + reach + 1) - y0;
      if (pw < 3 || ph < 3 || cx < 0 || cy < 0 || cx >= l.canvas.width || cy >= l.canvas.height) return false;
      dst = from.getImageData(x0 + ox, y0 + oy, pw, ph);
      ok = !!RT.spotHeal(dst.data, pw, ph, cx - x0, cy - y0, r);
    } else {
      const pad = Math.ceil(r) + 3;
      x0 = cx - pad; y0 = cy - pad; pw = ph = 2 * pad + 1;
      dst = from.getImageData(x0 + ox, y0 + oy, pw, ph);
      const src = from.getImageData(x0 + ox + Math.round(off.dx), y0 + oy + Math.round(off.dy), pw, ph);
      if (mode === "clone") RT.cloneDab(dst.data, src.data, pw, ph, cx - x0, cy - y0, r, +$("hardness").value / 100, +$("flow").value / 100);
      else RT.healDisc(dst.data, src.data, pw, ph, cx - x0, cy - y0, r);
    }
    if (!ok) return false;
    const tmp = document.createElement("canvas");
    tmp.width = pw;
    tmp.height = ph;
    tmp.getContext("2d").putImageData(dst, 0, 0);
    const g = l.ctx;
    g.save();
    clipToSelection(g, l);
    // The whole patch goes back (outside the dab it is unchanged). A round clip here would be anti-aliased, and
    // clearing and drawing through its soft edge leaves a see-through ring after every dab.
    g.clearRect(x0, y0, pw, ph);
    g.drawImage(tmp, x0, y0);
    g.restore();
    if (all) {
      // Keep the sampled picture current: what was just written, at its place in the picture.
      const a = all.getContext("2d");
      a.save();
      a.beginPath();
      a.arc(cx + l.x, cy + l.y, r, 0, Math.PI * 2);
      a.clip();
      a.drawImage(l.canvas, l.x, l.y);
      a.restore();
    }
    return true;
  }
  /** Dabs along a segment of the retouch stroke (spacing by the brush size: a clone is dense, a heal and a spot sparser). */
  function retouchStroke(l, from, to, mode, off, all) {
    const size = +$("size").value;
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const step = Math.max(1, mode === "clone" ? size / 6 : mode === "heal" ? size / 3 : size / 2);
    let any = false;
    for (let i = 0; i <= dist; i += step) {
      const t = dist ? i / dist : 0;
      any = retouchDab(l, { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }, mode, off, all) || any;
    }
    return any;
  }
  /** Pointer down with the retouch tool: set the source, or start a stroke. Returns false when the tool did nothing. */
  function retouchDown(e, p, l) {
    const mode = $("rtMode").value;
    if (!l) return msg(T("noLayer", "No active layer"));
    if (l.adj) return msg(T("adjOnAdj", "This is an adjustment layer."), true);
    if (onMask && l.mask) return msg(T("rtNoMask", "You cannot clone or heal on a mask."), true);
    if (!RT) return msg(T("reWork", "Working…"));
    if (mode !== "spot" && (e.altKey || settingSource)) {
      retouchSrc = p;
      retouchOff = null;
      settingSource = false;
      $("rtSource").classList.remove("on");
      msg(T("rtSourceSet", "Source set. Paint over the blemish."));
      draw();
      return;
    }
    if (mode !== "spot") {
      if (!retouchSrc) return msg(T("rtNeedSource", "Set a source first: Alt+tap, or the Set source button, then tap."), true);
      if (!retouchOff || !$("rtAligned").checked) retouchOff = { dx: retouchSrc.x - p.x, dy: retouchSrc.y - p.y };
    }
    delete l.text;
    remember(T("hRetouch", "Retouch"));
    drag.retouch = { mode, off: retouchOff, all: $("rtAll").checked ? composeUpToActive() : null };
    if (!retouchStroke(l, p, p, mode, retouchOff, drag.retouch.all)) { drag.retouch.none = true; msg(T("rtNoSource", "No matching place was found near the blemish"), true); }
    renderLayers();
    draw();
  }
  function stroke(from, to) {
    const size = +$("size").value;
    const color = $("color").value;
    const hard = +$("hardness").value / 100;
    const ctx = strokePreview.ctx;
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const step = Math.max(1, size / 6);
    for (let i = 0; i <= dist; i += step) {
      const t = dist ? i / dist : 0;
      brushDab(ctx, from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, size, tool === "eraser" ? "#ff5a5a" : color, hard);
    }
    draw();
  }
  function commitStroke() {
    const l = onMask ? maskHost() : active();
    if (!l || !strokePreview) return;
    remember(tool === "eraser" ? T("hEraser", "Eraser") : T("hBrush", "Brush"));
    if (onMask && l.mask) {
      // On a mask: the brush shows (white) and the eraser hides, as black and white paint on Photoshop's mask.
      const g = l.mask.getContext("2d", { willReadFrequently: true });
      g.save();
      clipToSelection(g, l);
      g.globalAlpha = +$("flow").value / 100;
      g.globalCompositeOperation = tool === "eraser" ? "destination-out" : "source-over";
      g.drawImage(strokePreview.canvas, -l.x, -l.y);
      g.restore();
      strokePreview = null;
      renderLayers();
      draw();
      return;
    }
    const ctx = l.ctx;
    ctx.save();
    clipToSelection(ctx, l);
    ctx.globalAlpha = +$("flow").value / 100;
    ctx.globalCompositeOperation = tool === "eraser" ? "destination-out" : "source-over";
    ctx.drawImage(strokePreview.canvas, -l.x, -l.y);
    ctx.restore();
    strokePreview = null;
    renderLayers();
    draw();
  }

  function floodFill(l, px, py, hex) {
    remember(T("hFill", "Fill"));
    const { width: w, height: h } = l.canvas;
    const x0 = Math.floor(px - l.x), y0 = Math.floor(py - l.y);
    if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return;
    const img = l.ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const at = (x, y) => (y * w + x) * 4;
    const s = at(x0, y0);
    const target = [d[s], d[s + 1], d[s + 2], d[s + 3]];
    const fill = [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16), 255];
    const near = (i) => Math.abs(d[i] - target[0]) + Math.abs(d[i + 1] - target[1]) + Math.abs(d[i + 2] - target[2]) + Math.abs(d[i + 3] - target[3]) <= +$("tolerance").value * 1.5;
    const mask = selection ? selectionMask().getContext("2d").getImageData(0, 0, doc.w, doc.h).data : null;
    const inSel = (x, y) => !mask || mask[((y + l.y) * doc.w + (x + l.x)) * 4] > 127;
    const seen = new Uint8Array(w * h);
    const stack = [[x0, y0]];
    while (stack.length) {
      const [x, y] = stack.pop();
      if (x < 0 || y < 0 || x >= w || y >= h || seen[y * w + x]) continue;
      seen[y * w + x] = 1;
      const i = at(x, y);
      if (!near(i) || !inSel(x, y)) continue;
      d[i] = fill[0]; d[i + 1] = fill[1]; d[i + 2] = fill[2]; d[i + 3] = fill[3];
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    l.ctx.putImageData(img, 0, 0);
    renderLayers();
    draw();
  }

  /** Draws a ring the size of the brush under the pointer, for the tools that paint with it. */
  const RING_TOOLS = new Set(["brush", "eraser", "retouch", "liquify", "refinebrush"]);
  function brushRing(e) {
    const ring = $("brushRing");
    ring.hidden = !e || spaceDown || !RING_TOOLS.has(tool);
    if (ring.hidden) return;
    const r = view.getBoundingClientRect(), d = Math.max(4, +$("size").value * cam.scale);
    Object.assign(ring.style, { left: `${e.clientX - r.left}px`, top: `${e.clientY - r.top}px`, width: `${d}px`, height: `${d}px` });
  }
  view.addEventListener("pointermove", brushRing);
  view.addEventListener("pointerdown", brushRing);
  view.addEventListener("pointerleave", () => brushRing(null));
  view.addEventListener("pointercancel", () => brushRing(null));
  // A finger has no hover: its ring goes when the finger lifts.
  view.addEventListener("pointerup", (e) => { if (e.pointerType === "touch") brushRing(null); });
  view.addEventListener("pointerdown", (e) => {
    view.setPointerCapture(e.pointerId);
    const p = toDoc(e);
    const t = spaceDown || e.button === 1 ? "hand" : tool;
    const l = active();
    drag = { t, start: p, last: p, sx: e.clientX, sy: e.clientY, cx: cam.x, cy: cam.y, points: [p] };
    if (t === "brush" || t === "eraser") {
      if (!l) return msg(T("noLayer", "No active layer"));
      delete l.text; // painted on: from now on it is pixels (Photoshop's Rasterize Type)
      const c = document.createElement("canvas");
      c.width = doc.w;
      c.height = doc.h;
      strokePreview = { canvas: c, ctx: c.getContext("2d") };
      stroke(p, p);
    } else if (t === "move" && l) {
      remember(T("hMove2", "Move"));
      drag.lx = l.x;
      drag.ly = l.y;
    } else if (t === "fill" && l) { delete l.text; floodFill(l, p.x, p.y, $("color").value); }
    else if (t === "text") { drag = null; e.preventDefault(); textAt(p); }
    else if (t === "shape") {
      const c = document.createElement("canvas");
      c.width = doc.w;
      c.height = doc.h;
      strokePreview = { canvas: c, ctx: c.getContext("2d") };
    }
    else if (t === "picker") pick(p);
    else if (t === "retouch") { drag.retouch = null; retouchDown(e, p, l); }
    else if (t === "liquify") { drag.liquify = null; liquifyDown(p, l); }
    else if (t === "refinebrush") { drag.refineBrush = null; refineBrushDown(p, l); }
    else if (t === "tapsel") tapSelect(p, e.shiftKey);
    else if (t === "wand") wandSelect(p, e);
    else if (t === "gradient") { if (!l) { drag = null; return msg(T("noLayer", "No active layer")); } }
  });
  view.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const p = toDoc(e);
    const l = active();
    if (drag.t === "hand") {
      cam.x = drag.cx + e.clientX - drag.sx;
      cam.y = drag.cy + e.clientY - drag.sy;
      draw();
    } else if (drag.t === "brush" || drag.t === "eraser") {
      stroke(drag.last, p);
    } else if (drag.t === "liquify" && drag.liquify && l) {
      const m = drag.liquify.mode;
      if (m === "freeze" || m === "thaw" ? freezeStroke(l, drag.last, p, m === "thaw") : liquifyStroke(l, drag.last, p, m)) draw();
    } else if (drag.t === "refinebrush" && drag.refineBrush && l) {
      if (refineBrushMove(l, p)) draw();
    } else if (drag.t === "retouch" && drag.retouch && l) {
      if (retouchStroke(l, drag.last, p, drag.retouch.mode, drag.retouch.off, drag.retouch.all)) draw();
    } else if (drag.t === "move" && l) {
      l.x = Math.round(drag.lx + p.x - drag.start.x);
      l.y = Math.round(drag.ly + p.y - drag.start.y);
      draw();
    } else if (drag.t === "rect" || drag.t === "ellipse") {
      const x = Math.min(drag.start.x, p.x), y = Math.min(drag.start.y, p.y), w = Math.abs(p.x - drag.start.x), h = Math.abs(p.y - drag.start.y);
      draftPath = new Path2D();
      if (drag.t === "rect") draftPath.rect(x, y, w, h);
      else draftPath.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      draw();
    } else if (drag.t === "gradient") {
      // The line you are drawing (a circle for radial) shows as the marching outline until you let go.
      draftPath = new Path2D();
      if ($("gradType").value === "radial") draftPath.arc(drag.start.x, drag.start.y, Math.hypot(p.x - drag.start.x, p.y - drag.start.y), 0, Math.PI * 2);
      else { draftPath.moveTo(drag.start.x, drag.start.y); draftPath.lineTo(p.x, p.y); }
      drag.last = p;
      draw();
    } else if (drag.t === "lasso") {
      drag.points.push(p);
      draftPath = new Path2D();
      drag.points.forEach((q, i) => (i ? draftPath.lineTo(q.x, q.y) : draftPath.moveTo(q.x, q.y)));
      draw();
    } else if (drag.t === "crop") {
      cropBox = cropRect(drag.start, p);
      draw();
    } else if (drag.t === "shape") {
      drag.end = e.shiftKey ? constrain(drag.start, p) : p;
      const g = strokePreview.ctx;
      g.clearRect(0, 0, doc.w, doc.h);
      drawShape(g, drag.start, drag.end);
      draw();
    } else if (drag.t === "picker") pick(p);
    drag.last = p;
  });
  view.addEventListener("pointerup", () => {
    if (!drag) return;
    if (drag.t === "brush" || drag.t === "eraser") commitStroke();
    if (drag.t === "shape") commitShape();
    if ((drag.t === "rect" || drag.t === "ellipse" || drag.t === "lasso") && draftPath) {
      if (drag.t === "lasso") draftPath.closePath();
      selection = Math.hypot(drag.last.x - drag.start.x, drag.last.y - drag.start.y) > 2 || drag.t === "lasso" ? { path: draftPath, inverted: false } : null;
      draftPath = null;
      draw();
    }
    if (drag.t === "gradient") { draftPath = null; applyGradientDrag(drag.start, drag.last); }
    if (drag.t === "move" || drag.t === "retouch" || drag.t === "liquify" || drag.t === "refinebrush") renderLayers();
    drag = null;
  });
  // ---------- crop ----------
  /** The box from where the drag started to here, inside the picture, in the chosen ratio. */
  function cropRect(a, b) {
    const r = $("cropRatio").value;
    let w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    if (r !== "free") {
      const [rw, rh] = r.split(":").map(Number);
      if (w / h > rw / rh) w = (h * rw) / rh; else h = (w * rh) / rw;
    }
    const x = Math.max(0, Math.min(b.x < a.x ? a.x - w : a.x, doc.w)), y = Math.max(0, Math.min(b.y < a.y ? a.y - h : a.y, doc.h));
    return { x: Math.round(x), y: Math.round(y), w: Math.round(Math.min(w, doc.w - x)), h: Math.round(Math.min(h, doc.h - y)) };
  }
  function applyCrop() {
    if (!cropBox || cropBox.w < 2 || cropBox.h < 2) return;
    remember(T("hCrop", "Crop"));
    const { x, y, w, h } = cropBox;
    for (const l of doc.layers) {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(l.canvas, l.x - x, l.y - y);
      if (l.mask) { const m = document.createElement("canvas"); m.width = w; m.height = h; m.getContext("2d", { willReadFrequently: true }).drawImage(l.mask, l.x - x, l.y - y); l.mask = m; }
      Object.assign(l, { canvas: c, ctx, x: 0, y: 0 });
      delete l.text;
    }
    for (const g of doc.groups) if (g.mask) { const m = document.createElement("canvas"); m.width = w; m.height = h; m.getContext("2d", { willReadFrequently: true }).drawImage(g.mask, -x, -y); g.mask = m; }
    doc.w = w;
    doc.h = h;
    cropBox = null;
    selection = null;
    renderLayers();
    fit();
  }
  // ---------- shapes (Photoshop's Shape tool, U): a rectangle, an ellipse, a line or an arrow, each on a new layer ----------
  /** With Shift: a square or circle, or a line at a multiple of 45°. */
  function constrain(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    if ($("shapeKind").value === "line" || $("shapeKind").value === "arrow") {
      const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(dx, dy);
      return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
    }
    const d = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: a.x + Math.sign(dx || 1) * d, y: a.y + Math.sign(dy || 1) * d };
  }
  /** Draws the chosen shape from a to b in the chosen colour (filled, or as an outline of the chosen width). */
  function drawShape(g, a, b) {
    const kind = $("shapeKind").value, fill = $("shapeFill").checked, w = Math.max(1, +$("shapeWidth").value || 8);
    g.save();
    g.fillStyle = g.strokeStyle = $("color").value;
    g.lineWidth = w;
    g.lineCap = g.lineJoin = "round";
    g.beginPath();
    if (kind === "rect") g.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    else if (kind === "ellipse") g.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
    else {
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
      if (kind === "arrow") {
        // The head: two short strokes back from the tip, as long as four times the width (at least 14 px).
        const ang = Math.atan2(b.y - a.y, b.x - a.x), head = Math.max(14, w * 4);
        g.beginPath();
        g.moveTo(b.x - head * Math.cos(ang - 0.45), b.y - head * Math.sin(ang - 0.45));
        g.lineTo(b.x, b.y);
        g.lineTo(b.x - head * Math.cos(ang + 0.45), b.y - head * Math.sin(ang + 0.45));
        if (fill) { g.closePath(); g.fill(); } else g.stroke();
      }
      g.restore();
      return;
    }
    if (fill) g.fill(); else g.stroke();
    g.restore();
  }
  /** Lets go of a shape: it goes on a new layer above the active one (a click without a drag draws nothing). */
  function commitShape() {
    const end = drag.end;
    strokePreview = null;
    if (!end || Math.hypot(end.x - drag.start.x, end.y - drag.start.y) < 2) return draw();
    remember(T("hShape", "Shape"));
    const kind = $("shapeKind").value;
    const l = makeLayer(T(`s_${kind}`, kind));
    drawShape(l.ctx, drag.start, end);
    addLayer(l);
  }

  // ---------- text (Photoshop's Type tool, T) ----------
  // A text layer keeps its words and look (l.text), so it can be changed later: click it with the Text tool, or change
  // the bar's size, font, bold or outline while it is the active layer. Painting, a filter, a turn or a crop make it
  // pixels (as Photoshop's Rasterize Type).
  const FONTS = { sans: "Heebo, Arial, sans-serif", serif: "'Frank Ruhl Libre', Georgia, serif", mono: "'JetBrains Mono', monospace", display: "Impact, 'Arial Black', sans-serif" };
  /** Draws a text layer's words on its canvas (lines split at "\n"; right to left when it has Hebrew). */
  function drawText(l) {
    const t = l.text;
    const g = l.ctx;
    g.clearRect(0, 0, l.canvas.width, l.canvas.height);
    g.font = `${t.bold ? 700 : 400} ${t.size}px ${FONTS[t.font] ?? FONTS.sans}`;
    g.textBaseline = "top";
    const rtl = /[\u0590-\u05FF\u0600-\u06FF]/.test(t.value);
    g.direction = rtl ? "rtl" : "ltr";
    g.textAlign = rtl ? "right" : "left";
    t.value.split("\n").forEach((line, i) => {
      const y = t.y + i * t.size * 1.2;
      if (t.outline) { g.lineJoin = "round"; g.lineWidth = Math.max(2, t.size / 10); g.strokeStyle = t.color === "#000000" ? "#ffffff" : "#000000"; g.strokeText(line, t.x, y); }
      g.fillStyle = t.color;
      g.fillText(line, t.x, y);
    });
  }
  /** The text bar's look, as a text layer keeps it. */
  const textLook = () => ({ size: +$("textSize").value, font: $("textFont").value, bold: $("textBold").checked, outline: $("textOutline").checked, color: $("color").value });
  /** The Text tool's click: on the active text layer's words it changes them, elsewhere it starts a new text layer. */
  /**
   * The Text tool's click: on the active text layer's words it edits them, elsewhere it starts a new text layer. A box
   * opens by the words (Canva's and Photoshop's typing on the picture): what is typed shows on the picture at once;
   * Enter is a new line, Ctrl+Enter or a click elsewhere keeps it, Esc puts it back as it was. One Undo step.
   */
  function textAt(p) {
    const l = active();
    const t = l?.text;
    const onIt = t && (() => { const lx = p.x - l.x, ly = p.y - l.y, lines = t.value.split("\n"), w = Math.max(...lines.map((x) => x.length)) * t.size * 0.6; const left = /[֐-׿]/.test(t.value) ? t.x - w : t.x; return lx >= left && lx <= left + w && ly >= t.y && ly <= t.y + lines.length * t.size * 1.2; })();
    remember(T("hText", "Text"));
    let layer = l;
    const before = onIt ? t.value : "";
    const beforeName = layer?.name;
    if (!onIt) {
      layer = makeLayer("T");
      layer.text = { value: "", x: Math.round(p.x), y: Math.round(p.y), ...textLook() };
      addLayer(layer);
    }
    const box = document.createElement("textarea");
    box.className = "text-edit";
    box.dir = "auto";
    box.rows = 2;
    box.value = before;
    box.placeholder = T("textType", "Type here · Ctrl+Enter keeps · Esc cancels");
    // Under the words (so they show while typing), kept inside the view.
    const lines = Math.max(1, before.split("\n").length);
    const sx = cam.x + (layer.x + layer.text.x) * cam.scale, sy = cam.y + (layer.y + layer.text.y + layer.text.size * 1.2 * lines) * cam.scale + 8;
    box.style.left = `${Math.max(8, Math.min(sx - 130, stage.clientWidth - 268))}px`;
    box.style.top = `${Math.max(8, Math.min(sy, stage.clientHeight - 90))}px`;
    stage.append(box);
    const show = () => {
      layer.text.value = box.value;
      layer.name = `T ${box.value.split("\n")[0].slice(0, 24)}`;
      drawText(layer);
      draw();
    };
    let done = false;
    const finish = (keep) => {
      if (done) return;
      done = true;
      box.remove();
      if (!keep) {
        // Back as it was, and the Undo step taken for it dropped.
        undoStack.pop();
        if (onIt) { layer.text.value = before; layer.name = beforeName; drawText(layer); }
        else doc.layers.splice(doc.layers.indexOf(layer), 1);
      } else if (!layer.text.value.trim()) doc.layers.splice(doc.layers.indexOf(layer), 1);
      const at = doc.layers.indexOf(layer);
      doc.active = Math.max(0, Math.min(at >= 0 ? at : doc.active - 1, doc.layers.length - 1));
      renderLayers();
      draw();
    };
    box.addEventListener("input", show);
    box.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
      else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); finish(true); }
    });
    box.addEventListener("blur", () => finish(true));
    box.focus();
  }
  // Changing the bar while a text layer is active changes that text (one Undo step per change).
  for (const id of ["textSize", "textFont", "textBold", "textOutline"]) {
    $(id).addEventListener("change", () => {
      const l = active();
      if (!l?.text) return;
      remember(T("hText", "Text"));
      Object.assign(l.text, textLook());
      drawText(l);
      draw();
    });
  }
  $("color").addEventListener("change", () => { const l = active(); if (tool === "text" && l?.text) { remember(T("hText", "Text")); l.text.color = $("color").value; drawText(l); draw(); } });

  // ---------- picture size (Photoshop's Image Size): every layer and mask scaled, high-quality smoothing ----------
  function openSize() {
    $("sizeW").value = String(doc.w);
    $("sizeH").value = String(doc.h);
    $("sizeDialog").showModal();
  }
  const ratio = () => doc.w / doc.h;
  $("sizeW").addEventListener("input", () => { if ($("sizeLock").checked) $("sizeH").value = String(Math.max(1, Math.round(+$("sizeW").value / ratio()))); });
  $("sizeH").addEventListener("input", () => { if ($("sizeLock").checked) $("sizeW").value = String(Math.max(1, Math.round(+$("sizeH").value * ratio()))); });
  document.querySelectorAll("#sizeDialog [data-pct]").forEach((b) => (b.onclick = () => { const k = +b.dataset.pct / 100; $("sizeW").value = String(Math.round(doc.w * k)); $("sizeH").value = String(Math.round(doc.h * k)); }));
  $("sizeDialog").addEventListener("close", () => {
    if ($("sizeDialog").returnValue !== "ok") return;
    const w = Math.max(16, Math.min(8192, Math.round(+$("sizeW").value))), h = Math.max(16, Math.min(8192, Math.round(+$("sizeH").value)));
    if (!w || !h || (w === doc.w && h === doc.h)) return;
    remember(T("sizeT", "Picture size"));
    const kx = w / doc.w, ky = h / doc.h;
    const scaled = (src) => {
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(src.width * kx));
      c.height = Math.max(1, Math.round(src.height * ky));
      const g = c.getContext("2d", { willReadFrequently: true });
      g.imageSmoothingQuality = "high";
      g.drawImage(src, 0, 0, c.width, c.height);
      return { c, g };
    };
    for (const l of doc.layers) {
      const { c, g } = scaled(l.canvas);
      if (l.mask) l.mask = scaled(l.mask).c;
      Object.assign(l, { canvas: c, ctx: g, x: Math.round(l.x * kx), y: Math.round(l.y * ky) });
      // A text layer keeps its words, at the new size.
      if (l.text) { Object.assign(l.text, { x: Math.round(l.text.x * kx), y: Math.round(l.text.y * ky), size: Math.max(4, Math.round(l.text.size * Math.min(kx, ky))) }); drawText(l); }
    }
    for (const g of doc.groups) if (g.mask) g.mask = scaled(g.mask).c;
    doc.w = w;
    doc.h = h;
    selection = null;
    renderLayers();
    fit();
  });

  // ---------- rotate and flip (Photoshop's Image → Image Rotation, and Edit → Transform → Flip for one layer) ----------
  /**
   * Turns or mirrors the whole picture: every layer (and its mask) is drawn at its place on the picture, then through
   * the turn, so layers stay where they were relative to each other.
   *
   * @param how - "cw" or "ccw" (a quarter turn), "h" or "v" (a mirror).
   */
  function turnImage(how) {
    remember(T(`h_${how}`, "Rotate"));
    const quarter = how === "cw" || how === "ccw";
    const w = quarter ? doc.h : doc.w, h = quarter ? doc.w : doc.h;
    const through = (src, x, y) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d", { willReadFrequently: true });
      if (how === "cw") g.setTransform(0, 1, -1, 0, w, 0);
      else if (how === "ccw") g.setTransform(0, -1, 1, 0, 0, h);
      else if (how === "h") g.setTransform(-1, 0, 0, 1, w, 0);
      else g.setTransform(1, 0, 0, -1, 0, h);
      g.drawImage(src, x, y);
      g.setTransform(1, 0, 0, 1, 0, 0);
      return { c, g };
    };
    for (const l of doc.layers) {
      const { c, g } = through(l.canvas, l.x, l.y);
      if (l.mask) l.mask = through(l.mask, l.x, l.y).c;
      Object.assign(l, { canvas: c, ctx: g, x: 0, y: 0 });
      delete l.text;
    }
    for (const g of doc.groups) if (g.mask) g.mask = through(g.mask, 0, 0).c;
    doc.w = w;
    doc.h = h;
    selection = null;
    renderLayers();
    fit();
  }
  /** Mirrors only the active layer, in its own box (it stays where it is). */
  function flipLayer(dir) {
    const l = active();
    if (!l) return;
    remember(T(`h_l${dir}`, "Flip layer"));
    const mirror = (src) => {
      const c = document.createElement("canvas");
      c.width = src.width;
      c.height = src.height;
      const g = c.getContext("2d", { willReadFrequently: true });
      if (dir === "h") g.setTransform(-1, 0, 0, 1, c.width, 0); else g.setTransform(1, 0, 0, -1, 0, c.height);
      g.drawImage(src, 0, 0);
      g.setTransform(1, 0, 0, 1, 0, 0);
      return { c, g };
    };
    const { c, g } = mirror(l.canvas);
    if (l.mask) l.mask = mirror(l.mask).c;
    Object.assign(l, { canvas: c, ctx: g });
    delete l.text;
    renderLayers();
    draw();
  }
  const cancelCrop = () => { cropBox = null; draw(); };
  $("cropApply").onclick = applyCrop;
  $("cropCancel").onclick = cancelCrop;
  addEventListener("keydown", (e) => {
    if (!cropBox || e.target.closest?.("input, textarea")) return;
    if (e.key === "Enter") { e.preventDefault(); applyCrop(); }
    if (e.key === "Escape") cancelCrop();
  });

  view.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = view.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    const k = Math.exp(-e.deltaY * 0.0015);
    const s = Math.min(32, Math.max(0.05, cam.scale * k));
    cam.x = mx - ((mx - cam.x) * s) / cam.scale;
    cam.y = my - ((my - cam.y) * s) / cam.scale;
    cam.scale = s;
    draw();
  }, { passive: false });

  function pick(p) {
    const flat = flatten();
    const d = flat.getContext("2d").getImageData(Math.max(0, Math.min(doc.w - 1, Math.floor(p.x))), Math.max(0, Math.min(doc.h - 1, Math.floor(p.y))), 1, 1).data;
    $("color").value = `#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  }

  // ---------- layers ----------
  /** Keeps the groups tidy (members side by side, no empty group) and the picked layer picked. */
  function fixGroups() {
    if (!LG) return;
    const cur = doc.layers[doc.active];
    const t = LG.tidy(doc.layers, doc.groups);
    doc.layers = t.layers;
    doc.groups = t.groups;
    const k = doc.layers.indexOf(cur);
    doc.active = k >= 0 ? k : Math.max(0, Math.min(doc.active, doc.layers.length - 1));
    if (activeGroup !== null && !doc.groups.some((g) => g.id === activeGroup)) activeGroup = null;
  }
  const groupById = (id) => doc.groups.find((g) => g.id === id);
  /** The picked group (its row was tapped), or undefined. */
  const activeGrp = () => (activeGroup === null ? undefined : groupById(activeGroup));
  /** What the opacity and blend controls change: the picked group, else the active layer. */
  const propsTarget = () => activeGrp() ?? active();
  /** What the mask buttons and the brush on a mask work on: the picked group, else the active layer. A group's mask is as big as the picture. */
  const maskHost = () => activeGrp() ?? active();
  /** A stand-in for makeMask: a group has no pixels, its mask is picture-sized. */
  const hostBox = (h) => (h.canvas ? h : { canvas: { width: doc.w, height: doc.h }, x: 0, y: 0 });
  /** Whether the layer at `i` has a layer under it in its own list (inside its group, or among the loose layers), which a clip needs. */
  const canClipAt = (i) => (LG ? LG.hasBelowInList(doc.layers, i) : i >= 1);
  function renderLayers() {
    fixGroups();
    styleStamp++;
    queueMicrotask(() => $("styleBox") && renderStyleBox());
    queueMicrotask(() => $("effectBox") && !fxDirty && renderEffectBox());
    syncAdjControls();
    onLayersShown?.(); // the denoise preview follows the picked layer (set further down; var: hoisted, null until then)
    const box = $("layers");
    box.textContent = "";
    const rows = LG ? LG.rowsOf(doc.layers, doc.groups) : [...doc.layers].reverse().map((x) => ({ kind: "layer", index: doc.layers.indexOf(x), gid: null }));
    rows.forEach((r) => {
      if (r.kind === "group") { box.append(indentRow(groupRow(r.group, r.count), r.depth)); return; }
      const i = r.index, l = doc.layers[i];
      const row = document.createElement("div");
      row.className = `layer${i === doc.active && activeGroup === null ? " active" : ""}${A?.isClipped(l) ? " clipped" : ""}`;
      row.dataset.i = String(i);
      const thumb = document.createElement("canvas");
      thumb.width = 80;
      thumb.height = 60;
      thumb.getContext("2d").drawImage(l.canvas, 0, 0, 80, 60);
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = l.name;
      name.title = l.name;
      name.ondblclick = () => {
        const n = window.prompt(T("layer", "Layer"), l.name);
        if (n) { l.name = n; renderLayers(); }
      };
      const eye = document.createElement("button");
      eye.textContent = l.visible ? "👁" : "–";
      eye.onclick = (e) => { e.stopPropagation(); l.visible = !l.visible; renderLayers(); draw(); };
      const up = document.createElement("button");
      up.textContent = "▲";
      up.onclick = (e) => { e.stopPropagation(); move(i, 1); };
      const down = document.createElement("button");
      down.textContent = "▼";
      down.onclick = (e) => { e.stopPropagation(); move(i, -1); };
      const del = document.createElement("button");
      del.textContent = "✕";
      del.onclick = (e) => { e.stopPropagation(); if (doc.layers.length > 1) { remember(T("deleteLayer", "Delete layer")); doc.layers.splice(i, 1); doc.active = Math.min(doc.active, doc.layers.length - 1); renderLayers(); draw(); } };
      const parts = [thumb];
      if (l.mask) {
        // The mask's own thumbnail: tap it to paint on the mask, tap the picture to paint on the pixels.
        const mt = document.createElement("canvas");
        mt.width = 80;
        mt.height = 60;
        const g = mt.getContext("2d");
        g.fillStyle = "#000";
        g.fillRect(0, 0, 80, 60);
        g.drawImage(l.mask, 0, 0, 80, 60);
        mt.className = `mask${i === doc.active && onMask ? " target" : ""}`;
        mt.title = T("maskThumb", "The mask: white shows, clear hides. Tap to paint on it");
        mt.onclick = (e) => { e.stopPropagation(); doc.active = i; onMask = true; renderLayers(); };
        thumb.onclick = (e) => { e.stopPropagation(); doc.active = i; onMask = false; renderLayers(); };
        if (i === doc.active && !onMask) thumb.classList.add("target");
        parts.push(mt);
      }
      const grip = document.createElement("span");
      grip.className = "grip";
      grip.textContent = "⋮⋮";
      grip.title = T("gGrip", "Drag into or out of a group");
      grip.onpointerdown = (e) => startRowDrag(e, i);
      row.append(grip, ...parts, name, eye, up, down, del);
      row.onclick = () => { if (doc.active !== i || activeGroup !== null) onMask = false; activeGroup = null; doc.active = i; renderLayers(); };
      box.append(indentRow(row, r.depth));
    });
    const l = propsTarget();
    if (l) {
      const isG = !!activeGrp();
      $("blendPass").hidden = $("blendPass").disabled = !isG;
      $("blend").value = l.blend;
      $("layerOpacity").value = String(Math.round(l.opacity * 100));
    }
    const mh = maskHost();
    $("maskTools").hidden = !mh?.mask;
    $("maskApply").hidden = !!activeGrp();
    syncGroupControls();
    $("docInfo").textContent = `${doc.w} × ${doc.h}`;
  }
  /** A row steps in once per group round it (at most four steps: a phone's panel is narrow). */
  function indentRow(row, depth) {
    if (depth) { row.classList.add("ingroup"); row.style.setProperty("--depth", String(Math.min(4, depth))); }
    return row;
  }
  function move(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= doc.layers.length) return;
    remember(T("hLayerProps", "Layer order"));
    [doc.layers[i], doc.layers[j]] = [doc.layers[j], doc.layers[i]];
    doc.active = j;
    renderLayers();
    draw();
  }
  function addLayer(l, at = doc.active + 1) {
    doc.layers.splice(at, 0, l);
    doc.active = at;
    renderLayers();
    draw();
  }
  $("addLayer").onclick = () => { remember(T("newLayer", "New layer")); addLayer(makeLayer(`${T("layer", "Layer")} ${doc.layers.length + 1}`)); };
  // Add a mask: from the selection when there is one (only it shows), else showing all; a second press removes it.
  $("maskLayer").onclick = () => {
    const l = maskHost();
    if (!l) return;
    if (l.mask) { onMask = true; renderLayers(); return; }
    remember(T("hMask", "Add mask"));
    l.mask = makeMask(hostBox(l), !!selection);
    onMask = true;
    renderLayers();
    draw();
    msg(T("maskHint", "Painting on the mask now: the brush shows, the eraser hides. Tap the picture thumbnail to paint on it again."));
  };
  /** The active layer's mask tools: apply it into the pixels, invert it, or delete it. */
  function maskDo(what) {
    const l = maskHost();
    if (!l?.mask) return;
    if (what === "apply" && !l.canvas) return;
    if (what === "apply") {
      remember(T("hMaskApply", "Apply mask"));
      const c = shown(l);
      l.ctx.clearRect(0, 0, l.canvas.width, l.canvas.height);
      l.ctx.drawImage(c, 0, 0);
      delete l.mask;
    } else if (what === "invert") {
      remember(T("hMaskInvert", "Invert mask"));
      const g = l.mask.getContext("2d", { willReadFrequently: true });
      const d = g.getImageData(0, 0, l.mask.width, l.mask.height);
      for (let i = 3; i < d.data.length; i += 4) { d.data[i] = 255 - d.data[i]; d.data[i - 1] = d.data[i - 2] = d.data[i - 3] = 255; }
      g.putImageData(d, 0, 0);
    } else {
      remember(T("hMaskDelete", "Delete mask"));
      delete l.mask;
    }
    if (!l.mask) onMask = false;
    renderLayers();
    draw();
  }
  // ---------- layer groups (folders): collapse, opacity and blend for the whole group, a mask on the group, drag in and out ----------
  /** The Layers panel's row for a group: fold arrow, name, count, mask thumbnail, eye and the two move buttons. */
  function groupRow(g, count) {
    const row = document.createElement("div");
    row.className = `layer group${activeGroup === g.id ? " active" : ""}`;
    row.dataset.g = String(g.id);
    const mk = (text, title, on) => { const b = document.createElement("button"); b.textContent = text; if (title) { b.title = title; b.setAttribute("aria-label", title); } b.onclick = (e) => { e.stopPropagation(); on(); }; return b; };
    const fold = mk(g.collapsed ? "▸" : "▾", g.collapsed ? T("gOpen", "Open the group") : T("gClose", "Close the group"), () => { g.collapsed = !g.collapsed; renderLayers(); });
    fold.setAttribute("aria-expanded", String(!g.collapsed));
    const icon = document.createElement("span");
    icon.className = "gicon";
    icon.textContent = "▣";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = g.name;
    name.title = g.name;
    name.ondblclick = () => { const n = window.prompt(T("gGroup", "Group"), g.name); if (n) { g.name = n.slice(0, 80); renderLayers(); } };
    const chip = document.createElement("span");
    chip.className = "muted small gcount";
    chip.textContent = String(count);
    const grip = document.createElement("span");
    grip.className = "grip";
    grip.textContent = "⋮⋮";
    grip.title = T("gGripF", "Drag the folder");
    grip.onpointerdown = (e) => startRowDrag(e, { gid: g.id });
    grip.onclick = (e) => e.stopPropagation();
    const parts = [grip, fold, icon, name, chip];
    if (g.mask) {
      const mt = document.createElement("canvas");
      mt.width = 80;
      mt.height = 60;
      const c = mt.getContext("2d");
      c.fillStyle = "#000";
      c.fillRect(0, 0, 80, 60);
      c.drawImage(g.mask, 0, 0, 80, 60);
      mt.className = `mask${activeGroup === g.id && onMask ? " target" : ""}`;
      mt.title = T("maskThumb", "The mask: white shows, clear hides. Tap to paint on it");
      mt.onclick = (e) => { e.stopPropagation(); activeGroup = g.id; onMask = true; renderLayers(); };
      parts.push(mt);
    }
    parts.push(
      mk(g.visible ? "👁" : "–", T("gEye", "Show or hide the group"), () => { g.visible = !g.visible; renderLayers(); draw(); }),
      mk("▲", "", () => moveGroup(g, 1)),
      mk("▼", "", () => moveGroup(g, -1)),
    );
    row.append(...parts);
    row.onclick = () => { activeGroup = g.id; onMask = false; renderLayers(); };
    return row;
  }
  function moveGroup(g, dir) {
    const r = LG.moveBlock(doc.layers, doc.groups, g.id, dir);
    if (!r.moved) return;
    remember(T("gMove", "Move group"));
    const cur = active();
    doc.layers = r.layers;
    doc.groups = r.groups;
    doc.active = Math.max(0, doc.layers.indexOf(cur));
    renderLayers();
    draw();
  }
  /** Puts the layer at `from` where `target` says (the one move behind a drag, the "Move to" list and Group). */
  function dropRow(from, target) {
    const { to, gid } = target.kind === "none" ? LG.leavePlace(doc.layers, doc.groups, from) : LG.dropPlace(doc.layers, from, target, doc.groups);
    remember(T("gMove", "Move layer"));
    const r = LG.moveLayer(doc.layers, doc.groups, from, to, gid);
    doc.layers = r.layers;
    doc.groups = r.groups;
    doc.active = r.index;
    activeGroup = null;
    LG.revealLayer(doc.layers, doc.groups, doc.active);
    renderLayers();
    draw();
  }
  /** A folder's row dropped on another row: the folder moves with all that is in it (layer-groups.js dropGroup). */
  function dropGroupRow(gid, target) {
    const cur = active(), r = LG.dropGroup(doc.layers, doc.groups.map((g) => ({ ...g })), gid, target);
    if (!r.moved) return;
    remember(T("gMove", "Move group"));
    const parents = new Map(r.groups.map((g) => [g.id, g.parent]));
    // The group records stay the same objects (their masks and offsets); only who is inside whom changes.
    doc.groups = doc.groups.filter((g) => parents.has(g.id));
    for (const g of doc.groups) { const p = parents.get(g.id); if (p === undefined) delete g.parent; else g.parent = p; }
    doc.layers = r.layers;
    doc.active = Math.max(0, doc.layers.indexOf(cur));
    for (const id of LG.pathOf(doc.groups, gid).slice(0, -1)) groupById(id).collapsed = false;
    renderLayers();
    draw();
  }
  /** Dragging a row by its grip (`from`: a layer's place, or `{gid}` for a folder): over a layer row = above or below it (and into its group), over a group row = into that group. Touch, pen and mouse. */
  function startRowDrag(e, from) {
    if (!LG) return;
    e.preventDefault();
    e.stopPropagation();
    const box = $("layers"), handle = e.currentTarget;
    handle.setPointerCapture?.(e.pointerId);
    let target = null;
    const clear = () => box.querySelectorAll(".dropabove, .dropbelow, .dropin").forEach((el) => el.classList.remove("dropabove", "dropbelow", "dropin"));
    const track = (ev) => {
      clear();
      target = null;
      const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.(".layer");
      if (!el || !box.contains(el)) return;
      // A folder never drops on itself or on anything inside it.
      const own = typeof from === "object" ? from.gid : null;
      if (el.dataset.g) { const gid = Number(el.dataset.g); if (own !== null && LG.pathOf(doc.groups, gid).includes(own)) return; target = { kind: "group", gid }; el.classList.add("dropin"); return; }
      const idx = Number(el.dataset.i);
      if (idx === from || (own !== null && LG.pathOf(doc.groups, doc.layers[idx]?.gid).includes(own))) return;
      const r = el.getBoundingClientRect(), above = ev.clientY < r.top + r.height / 2;
      target = { kind: "layer", index: idx, above };
      el.classList.add(above ? "dropabove" : "dropbelow");
    };
    handle.onpointermove = track;
    handle.onpointerup = handle.onpointercancel = (ev) => {
      handle.onpointermove = handle.onpointerup = handle.onpointercancel = null;
      if (ev.type === "pointerup") track(ev);
      const t = target;
      clear();
      if (!t) return;
      if (typeof from === "object") dropGroupRow(from.gid, t); else dropRow(from, t);
    };
  }
  /** The "Move to group" list and the Group / Ungroup buttons follow what is picked (a layer, or a whole group). */
  function syncGroupControls() {
    const l = active(), grp = activeGrp();
    const sel = $("moveTo");
    sel.textContent = "";
    sel.append(new Option(T("gNone", "No group"), ""));
    for (const g of doc.groups) {
      if (grp && !LG.canNest(doc.groups, grp.id, g.id)) continue;
      sel.append(new Option(`${"– ".repeat(LG.pathOf(doc.groups, g.id).length - 1)}${g.name}`, String(g.id)));
    }
    const at = grp ? grp.parent : l?.gid;
    sel.value = at !== undefined ? String(at) : "";
    $("groupRow").hidden = !doc.groups.length;
    $("groupBtn").disabled = !l;
    $("ungroupBtn").disabled = !(grp || l?.gid !== undefined);
  }
  $("groupBtn").onclick = () => {
    if (!LG || !active()) return;
    remember(T("hGroup", "New group"));
    const grp = activeGrp(), cur = active(), name = `${T("gGroup", "Group")} ${doc.groups.length + 1}`;
    // A picked group goes inside a new one; a picked layer gets a new group where it is (inside its group, if it has one).
    const r = grp ? LG.wrapGroup(doc.layers, doc.groups, grp.id, name) : LG.groupLayers(doc.layers, doc.groups, [doc.active], name);
    if (!r.group) return msg(T("gDeep", "Groups cannot go deeper than this."), true);
    Object.assign(r.group, { x: 0, y: 0 });
    doc.layers = r.layers;
    doc.groups = r.groups;
    doc.active = doc.layers.indexOf(cur);
    activeGroup = r.group.id;
    renderLayers();
    draw();
    msg(T("gMade", "Group made. Drag a layer by its ⋮⋮ grip, or use \"Move to group\", to add more."));
  };
  $("ungroupBtn").onclick = () => {
    const g = activeGrp() ?? groupById(active()?.gid);
    if (!LG || !g) return;
    remember(T("hUngroup", "Ungroup"));
    const cur = active();
    const r = LG.ungroup(doc.layers, doc.groups, g.id);
    doc.layers = r.layers;
    doc.groups = r.groups;
    doc.active = Math.max(0, doc.layers.indexOf(cur));
    activeGroup = null;
    renderLayers();
    draw();
  };
  $("moveTo").onchange = () => {
    if (!LG || !active()) return;
    const v = $("moveTo").value, grp = activeGrp();
    if (!grp) return dropRow(doc.active, v === "" ? { kind: "none" } : { kind: "group", gid: Number(v) });
    const cur = active();
    remember(T("gMove", "Move group"));
    const r = LG.moveIntoGroup(doc.layers, doc.groups, grp.id, v === "" ? null : Number(v));
    doc.layers = r.layers;
    doc.groups = r.groups;
    doc.active = Math.max(0, doc.layers.indexOf(cur));
    for (const id of LG.pathOf(doc.groups, grp.id).slice(0, -1)) groupById(id).collapsed = false;
    renderLayers();
    draw();
  };
  // ---------- effect layers: the effect picker, the sliders of the picked effect layer ----------
  // Fields come from effects.js FX_PARAMS; every change is live (the picture under it is worked on at a smaller size while a big
  // picture's slider is dragged) and one history step per drag.
  const FX_LABEL = { unsharp: ["fxUnsharp", "Unsharp mask"], vignette: ["fxVignette", "Vignette"], grain: ["fxGrain", "Film grain"], lensblur: ["fxLens", "Lens blur (by mask)"], tiltshift: ["fxTilt", "Tilt-shift"], blur: ["fxBlur", "Gaussian blur"] };
  const FX_FIELD = { amount: ["fAmount", "Amount"], radius: ["fRadius", "Radius"], threshold: ["fThreshold", "Threshold"], size: ["fSize", "Size"], feather: ["fFeather", "Softness"], roundness: ["fRound", "Roundness"], colour: ["fColour", "Colour"], center: ["fCenter", "Position"], band: ["fBand", "Sharp band"], angle: ["fAngle", "Angle"] };
  const FX_NOTE = { lensblur: ["fxLensNote", "The layer's mask sets where it blurs: white = most blur, black = sharp. Add a mask with ◐ and paint it. With no mask everything blurs evenly."], tiltshift: ["fxTiltNote", "A sharp band across the picture; the rest blurs more the farther it is."], grain: ["fxGrainNote", "The same grain every time for one pattern; \"New pattern\" changes it."] };
  const fxLayer = () => (active()?.adj?.kind === "fx" ? active() : null);
  let fxDirty = false;
  /** Fills the "add an effect layer" list (also again when the words change language). */
  function buildFxKinds() {
    const sel = $("fxKind");
    if (!sel || !E) return;
    const keep = sel.value;
    sel.textContent = "";
    for (const k of E.FX_KINDS) sel.append(new Option(T(FX_LABEL[k][0], FX_LABEL[k][1]), k));
    if (keep) sel.value = keep;
  }
  $("fxAdd").onclick = () => {
    if (!E) return;
    const kind = $("fxKind").value;
    remember(T("hFx", "Effect layer"));
    const l = makeLayer(`✦ ${T(FX_LABEL[kind][0], FX_LABEL[kind][1])}`);
    l.adj = { kind: "fx", fx: E.defaultFx(kind) };
    addLayer(l);
    $("effectBox").hidden = false;
    renderEffectBox();
    msg(T("fxHint", "The sliders change this layer live. Hide, mask or clip it any time."));
  };
  /** The sliders of the picked effect layer (the box is shown only while one is picked). */
  function renderEffectBox() {
    const box = $("effectBox"), l = fxLayer();
    box.hidden = !l || !E;
    box.textContent = "";
    if (box.hidden) return;
    const touch = () => { if (!fxDirty) { remember(T("hFx", "Effect layer")); fxDirty = true; } fxLive = true; };
    const done = () => { fxDirty = false; fxLive = false; draw(); };
    const kind = document.createElement("select");
    kind.setAttribute("aria-label", T("fxKindL", "Effect"));
    for (const k of E.FX_KINDS) kind.append(new Option(T(FX_LABEL[k][0], FX_LABEL[k][1]), k));
    kind.value = l.adj.fx.kind;
    kind.onchange = () => {
      remember(T("hFx", "Effect layer"));
      l.adj.fx = E.defaultFx(kind.value);
      l.name = `✦ ${T(FX_LABEL[kind.value][0], FX_LABEL[kind.value][1])}`;
      renderLayers();
      draw();
    };
    box.append(kind);
    const grid = document.createElement("div");
    grid.className = "stylegrid fxgrid";
    for (const [key, min, max, step] of E.FX_PARAMS[l.adj.fx.kind]) {
      if (key === "seed") continue;
      const [tk, en] = FX_FIELD[key];
      const f = document.createElement("label");
      f.className = "sfield";
      const cap = document.createElement("span");
      cap.className = "muted small";
      const show = () => { cap.textContent = `${T(tk, en)} ${l.adj.fx[key]}`; };
      show();
      const r = document.createElement("input");
      r.type = "range";
      Object.assign(r, { min, max, step, value: l.adj.fx[key] });
      r.oninput = () => { touch(); l.adj.fx = { ...l.adj.fx, [key]: Number(r.value) }; show(); draw(); };
      r.onchange = done;
      f.append(cap, r);
      grid.append(f);
    }
    box.append(grid);
    const row = document.createElement("div");
    row.className = "row";
    if (l.adj.fx.kind === "grain") {
      const nb = document.createElement("button");
      nb.textContent = T("fxNewGrain", "New pattern");
      nb.onclick = () => { remember(T("hFx", "Effect layer")); l.adj.fx = { ...l.adj.fx, seed: 1 + Math.floor(Math.random() * 999) }; draw(); };
      row.append(nb);
    }
    const rs = document.createElement("button");
    rs.textContent = T("fxReset", "Reset");
    rs.onclick = () => { remember(T("hFx", "Effect layer")); l.adj.fx = E.defaultFx(l.adj.fx.kind); renderEffectBox(); draw(); };
    row.append(rs);
    box.append(row);
    const note = FX_NOTE[l.adj.fx.kind];
    if (note) {
      const n = document.createElement("div");
      n.className = "muted small";
      n.textContent = T(note[0], note[1]);
      box.append(n);
    }
  }
  $("maskApply").onclick = () => maskDo("apply");
  $("maskInvert").onclick = () => maskDo("invert");
  $("maskDelete").onclick = () => maskDo("delete");

  $("dupLayer").onclick = () => {
    const l = active();
    if (!l) return;
    remember(T("duplicate", "Duplicate layer"));
    const c = makeLayer(`${l.name} copy`, l.canvas.width, l.canvas.height);
    c.ctx.drawImage(l.canvas, 0, 0);
    Object.assign(c, { opacity: l.opacity, blend: l.blend, x: l.x, y: l.y, ...(l.adj ? { adj: structuredClone(l.adj) } : {}), ...(l.gid !== undefined ? { gid: l.gid } : {}), ...(l.mask ? { mask: copyCanvas(l.mask) } : {}), ...(l.styles ? { styles: structuredClone(l.styles) } : {}), ...(l.clip ? { clip: true } : {}) });
    addLayer(c);
  };
  // ---------- layer styles panel: drop shadow, glow, stroke, colour overlay, per layer, non-destructive ----------
  // Fields per style: [key, label key, English label, min, max, step]. Every change keeps one history step per drag.
  const STYLE_FIELDS = {
    shadow: [["opacity", "sOpacity", "Opacity", 0, 100, 1], ["angle", "sAngle", "Angle", -180, 180, 1], ["distance", "sDistance", "Distance", 0, 100, 1], ["blur", "sBlur", "Blur", 0, 100, 1], ["spread", "sSpread", "Spread %", 0, 100, 1]],
    glow: [["opacity", "sOpacity", "Opacity", 0, 100, 1], ["size", "sSize", "Size", 0, 100, 1]],
    stroke: [["opacity", "sOpacity", "Opacity", 0, 100, 1], ["size", "sSize", "Size", 1, 60, 1]],
    overlay: [["opacity", "sOpacity", "Opacity", 0, 100, 1]],
    inner: [["opacity", "sOpacity", "Opacity", 0, 100, 1], ["angle", "sAngle", "Angle", -180, 180, 1], ["distance", "sDistance", "Distance", 0, 100, 1], ["blur", "sBlur", "Blur", 0, 100, 1]],
    bevel: [["opacity", "sOpacity", "Opacity", 0, 100, 1], ["size", "sSize", "Size", 1, 60, 1], ["soften", "sSoften", "Soften", 0, 16, 1], ["angle", "sAngle", "Angle", -180, 180, 1], ["altitude", "sAltitude", "Altitude", 0, 90, 1]],
  };
  const STYLE_LABEL = { shadow: ["sShadow", "Drop shadow"], glow: ["sGlow", "Outer glow"], stroke: ["sStroke", "Stroke"], overlay: ["sOverlay", "Colour overlay"], inner: ["sInner", "Inner shadow"], bevel: ["sBevel", "Bevel and emboss"] };
  let styleDirty = false; // one history step per drag, not one per tick
  function renderStyleBox() {
    const box = $("styleBox");
    if (box.hidden) return;
    box.textContent = "";
    const l = active();
    if (!l || l.adj || !LS) { const p = document.createElement("div"); p.className = "muted small"; p.textContent = T("sAdj", "An adjustment layer has no styles."); box.append(p); return; }
    const preset = document.createElement("select");
    preset.setAttribute("aria-label", T("sPreset", "Ready-made style"));
    preset.append(new Option(T("sPreset", "Ready-made style"), ""));
    for (const [v, tk, en] of [["soft", "sPreSoft", "Soft shadow"], ["sticker", "sPreSticker", "Sticker"], ["neon", "sPreNeon", "Neon glow"], ["pressed", "sPrePressed", "Pressed in"]]) preset.append(new Option(T(tk, en), v));
    preset.onchange = () => {
      const styles = LS.stylePreset(preset.value);
      if (!styles) return;
      styleDirty = false;
      remember(T("styleH", "Layer styles"));
      l.styles = styles;
      renderStyleBox();
      draw();
    };
    box.append(preset);
    const touch = () => { if (!styleDirty) { remember(T("styleH", "Layer styles")); styleDirty = true; } };
    for (const kind of LS.STYLE_KINDS) {
      const st = l.styles?.[kind];
      const sec = document.createElement("div");
      sec.className = "stylesec";
      const head = document.createElement("label");
      head.className = "row stylehead";
      const on = document.createElement("input");
      on.type = "checkbox";
      on.checked = !!st?.on;
      on.onchange = () => {
        styleDirty = false;
        remember(T("styleH", "Layer styles"));
        l.styles = { ...(l.styles ?? {}) };
        if (on.checked) l.styles[kind] = LS.defaultStyle(kind); else delete l.styles[kind];
        if (!LS.hasStyles(l.styles)) delete l.styles;
        renderStyleBox();
        draw();
      };
      const title = document.createElement("span");
      title.textContent = T(STYLE_LABEL[kind][0], STYLE_LABEL[kind][1]);
      head.append(on, title);
      sec.append(head);
      if (st?.on) {
        const grid = document.createElement("div");
        grid.className = "stylegrid";
        const colour = document.createElement("input");
        colour.type = "color";
        colour.value = st.color;
        colour.setAttribute("aria-label", T("sColour", "Colour"));
        colour.oninput = () => { touch(); st.color = colour.value; draw(); };
        colour.onchange = () => { styleDirty = false; };
        grid.append(colour);
        if (kind === "bevel") {
          colour.setAttribute("aria-label", T("sHighlight", "Highlight colour"));
          const shade = document.createElement("input");
          shade.type = "color";
          shade.value = st.shade;
          shade.setAttribute("aria-label", T("sShade", "Shadow colour"));
          shade.oninput = () => { touch(); st.shade = shade.value; draw(); };
          shade.onchange = () => { styleDirty = false; };
          const dir = document.createElement("select");
          for (const [v, tk, en] of [["up", "sUp", "Raised"], ["down", "sDown", "Sunken"]]) dir.append(new Option(T(tk, en), v));
          dir.value = st.direction;
          dir.setAttribute("aria-label", T("sDirection", "Direction"));
          dir.onchange = () => { remember(T("styleH", "Layer styles")); st.direction = dir.value; draw(); };
          const where = document.createElement("select");
          for (const [v, tk, en] of [["inner", "sBevIn", "Inside the edge"], ["outer", "sBevOut", "Outside the edge"]]) where.append(new Option(T(tk, en), v));
          where.value = st.style;
          where.setAttribute("aria-label", T("sBevWhere", "Where the bevel lies"));
          where.onchange = () => { remember(T("styleH", "Layer styles")); st.style = where.value; draw(); };
          grid.append(shade, dir, where);
        }
        for (const [key, tk, en, min, max, step] of STYLE_FIELDS[kind]) {
          const f = document.createElement("label");
          f.className = "sfield";
          const cap = document.createElement("span");
          cap.className = "muted small";
          cap.textContent = `${T(tk, en)} ${st[key]}`;
          const r = document.createElement("input");
          r.type = "range";
          Object.assign(r, { min, max, step, value: st[key] });
          r.oninput = () => { touch(); st[key] = Number(r.value); cap.textContent = `${T(tk, en)} ${st[key]}`; draw(); };
          r.onchange = () => { styleDirty = false; };
          f.append(cap, r);
          grid.append(f);
        }
        if (kind === "stroke") {
          const pos = document.createElement("select");
          for (const [v, tk, en] of [["outside", "sOutside", "Outside"], ["inside", "sInside", "Inside"], ["center", "sCenter", "Center"]]) pos.append(new Option(T(tk, en), v));
          pos.value = st.position;
          pos.setAttribute("aria-label", T("sPos", "Position"));
          pos.onchange = () => { remember(T("styleH", "Layer styles")); st.position = pos.value; draw(); };
          grid.append(pos);
        }
        sec.append(grid);
      }
      box.append(sec);
    }
    const hint = document.createElement("div");
    hint.className = "muted small";
    hint.textContent = T("sHint", "Styles never change the layer's pixels; switch them off and the layer is as it was.");
    box.append(hint);
  }
  $("fxBtn").onclick = () => { const b = $("styleBox"); b.hidden = !b.hidden; renderStyleBox(); };
  $("mergeDown").onclick = () => {
    const i = doc.active;
    if (i < 1) return;
    if (doc.layers[i].adj) return msg(T("adjMerge", "An adjustment layer stays a layer. Flatten the picture to bake it in."), true);
    if (doc.layers[i].gid !== doc.layers[i - 1].gid) return msg(T("gMerge", "These two layers are not in the same group. Move one into the other's group first."), true);
    remember(T("mergeDown", "Merge down"));
    const top = doc.layers[i], below = doc.layers[i - 1];
    below.ctx.save();
    below.ctx.globalAlpha = top.opacity;
    below.ctx.globalCompositeOperation = top.blend;
    const st = top.clip ? { canvas: clippedBitmap(top, doc.layers[LG ? LG.clipBaseIn(doc.layers, i) : A.clipBase(doc.layers, i)]), x: 0, y: 0 } : rendered(top);
    if (st) below.ctx.drawImage(st.canvas, st.x - below.x, st.y - below.y);
    else below.ctx.drawImage(shown(top), top.x - below.x, top.y - below.y);
    below.ctx.restore();
    doc.layers.splice(i, 1);
    doc.active = i - 1;
    renderLayers();
    draw();
  };
  $("blend").onchange = () => { const l = propsTarget(); if (l) { remember(T("hLayerProps", "Layer properties")); l.blend = $("blend").value; draw(); } };
  $("layerOpacity").oninput = () => { const l = propsTarget(); if (l) { l.opacity = +$("layerOpacity").value / 100; draw(); } };
  $("layerOpacity").onpointerdown = () => remember(T("hLayerProps", "Layer properties"));

  // ---------- selection buttons ----------
  $("selAll").onclick = () => { const p = new Path2D(); p.rect(0, 0, doc.w, doc.h); selection = { path: p, inverted: false }; draw(); };
  $("selNone").onclick = () => { selection = null; draw(); };
  $("selInvert").onclick = () => { if (selection) { selection.inverted = !selection.inverted; draw(); } };
  $("selClear").onclick = clearSelection;
  $("selToAi").onclick = () => { setPersona("ai"); $("prompt").focus(); };
  $("delLayer").onclick = () => {
    const grp = activeGrp();
    if (grp) { // the picked group goes with its layers (at least one layer must stay)
      if (LG.membersOf(doc.layers, grp.id, doc.groups).length === doc.layers.length) return msg(T("gLast", "A picture needs at least one layer outside this group."), true);
      remember(T("gDelete", "Delete group"));
      const left = LG.removeGroup(doc.layers, doc.groups, grp.id);
      doc.layers = left.layers;
      doc.groups = left.groups;
      activeGroup = null;
      doc.active = Math.min(doc.active, doc.layers.length - 1);
      renderLayers();
      draw();
      return;
    }
    if (doc.layers.length < 2) return;
    remember(T("deleteLayer", "Delete layer"));
    doc.layers.splice(doc.active, 1);
    doc.active = Math.min(doc.active, doc.layers.length - 1);
    renderLayers();
    draw();
  };
  function clearSelection() {
    const l = active();
    if (!l) return;
    remember(T("hClear", "Clear"));
    l.ctx.save();
    if (selection) {
      clipToSelection(l.ctx, l);
      l.ctx.clearRect(-1e5, -1e5, 2e5, 2e5);
    } else l.ctx.clearRect(0, 0, l.canvas.width, l.canvas.height);
    l.ctx.restore();
    renderLayers();
    draw();
  }

  // ---------- filters ----------
  function sharpen(ctx, w, h, amount) {
    const src = ctx.getImageData(0, 0, w, h);
    const out = ctx.createImageData(w, h);
    const s = src.data, o = out.data, k = amount;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v = (dx, dy) => s[((Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))) * 4) + c];
        o[i + c] = v(0, 0) * (1 + 4 * k) - k * (v(1, 0) + v(-1, 0) + v(0, 1) + v(0, -1));
      }
      o[i + 3] = s[i + 3];
    }
    ctx.putImageData(out, 0, 0);
  }
  // ---------- adjustment layers: a setting that stays editable, not pixels ----------
  // Colour range chips (Photoshop's Hue/Saturation "Master / Reds / …"): shown for hue, saturation and brightness only;
  // "All" is the whole picture. The chosen chip goes with Apply and with a new adjustment layer, and edits the active one.
  const rangeKind = () => (A?.RANGE_KINDS ?? ["brightness", "saturate", "hue-rotate"]).includes($("filter").value);
  const pickedRange = () => (rangeKind() && $("ranges").querySelector("button.on")?.dataset.range) || "";
  const rangeLabel = (r) => $("ranges").querySelector(`[data-range="${r}"]`)?.getAttribute("aria-label") || "";
  function showRange(r) {
    $("ranges").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.range === (r || "")));
  }
  $("filter").addEventListener("change", () => {
    $("ranges").hidden = !rangeKind();
    showCurve();
    refreshDenoisePreview();
  });
  $("ranges").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-range]");
    if (!b) return;
    showRange(b.dataset.range);
    const l = active();
    if (!l?.adj || !A?.RANGE_KINDS.includes(l.adj.kind)) return;
    if (b.dataset.range) l.adj.range = b.dataset.range;
    else delete l.adj.range;
    l.name = adjName();
    renderLayers();
    draw();
  });
  const adjName = () => `◑ ${$("filter").selectedOptions[0].textContent}${pickedRange() ? ` · ${rangeLabel(pickedRange())}` : ""}`;
  $("addAdj").onclick = () => {
    const adj = A?.makeAdj($("filter").value, +$("amount").value, pickedRange(), curveSet.rgb, curveSet);
    if (!adj) return msg(T("adjNo", "This one can only be applied, not kept as a layer."), true);
    remember(T("hAdj", "Adjustment layer"));
    const l = makeLayer(adjName());
    l.adj = adj;
    addLayer(l);
    msg(T("adjHint", "The slider changes this layer. Hide or mask it any time."));
  };
  // The slider edits the active adjustment layer live; the layer's settings come back into the controls when it is picked.
  $("amount").addEventListener("input", () => {
    if (isDenoise()) refreshDenoisePreview();
    const l = active();
    if (!l?.adj || l.adj.amount === undefined) {
      drawCurve();
      return;
    }
    l.adj.amount = +$("amount").value;
    drawCurve();
    draw();
  });
  $("adjClip").onchange = () => {
    const l = active();
    if (!l?.adj) return;
    remember(T("hAdjClip", "Clip adjustment to the layer below"));
    if ($("adjClip").checked) l.adj.clip = true; else delete l.adj.clip;
    renderLayers();
    draw();
  };
  /** Photoshop's Create Clipping Mask (Alt+Ctrl+G) for a picture layer: it shows only where the layer under it has picture. */
  function toggleLayerClip() {
    const l = active();
    if (!l || l.adj || !canClipAt(doc.active)) return;
    remember(T("hLayerClip", "Clip to the layer below"));
    if (l.clip) delete l.clip; else l.clip = true;
    renderLayers();
    draw();
  }
  $("layerClip").onchange = toggleLayerClip;
  function syncAdjControls() {
    const l = active();
    $("layerClip").disabled = !l || !!l.adj || !canClipAt(doc.active);
    $("layerClip").checked = !!l?.clip;
    // "Clip to the layer below" is for an adjustment layer that has a layer under it.
    $("adjClip").disabled = !l?.adj || !canClipAt(doc.active);
    $("adjClip").checked = !!l?.adj?.clip;
    if (!l?.adj || l.adj.amount === undefined) return;
    $("filter").value = l.adj.kind;
    $("amount").value = l.adj.amount;
    $("ranges").hidden = !rangeKind();
    showRange(l.adj.range);
    showCurve();
  }

  // Free-drawn curve (Photoshop's / Affinity's Curves): points on a square box, input tone across, output tone up.
  // It edits the active curves adjustment layer, or else the points that Apply and "As adjustment layer" use.
  // With no points anywhere the box shows the slider's S-curve; the first tap starts a point curve from the straight line.
  // The chips above the box pick the channel being drawn: RGB (all three) or red, green or blue alone.
  const curveSet = { rgb: null, r: null, g: null, b: null };
  let curveCh = "rgb";
  let curveDrag = -1;
  const CURVE_INK = { r: "#e5484d", g: "#46a758", b: "#3e63dd" };
  const curveLayer = () => (active()?.adj?.kind === "curves" ? active() : null);
  /** The points of one channel ("rgb", "r", "g" or "b") on the active curves layer, or else of the controls. */
  function curvePoints(ch = curveCh) {
    const l = curveLayer();
    if (!l) return curveSet[ch] || null;
    return (ch === "rgb" ? l.adj.points : l.adj.channels?.[ch]) || null;
  }
  function setCurvePoints(pts) {
    // Kept while drawing even when straight, so a dragged point never vanishes; makeAdj drops a straight curve.
    const clean = pts ? A.cleanCurve(pts) : null;
    const l = curveLayer();
    if (l && curveCh === "rgb") {
      if (clean) l.adj.points = clean;
      else delete l.adj.points;
    } else if (l) {
      const ch = { ...l.adj.channels };
      if (clean) ch[curveCh] = clean;
      else delete ch[curveCh];
      if (Object.keys(ch).length) l.adj.channels = ch;
      else delete l.adj.channels;
    } else curveSet[curveCh] = clean;
    if (l) draw();
    drawCurve();
  }
  function showCurve() {
    $("curveBox").hidden = !A || $("filter").value !== "curves";
    $("curveChans").querySelectorAll("button[data-ch]").forEach((b) => {
      b.classList.toggle("on", b.dataset.ch === curveCh);
      b.classList.toggle("has", !!curvePoints(b.dataset.ch));
    });
    drawCurve();
  }
  $("curveChans").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-ch]");
    if (!b) return;
    curveCh = b.dataset.ch;
    showCurve();
  });
  function drawCurve() {
    const c = $("curve");
    if (!A || $("curveBox").hidden) return;
    const css = c.clientWidth || 240;
    const px = Math.round(css * devicePixelRatio);
    if (c.width !== px) c.width = c.height = px;
    const g = c.getContext("2d");
    const s = px / 255;
    const st = getComputedStyle(document.documentElement);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = st.getPropertyValue("--well").trim() || "#141518";
    g.fillRect(0, 0, px, px);
    g.strokeStyle = st.getPropertyValue("--line").trim() || "#3a3c42";
    g.lineWidth = 1;
    g.beginPath();
    for (let i = 1; i < 4; i++) {
      g.moveTo((i * px) / 4, 0); g.lineTo((i * px) / 4, px);
      g.moveTo(0, (i * px) / 4); g.lineTo(px, (i * px) / 4);
    }
    g.moveTo(0, px); g.lineTo(px, 0);
    g.stroke();
    const pts = curvePoints();
    const l = curveLayer();
    // The RGB curve with no points is the slider's S-curve, or the straight line once a colour has its own curve.
    const others = l ? l.adj.channels : curveSet;
    const lut = pts || curveCh !== "rgb" ? A.curvePointsLut(pts) : A.adjToneLut({ kind: "curves", amount: l ? l.adj.amount : +$("amount").value, channels: others });
    // The other colours' curves, faint, so the whole setting can be seen while one is drawn.
    g.lineWidth = 1 * devicePixelRatio;
    g.globalAlpha = 0.45;
    for (const c of A.CURVE_CHANNELS) {
      const own = c !== curveCh && curvePoints(c);
      if (!own) continue;
      const ol = A.curvePointsLut(own);
      g.strokeStyle = CURVE_INK[c];
      g.beginPath();
      for (let x = 0; x < 256; x++) g[x ? "lineTo" : "moveTo"](x * s, px - ol[x] * s);
      g.stroke();
    }
    g.globalAlpha = 1;
    g.strokeStyle = CURVE_INK[curveCh] || st.getPropertyValue("--accent").trim() || "#4ea1ff";
    g.lineWidth = 2 * devicePixelRatio;
    g.beginPath();
    for (let x = 0; x < 256; x++) g[x ? "lineTo" : "moveTo"](x * s, px - lut[x] * s);
    g.stroke();
    g.fillStyle = st.getPropertyValue("--text").trim() || "#e6e7ea";
    for (const [x, y] of pts || []) {
      g.beginPath();
      g.arc(x * s, px - y * s, 5 * devicePixelRatio, 0, Math.PI * 2);
      g.fill();
    }
  }
  /** A pointer on the box as curve values (0-255 both ways; may lie outside when dragged out). */
  function curveAt(e) {
    const r = $("curve").getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 255, (1 - (e.clientY - r.top) / r.height) * 255, r.width];
  }
  $("curve").addEventListener("pointerdown", (e) => {
    if (!A) return;
    const [x, y, w] = curveAt(e);
    const pts = (curvePoints() || [[0, 0], [255, 255]]).map((p) => [...p]);
    const near = 14 * (255 / w);
    let i = pts.findIndex(([px, py]) => Math.hypot(px - x, py - y) <= near);
    if (i < 0) {
      const nx = Math.round(Math.min(255, Math.max(0, x)));
      const ny = Math.round(Math.min(255, Math.max(0, y)));
      i = pts.findIndex(([px]) => px === nx);
      if (i >= 0) pts[i][1] = ny;
      else {
        if (pts.length >= A.CURVE_MAX_POINTS) return msg(T("curveFull", "A curve keeps up to 16 points."), true);
        pts.push([nx, ny]);
        pts.sort((a, b) => a[0] - b[0]);
        i = pts.findIndex(([px]) => px === nx);
      }
    }
    if (curveLayer()) remember(T("hCurve", "Curve point"));
    curveDrag = i;
    $("curve").setPointerCapture(e.pointerId);
    setCurvePoints(pts);
  });
  $("curve").addEventListener("pointermove", (e) => {
    if (curveDrag < 0) return;
    const pts = (curvePoints() || [[0, 0], [255, 255]]).map((p) => [...p]);
    const p = pts[curveDrag];
    if (!p) return;
    const [x, y] = curveAt(e);
    // A middle point dragged well out of the box goes away (as in Photoshop); the end points stay inside.
    const middle = curveDrag > 0 && curveDrag < pts.length - 1;
    if (middle && (y < -40 || y > 295 || x < -40 || x > 295)) {
      pts.splice(curveDrag, 1);
      curveDrag = -1;
      return setCurvePoints(pts);
    }
    // A point stays between its neighbours, so the order (and the curve's direction) never jumps.
    const lo = curveDrag > 0 ? pts[curveDrag - 1][0] + 1 : 0;
    const hi = curveDrag < pts.length - 1 ? pts[curveDrag + 1][0] - 1 : 255;
    p[0] = Math.round(Math.min(hi, Math.max(lo, x)));
    p[1] = Math.round(Math.min(255, Math.max(0, y)));
    setCurvePoints(pts);
  });
  const curveUp = () => (curveDrag = -1);
  $("curve").addEventListener("pointerup", curveUp);
  $("curve").addEventListener("pointercancel", curveUp);
  $("curve").addEventListener("dblclick", (e) => {
    const pts = curvePoints();
    if (!pts) return;
    const [x, y, w] = curveAt(e);
    const i = pts.findIndex(([px, py], k) => k > 0 && k < pts.length - 1 && Math.hypot(px - x, py - y) <= 14 * (255 / w));
    if (i > 0) setCurvePoints(pts.filter((_, k) => k !== i));
  });
  $("curveReset").onclick = () => {
    if (curveLayer()) remember(T("hCurve", "Curve point"));
    setCurvePoints(null);
  };
  var onLayersShown = null;
  let R = null; // restore.js: denoise and auto-straighten, loaded the first time one is used
  let RUN = null; // restore-run.js: the denoise worker and its preview, loaded the first time one is used
  let denoiseRun = null; // the denoise running now ({ cancel }), or null
  let previewRun = null, previewTimer = 0, previewSeq = 0;
  const isDenoise = () => $("filter").value === "denoise-median" || $("filter").value === "denoise-bilateral";
  /** The texture mode of the denoise panel (texture-denoise.js): the kind and options the worker is given. */
  const textureOn = () => $("dnTexture").checked;
  const denoiseKind = () => (textureOn() ? "denoise-texture" : $("filter").value);
  const denoiseOpt = () => (textureOn() ? { map: $("dnMap").value, tileable: $("dnTile").checked } : undefined);
  /** The switch's text state ("On" / "Off (default)", never colour alone) and the map picker that goes with it. */
  function syncTextureUi() {
    $("dnTexBox").hidden = !textureOn();
    $("dnTextureState").textContent = textureOn() ? T("dnOn", "On") : T("dnOff", "Off (default)");
  }
  $("dnTexture").onchange = () => { syncTextureUi(); refreshDenoisePreview(); };
  $("dnMap").onchange = $("dnTile").onchange = () => refreshDenoisePreview();
  /** While a denoise runs: Apply and the slider rest, the progress bar and Cancel show. */
  function setDenoiseBusy(on) {
    $("applyFilter").disabled = on;
    $("addAdj").disabled = on;
    $("dnProg").hidden = !on;
    $("dnCancel").hidden = !on;
    $("dnProg").value = 0;
  }
  $("dnCancel").onclick = () => denoiseRun?.cancel();
  onLayersShown = () => { if (isDenoise()) refreshDenoisePreview(); };
  /** Shows (or hides) the live before/after piece for the picked denoise; a newer request cancels the older one. */
  function refreshDenoisePreview() {
    clearTimeout(previewTimer);
    const on = isDenoise();
    $("dnBox").hidden = !on;
    previewRun?.cancel();
    previewRun = null;
    const l = active();
    if (!on || !l || l.adj) return;
    previewTimer = setTimeout(async () => {
      const mine = ++previewSeq;
      try {
        RUN ||= await import("./restore-run.js");
        if (mine !== previewSeq) return;
        previewRun = RUN.startPreview({ kind: denoiseKind(), canvas: l.canvas, amount: +$("amount").value, opt: denoiseOpt() });
        const { before, after } = await previewRun.promise;
        if (mine !== previewSeq) return;
        for (const [id, img] of [["dnBefore", before], ["dnAfter", after]]) {
          const c = $(id);
          c.width = img.width;
          c.height = img.height;
          c.getContext("2d").putImageData(img, 0, 0);
        }
      } catch { /* cancelled by a newer request, or no readable pixels: the old piece stays */ }
    }, 250);
  }
  $("applyFilter").onclick = async () => {
    const l = active();
    if (!l) return;
    if (l.adj) return msg(T("adjOnAdj", "This layer is an adjustment; use the slider."), true);
    remember(`${T("hFilter", "Filter")}: ${$("filter").selectedOptions[0].textContent}`);
    delete l.text;
    const f = $("filter").value;
    const a = +$("amount").value;
    const range = pickedRange();
    const tmp = document.createElement("canvas");
    tmp.width = l.canvas.width;
    tmp.height = l.canvas.height;
    const t = tmp.getContext("2d", { willReadFrequently: true });
    if (f === "sharpen") {
      t.drawImage(l.canvas, 0, 0);
      sharpen(t, tmp.width, tmp.height, a / 200);
    } else if (A?.TONE_KINDS.includes(f)) {
      t.drawImage(l.canvas, 0, 0);
      const d = t.getImageData(0, 0, tmp.width, tmp.height);
      A.applyLut(d.data, A.adjToneLuts({ kind: f, amount: a, points: curveSet.rgb, channels: curveSet }));
      t.putImageData(d, 0, 0);
    } else if (A?.AUTO_KINDS.includes(f)) {
      // Worked out from this layer's own pixels (no model); the slider is the strength, 100 = the full fix.
      t.drawImage(l.canvas, 0, 0);
      const d = t.getImageData(0, 0, tmp.width, tmp.height);
      A.applyLut(d.data, A.autoLuts(d.data, f, a));
      t.putImageData(d, 0, 0);
    } else if (f === "denoise-median" || f === "denoise-bilateral") {
      // Denoise runs in a Web Worker band by band (restore-run.js): the page stays alive, progress shows, Cancel works.
      if (denoiseRun) return;
      const layer = l, w0 = tmp.width, h0 = tmp.height;
      t.drawImage(l.canvas, 0, 0);
      const d = t.getImageData(0, 0, w0, h0);
      R ||= await import("./restore.js");
      RUN ||= await import("./restore-run.js");
      setDenoiseBusy(true);
      msg(T("dnProgress", "Working… {pct}%").replace("{pct}", "0"));
      denoiseRun = RUN.startDenoise({ kind: denoiseKind(), opt: denoiseOpt(), data: d.data, w: w0, h: h0, amount: a, onProgress: (p) => {
        $("dnProg").value = p;
        msg(T("dnProgress", "Working… {pct}%").replace("{pct}", String(Math.round(p * 100))));
      } });
      let bytes;
      try {
        bytes = await denoiseRun.promise;
      } catch (err) {
        denoiseRun = null;
        setDenoiseBusy(false);
        return msg(err?.name === "AbortError" ? T("dnStopped", "Cancelled; the picture was not changed.") : T("dnFail", "Noise reduction failed; the picture was not changed."), err?.name !== "AbortError");
      }
      denoiseRun = null;
      setDenoiseBusy(false);
      // The layer may have been removed or resized while the worker ran: do not write onto something else.
      if (!doc.layers.includes(layer) || layer.canvas.width !== w0 || layer.canvas.height !== h0) return msg(T("dnGone", "The layer changed while working; the result was dropped."), true);
      d.data.set(bytes);
      t.putImageData(d, 0, 0);
      msg(T("reDone", "Noise reduction applied."));
    } else if (RESTORE_KINDS.includes(f)) {
      // Auto-straighten (restore.js, no model). Heavy on a big picture: say so and let the page paint first.
      msg(T("reWork", "Working…"));
      await new Promise((ok) => setTimeout(ok, 30));
      R ||= await import("./restore.js");
      t.drawImage(l.canvas, 0, 0);
      const d = t.getImageData(0, 0, tmp.width, tmp.height);
      // The slider is the strength of the correction (100 = fully straight); nothing clear found = no change.
      const { deg } = R.detectSkew(d.data, tmp.width, tmp.height);
      if (deg === 0) return msg(T("stNone", "No clear lines to straighten; the picture was not changed."));
      d.data.set(R.rotateStraight(d.data, tmp.width, tmp.height, deg * Math.min(2, a / 100)));
      msg(T("stDone", "Straightened by {deg}°.").replace("{deg}", (deg * Math.min(2, a / 100)).toFixed(1)));
      t.putImageData(d, 0, 0);
    } else if (A?.COLOR_KINDS.includes(f)) {
      t.drawImage(l.canvas, 0, 0);
      const d = t.getImageData(0, 0, tmp.width, tmp.height);
      A.colorPixels(d.data, f, a);
      t.putImageData(d, 0, 0);
    } else if (range && A) {
      t.drawImage(l.canvas, 0, 0);
      const d = t.getImageData(0, 0, tmp.width, tmp.height);
      A.rangePixels(d.data, f, range, a);
      t.putImageData(d, 0, 0);
    } else {
      const css = { brightness: `brightness(${a}%)`, contrast: `contrast(${a}%)`, saturate: `saturate(${a}%)`, "hue-rotate": `hue-rotate(${Math.round(a * 1.8)}deg)`, blur: `blur(${(a / 20).toFixed(1)}px)`, grayscale: `grayscale(${Math.min(100, a)}%)`, sepia: `sepia(${Math.min(100, a)}%)`, invert: `invert(${Math.min(100, a)}%)` }[f];
      t.filter = css;
      t.drawImage(l.canvas, 0, 0);
    }
    l.ctx.save();
    clipToSelection(l.ctx, l);
    l.ctx.clearRect(-1e5, -1e5, 2e5, 2e5);
    l.ctx.drawImage(tmp, 0, 0);
    l.ctx.restore();
    renderLayers();
    draw();
  };

  // ---------- files ----------
  /** An adjustment layer's effect on `base` (a canvas of what is under it): a new canvas, cut by the layer's mask. */
  function adjusted(l, base, nodes = [], at = 0) {
    const out = document.createElement("canvas");
    out.width = base.width;
    out.height = base.height;
    const g = out.getContext("2d", { willReadFrequently: true });
    if (l.adj.kind === "fx") {
      // Live effects (effects.js): the effect is worked out once for these settings and what is under it, then kept.
      const fxc = fxCanvas(l, base, nodes, at);
      if (fxc) g.drawImage(fxc, 0, 0); else g.drawImage(base, 0, 0);
    } else if (l.adj.kind === "levels" || A.TONE_KINDS.includes(l.adj.kind)) {
      // Lookup tables: on the graphics card (WebGL2) when it can, else the same tables over the canvas bytes.
      const lut = l.adj.kind === "levels" ? A.levelsLut(l.adj.black, l.adj.white, l.adj.gamma) : A.adjToneLuts(l.adj);
      const gpu = GL?.apply(base, lut);
      if (gpu) g.drawImage(gpu, 0, 0);
      else {
        g.drawImage(base, 0, 0);
        const d = g.getImageData(0, 0, out.width, out.height);
        A.applyLut(d.data, lut);
        g.putImageData(d, 0, 0);
      }
    } else if (A.COLOR_KINDS.includes(l.adj.kind)) {
      const gpu = GL?.applyColor(base, l.adj.kind, l.adj.amount);
      if (gpu) g.drawImage(gpu, 0, 0);
      else {
        g.drawImage(base, 0, 0);
        const d = g.getImageData(0, 0, out.width, out.height);
        A.colorPixels(d.data, l.adj.kind, l.adj.amount);
        g.putImageData(d, 0, 0);
      }
    } else if (A.adjRange(l.adj)) {
      g.drawImage(base, 0, 0);
      const d = g.getImageData(0, 0, out.width, out.height);
      A.rangePixels(d.data, l.adj.kind, l.adj.range, l.adj.amount);
      g.putImageData(d, 0, 0);
    } else {
      const gpu = GL?.applyMatrix(base, A.adjMatrix(l.adj));
      if (gpu) g.drawImage(gpu, 0, 0);
      else {
        g.filter = A.adjFilter(l.adj) || "none";
        g.drawImage(base, 0, 0);
        g.filter = "none";
      }
    }
    // (A lens blur uses the mask as its strength map, so it is not cut by it a second time.)
    if (l.mask && !(l.adj.kind === "fx" && E?.MASK_AS_MAP.includes(l.adj.fx.kind))) {
      g.globalCompositeOperation = "destination-in";
      g.drawImage(l.mask, 0, 0);
    }
    return out;
  }
  // ---------- live effects: unsharp mask, vignette, film grain, lens blur, tilt-shift (effects.js), as effect layers ----------
  let fxLive = false; // a slider is being dragged: big pictures are worked on at a smaller size until it is let go
  const fxCache = new WeakMap();
  const FX_PREVIEW_PIXELS = 1.5e6;
  /** The picture under an effect layer with the effect on, as a canvas (cached while nothing it depends on changes), or null while effects.js loads. */
  function fxCanvas(l, base, nodes, at) {
    if (!E) return null;
    const px = base.width * base.height;
    const k = fxLive && px > FX_PREVIEW_PIXELS ? Math.sqrt(FX_PREVIEW_PIXELS / px) : 1;
    const under = nodes.slice(0, at).map((n) => `${n.visible ? 1 : 0}${n.opacity}${n.blend}${n.x},${n.y}${n.clip ? 1 : 0}${n.adj ? JSON.stringify(n.adj) : ""}`).join(";");
    const key = `${styleStamp}|${k}|${JSON.stringify(l.adj.fx)}|${l.mask ? 1 : 0}|${base.width}x${base.height}|${under}`;
    const hit = fxCache.get(l);
    if (hit?.key === key) return hit.canvas;
    const w = Math.max(1, Math.round(base.width * k)), h = Math.max(1, Math.round(base.height * k));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(base, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h);
    let map;
    if (l.mask && E.MASK_AS_MAP.includes(l.adj.fx.kind)) {
      const m = document.createElement("canvas");
      m.width = w;
      m.height = h;
      const mg = m.getContext("2d", { willReadFrequently: true });
      mg.drawImage(l.mask, 0, 0, w, h);
      const md = mg.getImageData(0, 0, w, h).data;
      map = new Uint8Array(w * h);
      for (let i = 0; i < map.length; i++) map[i] = md[i * 4 + 3];
    }
    E.applyFx(d.data, w, h, l.adj.fx, { mask: map, scale: k });
    x.putImageData(d, 0, 0);
    let out = c;
    if (k < 1) {
      out = document.createElement("canvas");
      out.width = base.width;
      out.height = base.height;
      out.getContext("2d").drawImage(c, 0, 0, base.width, base.height);
    }
    fxCache.set(l, { key, canvas: out });
    return out;
  }
  /** One layer as an item for the graphics-card stack (gl-blend.js), or null when only the canvas path can do it. */
  function glItem(l) {
    if (!l.adj && l.clip) return null; // clipped to the layer below: the canvas path in compose() does it
    if (!l.adj) {
      const st = rendered(l); // styles are baked into one picture-sized bitmap (its mask is already in it)
      return st ? { canvas: st.canvas, x: st.x, y: st.y, opacity: l.opacity, blend: l.blend } : { canvas: l.canvas, x: l.x, y: l.y, opacity: l.opacity, blend: l.blend, mask: l.mask };
    }
    if (l.adj.clip) return null; // clipped to the layer below: the canvas path in compose() does it
    const k = l.adj.kind;
    let adj = null;
    if (k === "levels" || A.TONE_KINDS.includes(k)) {
      const lut = k === "levels" ? A.levelsLut(l.adj.black, l.adj.white, l.adj.gamma) : A.adjToneLuts(l.adj);
      adj = { luts: Array.isArray(lut) ? lut : [lut, lut, lut] };
    } else if (A.COLOR_KINDS.includes(k)) {
      if (!A.adjRange(l.adj)) adj = { color: { kind: k, amount: l.adj.amount } };
    } else if (!A.adjRange(l.adj)) {
      const matrix = A.adjMatrix(l.adj);
      if (matrix) adj = { matrix };
    }
    return adj ? { adj, opacity: l.opacity, mask: l.mask } : null;
  }
  /**
   * The drawing steps of {@link LG.plan} as layer-like nodes, bottom first: a plain layer is itself; an isolated group and a
   * clipped run (a base with its clipped layers, when the base has its own opacity or blend) become one picture-sized node
   * that takes the group's or base's opacity, blend and mask.
   */
  function nodesOf(steps, guides) {
    return steps.map((s) => {
      if (s.t === "layer") return doc.layers[s.i];
      if (s.t === "run") {
        const base = doc.layers[s.i];
        // The base and what is clipped to it are drawn together at full strength, then blended once with the base's setting.
        const parts = [{ ...base, opacity: 1, blend: "source-over" }, ...s.clipped.map((i) => doc.layers[i])];
        return { canvas: composeNodes(parts, guides), x: 0, y: 0, visible: true, opacity: base.opacity, blend: base.blend };
      }
      const g = s.group;
      return { canvas: composeNodes(nodesOf(s.items, guides), guides), x: 0, y: 0, visible: true, opacity: g.opacity, blend: g.blend === "pass" ? "source-over" : g.blend, ...(g.mask ? { mask: g.mask } : {}) };
    });
  }
  /** The whole stack as one canvas, adjustment layers applied to what is under them. `guides` keeps a model's UV layout. */
  function compose(guides) {
    return composeNodes(nodesOf(LG ? LG.plan(doc.layers, doc.groups, guides) : doc.layers.filter((l) => l.visible && (!l.guide || guides)).map((l) => ({ t: "layer", i: doc.layers.indexOf(l) })), guides), guides);
  }
  /** Layer-like nodes (bottom first) as one canvas: the old stack loop. A node is a layer, or a picture made by `nodesOf`. */
  function composeNodes(nodes, guides) {
    const c = document.createElement("canvas");
    c.width = doc.w;
    c.height = doc.h;
    const x = c.getContext("2d", { willReadFrequently: true });
    // The whole stack (blend modes, masks, opacity, lookup-table and matrix adjustment layers) is composed on the graphics
    // card when it can; blur and colour ranges (`glItem` answers null) keep the canvas path.
    const plain = nodes.filter((l) => l.visible && (!l.guide || guides));
    const items = GLS && plain.length ? plain.map(glItem) : null;
    const gpu = items && !items.includes(null) ? GLS.compose(doc.w, doc.h, items) : null;
    if (gpu) { x.drawImage(gpu, 0, 0); return c; }
    for (let i = 0; i < nodes.length; i++) {
      const l = nodes[i];
      // A guide (a model's UV layout) is shown while painting and never goes into the picture.
      if (!l.visible || (l.guide && !guides)) continue;
      x.globalAlpha = l.opacity;
      x.globalCompositeOperation = l.adj ? "source-over" : l.blend;
      let effect = null;
      if (l.adj) {
        effect = adjusted(l, c, nodes, i);
        // Clipped: the change shows only where the base layer (under the clipped ones) has picture; a hidden base hides it.
        if (l.adj.clip) {
          const base = nodes[A.clipBase(nodes, i)];
          if (!base || !base.visible || (base.guide && !guides)) continue;
          if (!base.adj) { // (an adjustment base has no pixels of its own: the whole picture is its reach)
            const m = document.createElement("canvas");
            m.width = effect.width;
            m.height = effect.height;
            m.getContext("2d").drawImage(shown(base), base.x, base.y);
            const g = effect.getContext("2d");
            g.globalCompositeOperation = "destination-in";
            g.drawImage(m, 0, 0);
          }
        }
      }
      if (!effect && l.clip) {
        // A clipped picture layer shows only where its base (the nearest unclipped layer below) has picture; a hidden base hides it.
        const base = nodes[A.clipBase(nodes, i)];
        if (!base || !base.visible || (base.guide && !guides)) continue;
        x.drawImage(clippedBitmap(l, base), 0, 0);
        continue;
      }
      const st = effect ? null : rendered(l);
      if (st) x.drawImage(st.canvas, st.x, st.y);
      else x.drawImage(effect ?? shown(l), l.adj ? 0 : l.x, l.adj ? 0 : l.y);
    }
    return c;
  }
  function flatten() { return compose(false); }
  function download(name, blob) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  const loadImage = (src) => new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error("The picture could not be read.")); img.src = src; });
  function newDoc(w, h, white) {
    doc.w = w;
    doc.h = h;
    doc.layers = [];
    doc.groups = [];
    activeGroup = null;
    const bg = makeLayer(T("background", "Background"));
    if (white) { bg.ctx.fillStyle = "#fff"; bg.ctx.fillRect(0, 0, w, h); }
    doc.layers.push(bg);
    doc.active = 0;
    selection = null;
    undoStack.length = redoStack.length = 0;
    lqBase.clear();
    renderLayers();
    fit();
  }
  $("newDialog").addEventListener("close", () => {
    if ($("newDialog").returnValue === "ok") newDoc(Math.max(16, Math.min(8192, +$("newW").value)), Math.max(16, Math.min(8192, +$("newH").value)), $("newWhite").checked);
  });
  /**
   * A picture file as the document (Open, into an empty document or when `replace`) or as a new layer (a drop on a picture).
   *
   * @param f - The File (PNG, JPG, WebP, GIF or BMP).
   * @param replace - True to make it the document.
   */
  async function openPicture(f, replace) {
    const url = URL.createObjectURL(f);
    try {
      const img = await loadImage(url);
      if (replace || !doc.layers.some((l) => !isEmpty(l))) {
        docName = f.name.replace(/\.[^.]+$/, "");
        $("docTab").textContent = f.name;
        newDoc(img.naturalWidth, img.naturalHeight, false);
        doc.layers[0].name = f.name;
        doc.layers[0].ctx.drawImage(img, 0, 0);
      } else {
        remember(T("hOpenPic", "Open picture"));
        const l = makeLayer(f.name);
        l.ctx.drawImage(img, 0, 0);
        addLayer(l);
      }
      renderLayers();
      draw();
    } finally { URL.revokeObjectURL(url); }
  }
  $("file").onchange = async () => {
    const f = $("file").files[0];
    $("file").value = "";
    if (!f) return;
    try { await openPicture(f, false); } catch (e) { msg(e.message, true); }
  };
  // Open… / Ctrl+O replace the document with the picture; a drop on an empty document opens it, on a picture adds a layer.
  let opener = null; // open-file.js's api, once loaded
  let openFile = null; // open-file.js
  void import("./open-file.js").then((of) => { openFile = of; of.setHebrew(he); opener = of.wireOpen({
    editor: "image-editor",
    kinds: ["image"],
    target: stage,
    openBtn: $("openBtn"),
    recentBtn: $("recentBtn"),
    saveBtn: $("saveAsBtn"),
    hasWork: () => doc.layers.some((l) => !isEmpty(l)),
    dropHint: () => T("openHint", "PNG, JPG, WebP, GIF or BMP"),
    say: (text, error) => msg(text, error),
    onOpen: async (files) => { await openPicture(files[0], true); },
    onDrop: async (files) => { for (const f of files) await openPicture(f, false); },
    onSave: () => new Promise((resolve) => flatten().toBlob(async (b) => { await of.saveAs(b, `${docName}.png`); resolve(); }, "image/png")),
  }); });
  /**
   * "Open from project" (open-from-project.js): a picture of a found Unity or Unreal project (TGA and PSD arrive as PNG)
   * opened as the document, then "Save to project" writes the flattened picture back as PNG.
   */
  async function openProject() {
    const op = await import("./open-from-project.js");
    op.setHebrew(he);
    try {
      const got = await op.openFromProject(["image"]);
      if (!got) return;
      const img = await loadImage(URL.createObjectURL(new Blob([got.bytes])));
      const file = got.asset.path.split("/").pop();
      docName = file.replace(/\.[^.]+$/, "");
      $("docTab").textContent = file;
      newDoc(img.naturalWidth, img.naturalHeight, false);
      doc.layers[0].name = file;
      doc.layers[0].ctx.drawImage(img, 0, 0);
      renderLayers();
      draw();
      op.offerSave(got.asset, "png", () => new Promise((resolve, reject) => flatten().toBlob((b) => (b ? resolve(b.arrayBuffer()) : reject(new Error("The picture could not be written."))), "image/png")));
    } catch (e) { msg(e.message || String(e), true); }
  }
  /**
   * A picture from this chat or from the bank as a new layer (Photoshop's "Place"), centred and fitted inside the
   * picture; into an empty document it becomes the document, as Open does.
   */
  async function placeFrom(from) {
    try {
      const am = await import("./add-media.js");
      am.setHebrew(he);
      const it = await am.pickMedia(from, ["image"]);
      if (!it) return;
      const bytes = await kesher.call("media.bytes", { id: it.id });
      const img = await loadImage(URL.createObjectURL(new Blob([bytes])));
      if (!doc.layers.some((l) => !isEmpty(l))) {
        docName = it.name.replace(/\.[^.]+$/, "");
        $("docTab").textContent = it.name;
        newDoc(img.naturalWidth, img.naturalHeight, false);
        doc.layers[0].name = it.name;
        doc.layers[0].ctx.drawImage(img, 0, 0);
      } else {
        remember(T("hPlace", "Place picture"));
        const l = makeLayer(it.name);
        const k = Math.min(1, doc.w / img.naturalWidth, doc.h / img.naturalHeight);
        const w = img.naturalWidth * k, h = img.naturalHeight * k;
        l.ctx.drawImage(img, (doc.w - w) / 2, (doc.h - h) / 2, w, h);
        addLayer(l);
      }
      renderLayers();
      draw();
    } catch (e) { msg(e.message || String(e), true); }
  }
  function isEmpty(l) {
    const d = l.ctx.getImageData(0, 0, l.canvas.width, l.canvas.height).data;
    for (let i = 3; i < d.length; i += 64) if (d[i] && !(d[i - 3] === 255 && d[i - 2] === 255 && d[i - 1] === 255)) return false;
    return true;
  }
  // ---------- refine edge: snap a cut-out's soft edge to the picture's real edge (refine.js) ----------
  /** Refines the alpha edge of the active picture layer with the dialog's settings (one undo step). */
  async function applyRefine() {
    const l = active();
    if (!l || l.adj) return msg(T("noLayer", "No active layer"), true);
    if (l.canvas.width * l.canvas.height > 12e6) return msg(T("reBig", "The layer is too big to refine (over 12 megapixels)"), true);
    $("reGo").disabled = true;
    try {
      const RF = await import("./refine.js");
      const img = l.ctx.getImageData(0, 0, l.canvas.width, l.canvas.height);
      const changed = RF.refineEdge(img.data, img.width, img.height, { radius: +$("reRadius").value, detail: +$("reDetail").value / 100, shift: +$("reShift").value / 100, contrast: +$("reContrast").value / 100, decontaminate: $("reDecon").checked });
      if (!changed) return msg(T("reNothing", "There is no soft edge to refine on this layer"));
      remember(T("reT", "Refine edge"));
      delete l.text;
      l.ctx.putImageData(img, 0, 0);
      renderLayers();
      draw();
      msg(T("rfDone", "Edge refined"));
      $("reDialog").close();
    } finally {
      $("reGo").disabled = false;
    }
  }
  $("reGo").onclick = (ev) => { ev.preventDefault(); void applyRefine(); };
  // Live preview: the layer is refined on a small copy (refine.js previewPlan) and shown on a checkerboard next to the sliders;
  // "Before" holds the original beside it. Nothing changes in the picture until Apply.
  let rePrevTimer = 0, rePrevSeq = 0, rePrevBase = null, rePrevLayer = null;
  /** Draws the copy's pixels on the preview canvas over a light and grey checkerboard. */
  function paintRePreview(img) {
    const cv = $("rePreview"), g = cv.getContext("2d");
    cv.width = img.width;
    cv.height = img.height;
    const t = document.createElement("canvas");
    t.width = img.width;
    t.height = img.height;
    t.getContext("2d").putImageData(img, 0, 0);
    for (let y = 0; y < cv.height; y += 8) for (let x = 0; x < cv.width; x += 8) { g.fillStyle = ((x + y) >> 3) % 2 ? "#cfcfcf" : "#f2f2f2"; g.fillRect(x, y, 8, 8); }
    g.drawImage(t, 0, 0);
  }
  /** Re-runs the refine on the small copy a moment after the last slider move. */
  function refinePreview() {
    clearTimeout(rePrevTimer);
    rePrevTimer = setTimeout(async () => {
      const l = active(), mine = ++rePrevSeq;
      const box = $("rePreviewBox");
      if (!l || l.adj || l.canvas.width * l.canvas.height > 12e6) { box.hidden = true; return; }
      box.hidden = false;
      const RF = await import("./refine.js");
      if (mine !== rePrevSeq) return;
      const opts = { radius: +$("reRadius").value, detail: +$("reDetail").value / 100, shift: +$("reShift").value / 100, contrast: +$("reContrast").value / 100, decontaminate: $("reDecon").checked };
      const plan = RF.previewPlan(l.canvas.width, l.canvas.height, opts);
      if (rePrevLayer !== l || !rePrevBase || rePrevBase.width !== plan.w || rePrevBase.height !== plan.h) {
        const c = document.createElement("canvas");
        c.width = plan.w;
        c.height = plan.h;
        const g = c.getContext("2d", { willReadFrequently: true });
        g.imageSmoothingQuality = "high";
        g.drawImage(l.canvas, 0, 0, plan.w, plan.h);
        rePrevBase = g.getImageData(0, 0, plan.w, plan.h);
        rePrevLayer = l;
      }
      if ($("reBefore").checked) return paintRePreview(rePrevBase);
      const copy = new ImageData(new Uint8ClampedArray(rePrevBase.data), plan.w, plan.h);
      RF.refineEdge(copy.data, plan.w, plan.h, plan.options);
      paintRePreview(copy);
    }, 90);
  }
  for (const id of ["reRadius", "reDetail", "reShift", "reContrast", "reDecon", "reBefore"]) $(id).addEventListener("input", refinePreview);
  $("reDialog").addEventListener("close", () => { rePrevBase = null; rePrevLayer = null; rePrevSeq++; });
  // ---------- export presets: sizes for social, web and icons, one ZIP (export-presets.js) ----------
  /** Fills the preset list of the export dialog (once, when the module has loaded). */
  function fillPresetList(XP) {
    const box = $("xpList");
    if (box.childElementCount) return;
    for (const p of XP.PRESETS) {
      const row = document.createElement("label");
      row.className = "row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = p.id;
      const name = document.createElement("span");
      name.className = "grow";
      name.textContent = he ? p.he : p.en;
      row.append(cb, name);
      if (p.format !== "png") {
        // Each lossy size has its own quality (JPEG / WebP), starting at the size's usual one.
        const q = document.createElement("input");
        q.type = "number"; q.min = "1"; q.max = "100"; q.value = String(p.quality); q.inputMode = "numeric"; q.className = "xp-q";
        q.dataset.q = p.id;
        q.setAttribute("aria-label", T("xpQ", "Quality"));
        row.append(q);
      }
      box.append(row);
    }
  }
  /** Draws the flattened picture for one preset and encodes it (JPEG gets the background colour, never black). */
  function renderPreset(XP, flat, p, fill) {
    const plan = XP.planExport(flat.width, flat.height, p);
    const c = document.createElement("canvas");
    c.width = plan.w;
    c.height = plan.h;
    const g = c.getContext("2d");
    if (p.format === "jpg") { g.fillStyle = fill; g.fillRect(0, 0, plan.w, plan.h); }
    g.imageSmoothingQuality = "high";
    g.drawImage(flat, plan.sx, plan.sy, plan.sw, plan.sh, plan.dx, plan.dy, plan.dw, plan.dh);
    return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), XP.mimeOf(p.format), p.quality / 100));
  }
  /** Writes the ticked presets into one ZIP and downloads it. */
  async function exportPresets() {
    const XP = await import("./export-presets.js");
    const ids = XP.cleanPresetIds([...document.querySelectorAll("#xpList input:checked")].map((i) => i.value));
    const own = XP.cleanCustomPresets([{ w: $("xpW").value, h: $("xpH").value || undefined, fit: $("xpFit").value, format: $("xpFmt").value, quality: $("xpQ").value }], ids.length);
    if (!ids.length && !own.length) return msg(T("xpNone", "Tick at least one size"), true);
    $("xpGo").disabled = true;
    msg(T("xpBusy", "Exporting…"));
    try {
      const flat = flatten(), files = [];
      const qualityOf = (id) => document.querySelector(`#xpList input[data-q="${id}"]`)?.value;
      for (const p of [...ids.map((id) => XP.withQuality(XP.presetById(id), qualityOf(id))), ...own]) {
        const b = await renderPreset(XP, flat, p, $("xpFill").value);
        files.push({ name: XP.presetFileName(docName, p), data: new Uint8Array(await b.arrayBuffer()) });
      }
      download(`${docName}-sizes.zip`, new Blob([XP.makeZip(files)], { type: "application/zip" }));
      msg(T("xpDone", "Exported {n} files").replace("{n}", String(files.length)));
      $("xpDialog").close();
    } catch {
      msg(T("xpFail", "Could not write the file"), true);
    } finally {
      $("xpGo").disabled = false;
    }
  }
  $("xpGo").onclick = (ev) => { ev.preventDefault(); void exportPresets(); };
  function openExportPresets() {
    void import("./export-presets.js").then((XP) => { fillPresetList(XP); $("xpDialog").showModal(); });
  }
  /** One layer as a picture-sized canvas, drawn alone: its own pixels, mask, styles and clip. */
  function renderLayerAlone(l) {
    const c = document.createElement("canvas");
    c.width = doc.w;
    c.height = doc.h;
    const g = c.getContext("2d");
    if (l.adj) return c; // an adjustment layer has no picture of its own
    if (l.clip) {
      const base = doc.layers[A ? A.clipBase(doc.layers, doc.layers.indexOf(l)) : -1];
      if (!base || !base.visible) return c;
      g.drawImage(clippedBitmap(l, base), 0, 0);
      return c;
    }
    const st = rendered(l);
    if (st) g.drawImage(st.canvas, st.x, st.y);
    else g.drawImage(shown(l), l.x, l.y);
    return c;
  }
  /** Writes every visible top-level layer (or group) into one ZIP and downloads it. */
  async function exportLayers() {
    const XP = await import("./export-presets.js");
    const format = XP.cleanLayerFormat($("lyFmt").value);
    const plan = XP.planLayerExport(doc.layers, doc.groups, { format, quality: $("lyQ").value });
    if (!plan.length) return msg(T("lyNone", "No visible layers to export"), true);
    $("lyGo").disabled = true;
    msg(T("lyBusy", "Exporting layers…"));
    try {
      const files = [];
      for (const item of plan) {
        const src = item.kind === "group"
          ? composeNodes(nodesOf(XP.planGroupExport(doc.layers, doc.groups, item.layer), false), false)
          : renderLayerAlone(item.layer);
        const c = document.createElement("canvas");
        c.width = src.width;
        c.height = src.height;
        const g = c.getContext("2d");
        if (format === "jpg") { g.fillStyle = $("lyFill").value; g.fillRect(0, 0, c.width, c.height); }
        g.drawImage(src, 0, 0);
        const b = await new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), XP.mimeOf(format), item.quality / 100));
        files.push({ name: item.name, data: new Uint8Array(await b.arrayBuffer()) });
      }
      download(`${docName}-layers.zip`, new Blob([XP.makeZip(files)], { type: "application/zip" }));
      msg(T("lyDone", "Exported {n} files").replace("{n}", String(files.length)));
      $("lyDialog").close();
    } catch {
      msg(T("lyFail", "Could not write the files"), true);
    } finally {
      $("lyGo").disabled = false;
    }
  }
  /** Builds the layer-export dialog once. */
  function buildLayerDialog() {
    if ($("lyDialog")) return;
    const d = document.createElement("dialog");
    d.id = "lyDialog";
    d.setAttribute("aria-labelledby", "lyTitle");
    const form = document.createElement("form");
    form.method = "dialog";
    form.className = "stack";
    const title = document.createElement("strong");
    title.id = "lyTitle";
    title.dataset.t = "lyT";
    title.textContent = T("lyT", "Export layers");
    const hint = document.createElement("span");
    hint.className = "muted";
    hint.dataset.t = "lyHint";
    hint.textContent = T("lyHint", "One file per visible top-level layer or group, in one ZIP");
    const fmtRow = document.createElement("label");
    fmtRow.className = "row";
    const fmtLabel = document.createElement("span");
    fmtLabel.dataset.t = "lyFmt";
    fmtLabel.textContent = T("lyFmt", "Format");
    const fmt = document.createElement("select");
    fmt.id = "lyFmt";
    for (const [v, label] of [["png", "PNG"], ["jpg", "JPEG"], ["webp", "WebP"]]) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = label;
      fmt.append(o);
    }
    fmtRow.append(fmtLabel, fmt);
    const qRow = document.createElement("label");
    qRow.className = "row";
    const qLabel = document.createElement("span");
    qLabel.dataset.t = "lyQ";
    qLabel.textContent = T("lyQ", "Quality");
    const q = document.createElement("input");
    q.type = "number";
    q.id = "lyQ";
    q.min = "1";
    q.max = "100";
    q.value = "90";
    q.inputMode = "numeric";
    qRow.append(qLabel, q);
    const fillRow = document.createElement("label");
    fillRow.className = "row";
    const fillLabel = document.createElement("span");
    fillLabel.dataset.t = "lyFill";
    fillLabel.textContent = T("lyFill", "Background for JPEG");
    const fill = document.createElement("input");
    fill.type = "color";
    fill.id = "lyFill";
    fill.value = "#ffffff";
    fillRow.append(fillLabel, fill);
    const actions = document.createElement("div");
    actions.className = "row";
    const cancel = document.createElement("button");
    cancel.value = "cancel";
    cancel.dataset.t = "cancel";
    cancel.textContent = T("cancel", "Cancel");
    const grow = document.createElement("span");
    grow.className = "grow";
    const go = document.createElement("button");
    go.id = "lyGo";
    go.className = "primary";
    go.dataset.t = "lyGo";
    go.textContent = T("lyGo", "Export");
    actions.append(cancel, grow, go);
    form.append(title, hint, fmtRow, qRow, fillRow, actions);
    d.append(form);
    document.body.append(d);
    go.onclick = (ev) => { ev.preventDefault(); void exportLayers(); };
  }
  function openLayerExport() {
    buildLayerDialog();
    $("lyDialog").showModal();
  }
  const exportPng = () => flatten().toBlob((b) => download(`${docName}.png`, b), "image/png");
  const saveProject = () => {
    const project = { kesherImage: 1, w: doc.w, h: doc.h, active: doc.active, ...(doc.groups.length ? { groups: doc.groups.map((g) => ({ id: g.id, name: g.name, collapsed: g.collapsed, visible: g.visible, opacity: g.opacity, blend: g.blend, ...(g.parent !== undefined ? { parent: g.parent } : {}), ...(g.mask ? { mask: g.mask.toDataURL("image/png") } : {}) })) } : {}), layers: doc.layers.map((l) => ({ name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, x: l.x, y: l.y, ...(l.text ? { text: l.text } : {}), ...(l.adj ? { adj: l.adj } : {}), ...(l.styles ? { styles: l.styles } : {}), ...(l.clip ? { clip: true } : {}), ...(l.gid !== undefined ? { gid: l.gid } : {}), ...(l.mask ? { mask: l.mask.toDataURL("image/png") } : {}), png: l.canvas.toDataURL("image/png") })) };
    download(`${docName}.kesherimg`, new Blob([JSON.stringify(project)], { type: "application/json" }));
    msg(T("saved", "Saved"));
  };
  $("projectFile").onchange = async () => {
    const f = $("projectFile").files[0];
    if (!f) return;
    try {
      const p = JSON.parse(await f.text());
      if (p.kesherImage !== 1) throw new Error("Not an image editor project.");
      doc.w = p.w;
      doc.h = p.h;
      doc.layers = [];
      doc.groups = [];
      activeGroup = null;
      // A project file is not trusted: groups are cleaned, a mask must be an image, a `gid` must name a group.
      LG ||= await import("./layer-groups.js");
      const rawGroups = Array.isArray(p.groups) ? p.groups : [];
      doc.groups = LG.cleanGroups(rawGroups).map((g) => ({ ...g, x: 0, y: 0 }));
      for (const g of doc.groups) {
        const ms = rawGroups.find((r) => r && Number(r.id) === g.id)?.mask;
        if (typeof ms === "string" && ms.startsWith("data:image/png")) {
          const m = makeMask({ canvas: { width: p.w, height: p.h }, x: 0, y: 0 }, false);
          m.getContext("2d").clearRect(0, 0, m.width, m.height);
          m.getContext("2d").drawImage(await loadImage(ms), 0, 0, m.width, m.height);
          g.mask = m;
        }
      }
      for (const s of p.layers) {
        const img = await loadImage(s.png);
        const l = makeLayer(s.name, img.naturalWidth, img.naturalHeight);
        l.ctx.drawImage(img, 0, 0);
        Object.assign(l, { visible: s.visible, opacity: s.opacity, blend: s.blend, x: s.x, y: s.y });
        if (s.text && typeof s.text.value === "string") l.text = { ...s.text };
        // A project file is not trusted: only known kinds and plain numbers come in.
        if (s.adj?.kind === "fx") {
          // An effect layer: the settings are cleaned (known kind, every slider a number inside its range).
          E ||= await import("./effects.js");
          const fx = E.cleanFx(s.adj.fx);
          if (fx) l.adj = { kind: "fx", fx, ...(s.adj.clip === true ? { clip: true } : {}) };
        } else if (s.adj && A?.ADJ_KINDS.includes(s.adj.kind)) l.adj = { kind: s.adj.kind, amount: Number(s.adj.amount) || 100, black: Number(s.adj.black) || 0, white: Number(s.adj.white) || 255, gamma: Number(s.adj.gamma) || 1, ...(A.adjRange(s.adj) ? { range: s.adj.range } : {}), ...(s.adj.clip === true ? { clip: true } : {}), ...(s.adj.kind === "curves" && A.cleanCurve(s.adj.points) ? { points: A.cleanCurve(s.adj.points) } : {}), ...(s.adj.kind === "curves" && A.cleanChannels(s.adj.channels) ? { channels: A.cleanChannels(s.adj.channels) } : {}) };
        // A project file is not trusted: styles are cleaned, the mask must be an image of the layer's size.
        LS ||= await import("./layer-styles.js");
        if (s.clip === true && !s.adj) l.clip = true;
        if (Number.isInteger(s.gid) && doc.groups.some((g) => g.id === s.gid)) l.gid = s.gid;
        const cs = LS.cleanStyles(s.styles);
        if (cs) l.styles = cs;
        if (typeof s.mask === "string" && s.mask.startsWith("data:image/png")) {
          const mi = await loadImage(s.mask);
          const m = makeMask(l, false);
          m.getContext("2d").clearRect(0, 0, m.width, m.height);
          m.getContext("2d").drawImage(mi, 0, 0, m.width, m.height);
          l.mask = m;
        }
        doc.layers.push(l);
      }
      doc.active = Math.min(p.active, doc.layers.length - 1);
      undoStack.length = redoStack.length = 0;
      lqBase.clear();
      selection = null;
      renderLayers();
      fit();
    } catch (e) {
      msg(e.message, true);
    }
    $("projectFile").value = "";
  };

  // ---------- AI: the local picture model ----------
  const snap = (v) => Math.max(256, Math.min(1536, Math.round(v / 64) * 64));
  function busy(text) {
    $("busy").classList.toggle("show", !!text);
    $("busyText").textContent = text || "";
  }
  async function ai(work) {
    busy(T("aiWorking", "The model is painting… (this can take a minute)"));
    try {
      await work();
      msg(T("done", "Done"));
    } catch (e) {
      msg(e.message, true);
    } finally {
      styleStamp++; // a result that landed from the model changed pixels: the styled bitmaps are worked out again
      draw();
      busy("");
    }
  }
  /** A picture at another size, as a data: URL. */
  function scaled(src, w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d");
    x.drawImage(src, 0, 0, w, h);
    return c.toDataURL("image/png");
  }
  $("aiLayer").onclick = () => {
    const prompt = $("prompt").value.trim();
    if (!prompt) return msg(T("needPrompt", "Write what to paint."), true);
    ai(async () => {
      const [url] = await kesher.call("image.generate", { prompt, width: snap(doc.w), height: snap(doc.h) });
      const img = await loadImage(url);
      remember(T("hAiLayer", "AI layer"));
      const l = makeLayer(prompt.slice(0, 40));
      l.ctx.drawImage(img, 0, 0, doc.w, doc.h);
      addLayer(l);
    });
  };
  /**
   * Repaint the selection with the picture model. `seeds` has one entry per version asked for; the model sees the whole
   * picture and repaints only the white part of the mask. Returns one canvas per version, already cut to the selection.
   */
  async function repaintVersions(prompt, seeds) {
    const w = snap(doc.w), h = snap(doc.h);
    const image = scaled(flatten(), w, h), mask = scaled(selectionMask(), w, h);
    const out = [];
    for (const seed of seeds) {
      const [url] = await kesher.call("image.edit", { prompt, image, mask, strength: +$("strength").value / 100, ...(seeds.length > 1 ? { seed } : {}) });
      const img = await loadImage(url);
      const c = makeLayer("v");
      c.ctx.save();
      clipToSelection(c.ctx, c);
      c.ctx.drawImage(img, 0, 0, doc.w, doc.h);
      c.ctx.restore();
      out.push(c.canvas);
    }
    return out;
  }
  const RESTORE_KINDS = ["denoise-median", "denoise-bilateral", "autostraighten"]; // restore.js kinds (same list as there)
  let RFB = null; // refine.js: the refine brush (loaded at the first use of the tool)
  let LQ = null; // liquify.js: push, bloat, pucker, twirl (loaded at the first use of the tool)
  let RT = null; // retouch.js: clone, heal and spot heal (loaded at the first use of the tool)
  let A = null; // adjust.js, loaded at start (draw needs it at once)
  let LS = null; // layer-styles.js: drop shadow, glow, stroke, overlay (loaded at start; a layer with styles needs it at once)
  import("./layer-styles.js").then((m) => { LS = m; draw(); });
  import("./adjust.js").then((m) => { A = m; draw(); });
  let E = null; // effects.js: unsharp mask, vignette, film grain, lens blur, tilt-shift (an effect layer needs it at once)
  import("./effects.js").then((m) => { E = m; buildFxKinds(); draw(); });
  let LG = null; // layer-groups.js: folders in the Layers panel (a project with groups loads it first)
  import("./layer-groups.js").then((m) => { LG = m; renderLayers(); draw(); });
  let GL = null; // gl-adjust.js: lookup-table layers on the graphics card; null (or its null answers) = the canvas path
  import("./gl-adjust.js").then((m) => { GL = m.createGlLut(); draw(); }).catch(() => undefined);
  let GLS = null; // gl-blend.js: the layer stack composed on the graphics card; null (or its null answers) = the canvas path
  import("./gl-blend.js").then((m) => { GLS = m.createGlStack(); }).catch(() => undefined);
  let V = null; // versions.js, loaded the first time a repaint needs it (this page is a classic script)
  const loadVersions = async () => (V ||= await import("./versions.js"));
  /** The versions of the last repaint: the layer they live on, their pictures, and which one shows. */
  let versions = null;
  function showVersion(i) {
    const { layer, canvases } = versions;
    versions.index = i;
    layer.ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height);
    layer.ctx.drawImage(canvases[i], 0, 0);
    $("verLabel").textContent = V.versionLabel(i, canvases.length);
    renderLayers();
    draw();
  }
  const closeVersions = () => { versions = null; $("versions").hidden = true; };
  $("verPrev").onclick = () => versions && showVersion(V.stepVersion(versions.index, versions.canvases.length, -1));
  $("verNext").onclick = () => versions && showVersion(V.stepVersion(versions.index, versions.canvases.length, 1));
  $("verKeep").onclick = closeVersions;
  $("verAgain").onclick = () => {
    if (!versions) return;
    const { layer, prompt } = versions;
    ai(async () => {
      await loadVersions();
      const canvases = await repaintVersions(prompt, V.versionSeeds(Date.now(), V.VERSION_COUNT));
      versions = { layer, prompt, canvases, index: 0 };
      showVersion(0);
    });
  };
  /** Repaint the selection: one version (the panel's button) or VERSION_COUNT to pick from (the task bar's ×3). */
  function inpaint(prompt, count) {
    if (!selection) return msg(T("needSelection", "Select an area first (rectangle, ellipse or lasso)."), true);
    if (!prompt) return msg(T("needPrompt", "Write what to paint."), true);
    closeVersions();
    ai(async () => {
      await loadVersions();
      const canvases = await repaintVersions(prompt, V.versionSeeds(Date.now(), count));
      remember(T("hInpaint", "AI repaint"));
      const l = makeLayer(prompt.slice(0, 40));
      addLayer(l, doc.layers.length);
      if (canvases.length > 1) {
        versions = { layer: l, prompt, canvases, index: 0 };
        $("versions").hidden = false;
        showVersion(0);
      } else {
        l.ctx.drawImage(canvases[0], 0, 0);
        renderLayers();
        draw();
      }
    });
  }
  $("aiInpaint").onclick = () => inpaint($("prompt").value.trim(), 1);
  // Generative Expand (Photoshop's, and Firefly's / Canva's Magic Expand): the canvas grows to the shape asked for, the
  // picture stays in the middle, and the picture model paints only the new edges (a mask of them), blended back below.
  $("aiExpand").onclick = () => {
    const to = $("expandTo").value;
    let W = doc.w, H = doc.h;
    if (to === "all") { W = Math.round(doc.w * 1.25); H = Math.round(doc.h * 1.25); }
    else {
      const [a, b] = to.split(":").map(Number);
      if (doc.w / doc.h < a / b) W = Math.round((doc.h * a) / b); else H = Math.round((doc.w * b) / a);
    }
    if (W === doc.w && H === doc.h) return msg(T("expandSame", "The picture is that shape already"), true);
    ai(async () => {
      const dx = Math.round((W - doc.w) / 2), dy = Math.round((H - doc.h) / 2);
      // The picture as it is, in the middle of the new size, and the mask: white where there is nothing yet.
      const big = document.createElement("canvas");
      big.width = W; big.height = H;
      big.getContext("2d").drawImage(flatten(), dx, dy);
      const mask = document.createElement("canvas");
      mask.width = W; mask.height = H;
      const mg = mask.getContext("2d");
      mg.fillStyle = "#fff"; mg.fillRect(0, 0, W, H);
      // A few pixels of overlap into the picture, so the seam is painted over too.
      const o = Math.max(4, Math.round(Math.min(doc.w, doc.h) * 0.02));
      mg.fillStyle = "#000"; mg.fillRect(dx + o, dy + o, doc.w - 2 * o, doc.h - 2 * o);
      const k = Math.min(1, 1536 / Math.max(W, H));
      const w = snap(W * k), h = snap(H * k);
      const [url] = await kesher.call("image.edit", { prompt: $("prompt").value.trim() || "continue the picture naturally beyond its edges, same style, light and perspective", image: scaled(big, w, h), mask: scaled(mask, w, h), strength: 1 });
      const img = await loadImage(url);
      remember(T("hExpand", "Expand"));
      for (const l of doc.layers) { l.x += dx; l.y += dy; }
      doc.w = W; doc.h = H;
      // The painted edges as a layer under everything, so the picture's own layers stay as they were.
      const l = makeLayer(T("expandLayer", "Expanded edges"));
      l.ctx.drawImage(img, 0, 0, W, H);
      doc.layers.unshift(l);
      doc.active = Math.min(doc.layers.length - 1, doc.active + 1);
      renderLayers();
      fit();
    });
  };
  $("aiUpscale").onclick = () =>
    ai(async () => {
      busy(T("upscaling", "Enlarging…"));
      const url = await kesher.call("image.upscale", { image: flatten().toDataURL("image/png") });
      const img = await loadImage(url);
      remember(T("hUpscale", "Enlarge"));
      newDoc(img.naturalWidth, img.naturalHeight, false);
      doc.layers[0].name = "×4";
      doc.layers[0].ctx.drawImage(img, 0, 0);
      renderLayers();
      fit();
    });

  /**
   * A mask picture as a selection: the white parts, traced row by row into rectangles (at most 512 across, so the
   * path stays small), joined with what was selected when `add`.
   */
  function maskToSelection(img, add) {
    const k = Math.min(1, 512 / Math.max(doc.w, doc.h));
    const w = Math.max(1, Math.round(doc.w * k)), h = Math.max(1, Math.round(doc.h * k));
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;
    // White, and opaque (a cut-out's clear parts are not selected).
    const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] > 127 && d[(y * w + x) * 4] > 127;
    const keep = add && selection && !selection.inverted;
    const path = keep ? new Path2D(selection.path) : new Path2D();
    // The marching ants go round the edge only (not round every row), so the outline is drawn from the cells' edges.
    const outline = keep ? new Path2D(selection.outline ?? selection.path) : new Path2D();
    let any = false;
    for (let y = 0; y < h; y++) {
      let x = 0;
      while (x < w) {
        while (x < w && !on(x, y)) x++;
        const x0 = x;
        while (x < w && on(x, y)) x++;
        if (x > x0) { path.rect(x0 / k, y / k, (x - x0) / k, 1 / k + 0.5); any = true; }
      }
      // Horizontal edges above this row, joined where they run on.
      for (let x2 = 0; x2 < w; ) {
        if (on(x2, y) === on(x2, y - 1)) { x2++; continue; }
        const s0 = x2;
        while (x2 < w && on(x2, y) !== on(x2, y - 1)) x2++;
        outline.moveTo(s0 / k, y / k); outline.lineTo(x2 / k, y / k);
      }
    }
    // Vertical edges, column by column.
    for (let x = 0; x <= w; x++) {
      for (let y = 0; y < h; ) {
        if (on(x, y) === on(x - 1, y)) { y++; continue; }
        const s0 = y;
        while (y < h && on(x, y) !== on(x - 1, y)) y++;
        outline.moveTo(x / k, s0 / k); outline.lineTo(x / k, y / k);
      }
    }
    // The bottom edge of the last row.
    for (let x2 = 0; x2 < w; x2++) if (on(x2, h - 1)) { outline.moveTo(x2 / k, h / k); outline.lineTo((x2 + 1) / k, h / k); }
    return any ? { path, outline } : null;
  }

  // ---------- pixel selections (select.js): the Magic Wand and Colour Range, grow and shrink ----------
  let S = null; // select.js, loaded at start
  import("./select.js").then((m) => { S = m; gradStops = m.cleanStops(null); drawStops(); });
  /** The current selection as a doc-sized 0/1 mask (null when nothing is selected). */
  function selectionBits() {
    if (!selection) return null;
    const d = selectionMask().getContext("2d", { willReadFrequently: true }).getImageData(0, 0, doc.w, doc.h).data;
    const bits = new Uint8Array(doc.w * doc.h);
    for (let i = 0; i < bits.length; i++) bits[i] = d[i * 4] > 127 ? 1 : 0;
    return bits;
  }
  /** Makes `bits` (doc-sized 0/1) the selection: traced into the outline path; nothing set when it is empty. */
  function setSelectionBits(bits) {
    const c = document.createElement("canvas");
    c.width = doc.w; c.height = doc.h;
    const g = c.getContext("2d");
    const img = g.createImageData(doc.w, doc.h);
    img.data.set(S.maskToRgba(bits));
    g.putImageData(img, 0, 0);
    const found = maskToSelection(c, false);
    selection = found ? { ...found, inverted: false } : null;
    draw();
    return !!found;
  }
  // Magic wand (Photoshop's, Affinity's Flood Select): the area of a similar colour in the picture as you see it.
  // Shift adds to the selection, Alt removes, both cross; "Connected only" off picks the colour everywhere (Colour Range).
  function wandSelect(p, e) {
    if (!S) return;
    // "This layer only" reads the active layer's own pixels in their place (an adjustment layer has none: the picture is read).
    const own = $("wandLayer").checked && active() && !active().adj ? active() : null;
    const data = own
      ? S.placeLayer(own.canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, own.canvas.width, own.canvas.height).data, own.canvas.width, own.canvas.height, own.x, own.y, doc.w, doc.h)
      : flatten().getContext("2d", { willReadFrequently: true }).getImageData(0, 0, doc.w, doc.h).data;
    const hit = S.wandMask(data, doc.w, doc.h, p.x, p.y, { tolerance: +$("tolerance").value, contiguous: $("wandContig").checked });
    const bits = S.combineMasks(selectionBits(), hit, (e.shiftKey || e.altKey ? S.selectMode(e.shiftKey, e.altKey) : $("wandMode").value));
    if (!setSelectionBits(bits)) msg(T("wandNone", "Nothing selected; try a higher tolerance"), true);
  }
  // Gradient on the layer mask (Photoshop's Gradient tool on a mask): a drag draws it, the whole drag is one undo step.
  // A layer without a mask gets one (showing everything) in the same step; the selection, soft or hard, limits it.
  function applyGradientDrag(a, b) {
    if (!S || (a.x === b.x && a.y === b.y)) return;
    const colour = $("gradTarget").value === "colour";
    const picked = S.gradientHost(colour, activeGrp(), active());
    if (picked.error) return msg(T("gradNoGroup", "A folder has no colour of its own; paint the gradient on its mask"), true);
    const l = picked.host;
    if (!l) return;
    const box = hostBox(l); // a folder's mask is picture-sized
    remember(colour ? T("hGradientColour", "Colour gradient on the layer") : T("hGradient", "Gradient on the mask"));
    const fresh = !colour && !l.mask;
    if (fresh) l.mask = makeMask(box, false);
    onMask = !colour;
    const target = colour ? l.canvas : l.mask;
    const mw = target.width, mh = target.height;
    const g = target.getContext("2d", { willReadFrequently: true });
    const img = g.getImageData(0, 0, mw, mh);
    let cover = null;
    if (selection) {
      // The selection as 0..255 over the target's pixels (it may be a different size from the picture).
      const sc = document.createElement("canvas");
      sc.width = mw; sc.height = mh;
      sc.getContext("2d").drawImage(selectionMask(), -box.x, -box.y);
      const sd = sc.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, mw, mh).data;
      cover = new Uint8ClampedArray(mw * mh);
      for (let i = 0; i < cover.length; i++) cover[i] = sd[i * 4];
    }
    const drag = { x0: a.x, y0: a.y, x1: b.x, y1: b.y, type: $("gradType").value, reverse: $("gradReverse").checked, stops: gradStops, ox: box.x, oy: box.y };
    if (colour) {
      // Colour mode: the stops' colours and amounts are painted over the layer's own pixels.
      S.applyColourGradient(img.data, mw, mh, drag, cover);
    } else {
      const alpha = new Uint8ClampedArray(mw * mh);
      for (let i = 0; i < alpha.length; i++) alpha[i] = img.data[i * 4 + 3];
      S.applyGradient(alpha, mw, mh, drag, cover);
      for (let i = 0; i < alpha.length; i++) { img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255; img.data[i * 4 + 3] = alpha[i]; }
    }
    g.putImageData(img, 0, 0);
    renderLayers();
    draw();
    if (fresh) msg(T("gradAdded", "A mask was added and the gradient drawn on it. You can paint on it more."));
  }
  // The gradient's stops (select.js `cleanStops`): a bar with one handle per stop. Tap the bar to add a stop, drag a handle
  // along (position) and down (hidden) or use the slider; works with touch, pen and mouse. The next drag on the picture uses them.
  let gradStops = [{ p: 0, v: 1 }, { p: 1, v: 0 }], stopSel = 0;
  /** Draws the bar's fade and one handle for each stop. */
  function drawStops() {
    const bar = $("gradStops");
    if (!bar || !S) return;
    stopSel = Math.min(stopSel, gradStops.length - 1);
    bar.replaceChildren();
    const fade = document.createElement("div");
    fade.className = "fade";
    fade.style.background = S.stopsCss(gradStops, $("gradTarget").value === "colour");
    bar.append(fade);
    gradStops.forEach((st, n) => {
      const h = document.createElement("i");
      h.style.left = `${st.p * 100}%`;
      h.style.top = `${(1 - st.v) * 100}%`;
      h.className = n === stopSel ? "on" : "";
      h.dataset.n = String(n);
      h.setAttribute("role", "button");
      bar.append(h);
    });
    const v = Math.round(gradStops[stopSel].v * 100);
    $("gradStopV").value = String(v);
    $("gradStopVN").textContent = `${v}%`;
    $("gradStopDel").disabled = gradStops.length <= 2;
    $("gradStopC").value = gradStops[stopSel].c ?? "#ffffff";
    $("gradHint").textContent = $("gradTarget").value === "colour" ? T("gradHintColour", "Drag on the picture: the stops' colours and amounts are painted on the layer") : T("gradHint", "Drag on the picture: the mask shows at the start, hides at the end");
  }
  // Mask or colour: the colour picker only matters for a colour gradient, so it shows only then.
  $("gradTarget").onchange = () => { $("gradColourRow").hidden = $("gradTarget").value !== "colour"; if (S) drawStops(); };
  $("gradStopC").oninput = () => { if (!S) return; gradStops = S.setStopColour(gradStops, stopSel, $("gradStopC").value); drawStops(); };
  $("gradStops").onpointerdown = (e) => {
    if (!S) return;
    const bar = $("gradStops"), box = bar.getBoundingClientRect();
    const at = (ev) => ({ p: Math.min(1, Math.max(0, (ev.clientX - box.left) / box.width)), v: 1 - Math.min(1, Math.max(0, (ev.clientY - box.top) / box.height)) });
    let n = e.target.dataset?.n !== undefined ? Number(e.target.dataset.n) : -1;
    e.preventDefault();
    if (n < 0) { const a = at(e); gradStops = S.addStop(gradStops, a.p, S.stopValue(gradStops, a.p), "#" + S.stopColour(gradStops, a.p).map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")); n = gradStops.findIndex((x) => Math.abs(x.p - a.p) < 0.011); }
    stopSel = Math.max(0, n);
    drawStops();
    bar.setPointerCapture?.(e.pointerId);
    const move = (ev) => {
      const a = at(ev);
      gradStops = S.moveStop(gradStops, stopSel, a.p, a.v);
      stopSel = gradStops.findIndex((x) => Math.abs(x.p - Math.round(a.p * 1000) / 1000) < 0.011 && Math.abs(x.v - Math.round(a.v * 1000) / 1000) < 0.011);
      if (stopSel < 0) stopSel = 0;
      drawStops();
    };
    const up = () => { bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up); bar.removeEventListener("pointercancel", up); };
    bar.addEventListener("pointermove", move);
    bar.addEventListener("pointerup", up);
    bar.addEventListener("pointercancel", up);
  };
  $("gradStopV").oninput = () => { if (!S) return; const st = gradStops[stopSel]; gradStops = S.moveStop(gradStops, stopSel, st.p, Number($("gradStopV").value) / 100); stopSel = gradStops.findIndex((x) => x.p === st.p); drawStops(); };
  $("gradStopDel").onclick = () => { if (!S) return; gradStops = S.removeStop(gradStops, stopSel); stopSel = 0; drawStops(); };
  $("maskGradient").onclick = () => { setTool("gradient"); app.classList.remove("sheet", "sheet-layers", "sheet-ai", "sheet-top"); };
  // Feather (soft edge, kept as a 0..255 map the selection's mask and AI repaint use) and Smooth (rounder edge).
  $("featherPx").oninput = () => { $("featherOut").textContent = $("featherPx").value; };
  $("selFeather").onclick = () => {
    if (!selection || !S) return msg(T("selNeed", "Nothing is selected; select something first"), true);
    selection.soft = S.featherMask(selectionBits(), doc.w, doc.h, +$("featherPx").value);
    draw();
  };
  $("selSmooth").onclick = () => {
    if (!selection || !S) return msg(T("selNeed", "Nothing is selected; select something first"), true);
    setSelectionBits(S.smoothMask(selectionBits(), doc.w, doc.h, Math.max(1, Math.round(+$("featherPx").value / 4))));
  };
  // Grow / Shrink (Photoshop's Select > Modify > Expand / Contract), 2 px a press.
  for (const [id, n] of [["selGrow", 2], ["selShrink", -2]]) {
    $(id).onclick = () => {
      if (!selection || !S) return;
      setSelectionBits(S.growMask(selectionBits(), doc.w, doc.h, n));
    };
  }

  // Select an object by tapping it (Photoshop's Object Selection, Segment Anything): SAM on the computer, through the
  // background remover's engine; Shift adds to the selection.
  async function tapSelect(p, add) {
    try {
      if (!(await bgReady())) return;
      busy(T("tapWorking", "Finding the object… (Segment Anything on your computer)"));
      const url = await kesher.call("image.bg.remove", { data: flatten().toDataURL("image/png"), model: "sam", point: [Math.round(p.x), Math.round(p.y)], mask: true });
      const found = maskToSelection(await loadImage(url), add);
      if (!found) return msg(T("tapNone", "Nothing found there; tap the middle of the object"), true);
      selection = { ...found, inverted: false };
      draw();
      msg(T("tapDone", "Selected. Shift+tap adds more; the task bar works on it."));
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  }
  // Remove background (Photoshop's and Canva's): rembg + BiRefNet on the computer, set up the first time (asks first).
  // The cut-out goes in a new layer above, and the original is hidden, not deleted, so nothing is lost.
  async function bgReady() {
    let s = await kesher.call("image.bg.status");
    if (s.installed) return true;
    if (s.phase !== "installing" && !(await kesher.call("image.bg.setup"))) return false;
    busy(T("noBgSetup", "Setting up the background remover… (once)"));
    try {
      for (;;) {
        await new Promise((r) => setTimeout(r, 3000));
        s = await kesher.call("image.bg.status");
        if (s.installed && s.phase !== "installing") return true;
        if (s.phase === "error") throw new Error(s.message || "The setup stopped.");
        if (s.log?.length) $("busyText").textContent = `${T("noBgSetup", "Setting up the background remover… (once)")} ${s.log[s.log.length - 1].slice(0, 80)}`;
      }
    } finally { busy(""); }
  }
  $("aiNoBg").onclick = async () => {
    const src = active();
    if (!src) return;
    try {
      if (!(await bgReady())) return;
      busy(T("noBgWorking", "Removing the background… (BiRefNet on your computer)"));
      const img = await loadImage(await kesher.call("image.bg.remove", { data: src.canvas.toDataURL("image/png") }));
      remember(T("hNoBg", "Remove background"));
      const l = makeLayer(`${src.name} · ${T("noBgLayer", "no background")}`);
      Object.assign(l, { x: src.x, y: src.y, opacity: src.opacity, blend: src.blend });
      l.ctx.drawImage(img, 0, 0, l.canvas.width, l.canvas.height);
      src.visible = false;
      addLayer(l, doc.active + 1);
      msg(T("done", "Done"));
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  };

  // ---------- keys, status ----------
  function msg(text, error) {
    const m = $("msg");
    m.textContent = text;
    m.className = error ? "err" : "";
  }
  addEventListener("keydown", (e) => {
    if (e.target instanceof window.HTMLInputElement || e.target instanceof window.HTMLTextAreaElement) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === "y") { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === "a") { e.preventDefault(); $("selAll").click(); return; }
    if ((e.ctrlKey || e.metaKey) && k === "d") { e.preventDefault(); $("selNone").click(); return; }
    if (k === " ") { spaceDown = true; stage.style.cursor = "grab"; e.preventDefault(); return; }
    if (k === "delete" || k === "backspace") return clearSelection();
    const map = { u: "shape", t: "text", c: "crop", r: "gradient", b: "brush", e: "eraser", m: "rect", w: "wand", l: "lasso", v: "move", g: "fill", i: "picker", h: "hand", s: "retouch", j: "retouch", f: "liquify" };
    if (k === "j" || k === "s") { $("rtMode").value = k === "j" ? "spot" : "clone"; $("rtMode").onchange(); }
    if (map[k]) setTool(map[k]);
    if (k === "[") $("size").value = String(Math.max(1, +$("size").value - 5));
    if (k === "]") $("size").value = String(+$("size").value + 5);
    $("sizeOut").textContent = $("size").value;
  });
  addEventListener("keyup", (e) => { if (e.key === " ") { spaceDown = false; setTool(tool); } });
  $("rtSource").onclick = () => { settingSource = !settingSource; $("rtSource").classList.toggle("on", settingSource); if (settingSource) msg(T("rtHint", "Tap the place to copy from")); };
  $("rtMode").onchange = () => { $("rtModeOnly").hidden = $("rtMode").value === "spot"; retouchOff = null; draw(); };
  $("size").oninput = () => ($("sizeOut").textContent = $("size").value);
  $("fit").onclick = fit;


  // ---------- colors: swatches (X swaps), the Color panel and recent colors ----------
  const recent = [];
  function setColor(hex) {
    $("color").value = hex;
    $("colorBig").value = hex;
  }
  function rememberColor(hex) {
    const i = recent.indexOf(hex);
    if (i >= 0) recent.splice(i, 1);
    recent.unshift(hex);
    recent.length = Math.min(recent.length, 18);
    const box = $("recent");
    box.textContent = "";
    for (const c of recent) {
      const b = document.createElement("button");
      b.style.background = c;
      b.title = c;
      b.onclick = () => setColor(c);
      box.append(b);
    }
  }
  $("color").oninput = () => ($("colorBig").value = $("color").value);
  $("colorBig").oninput = () => ($("color").value = $("colorBig").value);
  $("color").onchange = $("colorBig").onchange = () => rememberColor($("color").value);
  $("swap").onclick = () => { const a = $("color").value; setColor($("color2").value); $("color2").value = a; };

  // ---------- docked panels: tabs ----------
  document.querySelectorAll(".panel").forEach((panel) => {
    panel.querySelectorAll(".tabs [data-tab]").forEach((b) => {
      b.onclick = () => {
        panel.querySelectorAll(".tabs [data-tab]").forEach((x) => x.classList.toggle("on", x === b));
        panel.querySelectorAll(".tabpage[data-page]").forEach((p) => (p.hidden = p.dataset.page !== b.dataset.tab));
      };
    });
  });

  // The AI tab folds its panel away, to leave the room to the layer list (on a computer; the phone shows one sheet at a time).
  const aiTab = document.querySelector(".ai-panel .tabs button");
  aiTab.setAttribute("aria-expanded", "true");
  aiTab.onclick = () => aiTab.setAttribute("aria-expanded", String(!aiTab.closest(".ai-panel").classList.toggle("folded")));

  // ---------- personas (Affinity): Photo, Pixel, AI ----------
  function setPersona(p) {
    $("app").className = `app persona-${p}`;
    document.querySelectorAll("[data-persona]").forEach((b) => b.classList.toggle("on", b.dataset.persona === p));
    if (p === "pixel" && !["brush", "eraser", "fill", "picker", "hand"].includes(tool)) setTool("brush");
    if (p === "ai" && ["brush", "eraser", "fill"].includes(tool)) setTool("lasso");
    kesher.call("storage.set", { key: "persona", value: p }).catch(() => undefined);
  }
  document.querySelectorAll("[data-persona]").forEach((b) => (b.onclick = () => setPersona(b.dataset.persona)));

  // ---------- menus, press-and-slide like Apple's: press a menu, slide to an item, let go ----------
  // Each menu: [text key, English, items]; each item: [text key, English, keys, run, optional id] or "-". The item's
  // id (else its text key) becomes `data-cmd`, and the menu's key `data-menu`, e.g. `.menu-pop [data-cmd="filter-curves"]`.
  const MENUS = () => [
    ["mFile", "File", [
      ["new", "New…", "Ctrl+N", () => $("newDialog").showModal()],
      ["open", "Open picture…", "Ctrl+O", () => (opener ? opener.pick() : $("file").click())],
      ["openRecent", "Open recent…", "", () => void opener?.recent($("recentBtn"))],
      ["placeChat", "Place from this chat…", "", () => void placeFrom("chat")],
      ["placeBank", "Place from everything made…", "", () => void placeFrom("bank")],
      ["fromProject", "Open from a game project…", "", () => void openProject()],
      ["openProject", "Open project…", "", () => $("projectFile").click()],
      "-",
      ["saveProject", "Save project", "Ctrl+S", () => saveProject()],
      ["export", "Export PNG", "Ctrl+Shift+E", () => exportPng()],
      ["exportSizes", "Export sizes…", "", () => openExportPresets()],
      ["exportLayers", "Export layers…", "", () => openLayerExport()],
      ...(fromChat ? [["toChat", "Send to the chat", "Ctrl+Enter", sendToChat]] : []),
      "-",
      ["openAffinity", "Open in Affinity", "", () => openInAffinity()],
    ]],
    ["mEdit", "Edit", [
      ["undo", "Undo", "Ctrl+Z", undo],
      ["redo", "Redo", "Ctrl+Y", redo],
      "-",
      ["clear", "Clear", "Del", clearSelection],
      "-",
      ["sizeH", "Picture size…", "Alt+Ctrl+I", openSize],
      ["h_cw", "Rotate 90° clockwise", "", () => turnImage("cw")],
      ["h_ccw", "Rotate 90° counter-clockwise", "", () => turnImage("ccw")],
      ["h_h", "Flip picture horizontally", "", () => turnImage("h")],
      ["h_v", "Flip picture vertically", "", () => turnImage("v")],
    ]],
    ["mSelect", "Select", [
      ["selAll", "Select all", "Ctrl+A", () => $("selAll").click()],
      ["selNone", "Deselect", "Ctrl+D", () => $("selNone").click()],
      ["selInvert", "Invert", "Ctrl+Shift+I", () => $("selInvert").click()],
    ]],
    ["mLayer", "Layer", [
      ["newLayer", "New layer", "Ctrl+Shift+N", () => $("addLayer").click()],
      ["duplicate", "Duplicate layer", "Ctrl+J", () => $("dupLayer").click()],
      ["hLayerClip", "Clip to the layer below", "Alt+Ctrl+G", toggleLayerClip],
      ["mergeDown", "Merge down", "Ctrl+E", () => $("mergeDown").click()],
      ["reName", "Refine edge…", "", () => { $("reBefore").checked = false; $("reDialog").showModal(); refinePreview(); }],
      ["flattenAll", "Flatten image", "", flattenAll],
      ["h_lh", "Flip layer horizontally", "", () => flipLayer("h")],
      ["h_lv", "Flip layer vertically", "", () => flipLayer("v")],
      "-",
      ["deleteLayer", "Delete layer", "", () => $("delLayer").click()],
    ]],
    ["mFilter", "Filter", [...$("filter").options].map((o) => [null, o.textContent, "", () => { $("filter").value = o.value; $("filter").dispatchEvent(new Event("change")); topTab("adjust"); }, `filter-${o.value}`])],
    ["mAi", "AI", [
      ["aiLayer", "New layer from words", "", () => { setPersona("ai"); $("prompt").focus(); }],
      ["aiInpaint", "Repaint the selection", "", () => { setPersona("ai"); $("prompt").focus(); }],
      ["aiUpscale", "Enlarge ×4", "", () => $("aiUpscale").click()],
      ["aiNoBg", "Remove background", "", () => $("aiNoBg").click()],
    ]],
    ["mView", "View", [
      ["zoomIn", "Zoom in", "Ctrl++", () => zoomBy(1.25)],
      ["zoomOut", "Zoom out", "Ctrl+-", () => zoomBy(0.8)],
      ["fit", "Fit", "Ctrl+0", fit],
      ["actual", "Actual size", "Ctrl+1", () => zoomBy(1 / cam.scale)],
    ]],
  ];
  function topTab(name) {
    document.querySelector(`[data-panel="top"] [data-tab="${name}"]`)?.click();
    // On a phone the dock is a sheet: open it on Colour / Adjustments (a menu pick such as Filter › Curves lands there).
    if (matchMedia("(max-width: 760px)").matches && !app.classList.contains("sheet-top")) sheet("top");
  }
  function zoomBy(k) {
    const r = view.getBoundingClientRect();
    const mx = r.width / 2, my = r.height / 2;
    const s = Math.min(32, Math.max(0.05, cam.scale * k));
    cam.x = mx - ((mx - cam.x) * s) / cam.scale;
    cam.y = my - ((my - cam.y) * s) / cam.scale;
    cam.scale = s;
    draw();
  }
  function flattenAll() {
    if (doc.layers.length < 2) return;
    remember(T("flattenAll", "Flatten image"));
    const flat = flatten();
    const l = makeLayer(T("background", "Background"));
    l.ctx.drawImage(flat, 0, 0);
    doc.layers = [l];
    doc.groups = [];
    doc.active = 0;
    renderLayers();
    draw();
  }
  let pop = null;
  function closeMenu() {
    pop?.remove();
    pop = null;
    document.querySelectorAll(".menu-btn.open").forEach((b) => b.classList.remove("open"));
  }
  function buildMenus() {
    const bar = $("menus");
    bar.textContent = "";
    for (const [key, en, items] of MENUS()) {
      const b = document.createElement("button");
      b.className = "menu-btn";
      // Stable names for scripts and the design-doc boards (the text changes with the language, the order may change).
      b.dataset.menu = key;
      b.textContent = T(key, en);
      const openMenu = () => {
        closeMenu();
        b.classList.add("open");
        pop = document.createElement("div");
        pop.className = "menu-pop";
        pop.setAttribute("role", "menu");
        for (const it of items) {
          if (it === "-") { pop.append(document.createElement("hr")); continue; }
          const [k, label, keys, run, id] = it;
          const item = document.createElement("button");
          item.setAttribute("role", "menuitem");
          if (id || k) item.dataset.cmd = id || k;
          const name = document.createElement("span");
          name.textContent = k ? T(k, label) : label;
          const kbd = document.createElement("kbd");
          kbd.textContent = keys;
          item.append(name, kbd);
          item.onclick = () => { closeMenu(); run(); };
          pop.append(item);
        }
        const r = b.getBoundingClientRect();
        pop.style.top = `${r.bottom + 2}px`;
        if (he) pop.style.right = `${innerWidth - r.right}px`;
        else pop.style.left = `${r.left}px`;
        document.body.append(pop);
      };
      // Press and slide: the menu opens on press; letting go over an item runs it.
      b.onpointerdown = (e) => {
        e.preventDefault();
        if (b.classList.contains("open")) return closeMenu();
        openMenu();
        const move = (ev) => {
          const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".menu-pop button");
          pop?.querySelectorAll("button").forEach((x) => x.classList.toggle("hot", x === el));
          const other = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".menu-btn");
          if (other && other !== b && !other.classList.contains("open")) other.dispatchEvent(new PointerEvent("pointerenter"));
        };
        const up = (ev) => {
          removeEventListener("pointermove", move);
          removeEventListener("pointerup", up);
          const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest(".menu-pop button");
          if (el) el.click();
        };
        addEventListener("pointermove", move);
        addEventListener("pointerup", up);
      };
      // While a menu is open, moving to another title opens that one (like a desktop menu bar).
      b.onpointerenter = () => { if (pop && !b.classList.contains("open")) openMenu(); };
      bar.append(b);
    }
  }
  addEventListener("pointerdown", (e) => { if (pop && !e.target.closest?.(".menu-pop, .menu-btn")) closeMenu(); });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (e.altKey && k === "i") { e.preventDefault(); return openSize(); }
    if (e.altKey && k === "g") { e.preventDefault(); return toggleLayerClip(); }
    const map = { n: () => (e.shiftKey ? $("addLayer").click() : $("newDialog").showModal()), s: saveProject, j: () => $("dupLayer").click(), e: () => (e.shiftKey ? exportPng() : $("mergeDown").click()), 0: fit, 1: () => zoomBy(1 / cam.scale), "=": () => zoomBy(1.25), "+": () => zoomBy(1.25), "-": () => zoomBy(0.8), i: () => (e.shiftKey ? $("selInvert").click() : undefined), enter: () => fromChat && ($("chatDialog").open ? $("chatDialog").close("ok") : sendToChat()) };
    if (map[k]) { e.preventDefault(); map[k](); }
  });

  // ---------- Affinity: open the picture there, bring the exported file back ----------
  let linked = null; // { name, mtime }
  async function openInAffinity() {
    const name = `${docName.replace(/[^\w .()-]/g, "_") || "picture"}.png`;
    try {
      const w = await kesher.call("files.write", { name, data: flatten().toDataURL("image/png") });
      const r = await kesher.call("files.openInAffinity", { name });
      linked = { name, mtime: w.mtime };
      msg(r.app === "affinity" ? T("affinityOpened", "Opened in Affinity. When you are done: File → Export → PNG, and save over the same file.") : T("affinityDefault", "Affinity is not on this computer, so the file opened in the usual picture app."));
    } catch (e) {
      msg(e.message, true);
    }
  }
  $("affinity").onclick = openInAffinity;
  setInterval(async () => {
    if (!linked) return;
    const st = await kesher.call("files.stat", { name: linked.name }).catch(() => null);
    if (st && st.mtime > linked.mtime + 500) $("linked").hidden = false;
  }, 2000);
  $("bringBack").onclick = async () => {
    if (!linked) return;
    try {
      const f = await kesher.call("files.read", { name: linked.name });
      const img = await loadImage(f.data);
      remember(T("hFromAffinity", "From Affinity"));
      const l = makeLayer(`Affinity · ${linked.name}`, img.naturalWidth, img.naturalHeight);
      l.ctx.drawImage(img, 0, 0);
      addLayer(l, doc.layers.length);
      linked.mtime = f.mtime;
      $("linked").hidden = true;
    } catch (e) {
      msg(e.message, true);
    }
  };

  // ---------- the chat the picture came from ("Edit" on a chat's picture) ----------
  let fromChat = null; // { conversationId, path, name } when opened from a chat
  async function openFromChat() {
    const input = await kesher.call("editor.input").catch(() => null);
    if (!input?.data) return;
    fromChat = input;
    void showEditIn();
    const img = await loadImage(input.data);
    docName = input.name.replace(/\.[^.]+$/, "") || "picture";
    $("docTab").textContent = input.name;
    newDoc(img.naturalWidth, img.naturalHeight, false);
    doc.layers[0].name = input.name;
    doc.layers[0].ctx.drawImage(img, 0, 0);
    // From another editor (a 3D model's texture): its UV layout as a guide layer on top, and the way back.
    if (input.guide) {
      const g = await loadImage(input.guide);
      const l = makeLayer(T("uvGuide", "UV guide (not saved)"));
      l.ctx.drawImage(g, 0, 0, doc.w, doc.h);
      l.opacity = 0.6;
      l.guide = true;
      doc.layers.push(l);
      // Painting goes on a layer of its own between the texture and the guide.
      const paint = makeLayer(T("paintLayer", "Paint"));
      doc.layers.splice(1, 0, paint);
      doc.active = 1;
    }
    renderLayers();
    draw();
    if (input.returnTo) {
      $("toBack").hidden = false;
      $("toBack").querySelector("b").textContent = T(`back_${input.returnTo.plugin}`, input.returnTo.plugin === "model-editor" ? "Back to the 3D model" : "Back");
      msg(T("fromModel", "The model's texture. When you are done: \"Back to the 3D model\"."));
    } else {
      $("toChat").hidden = false;
      msg(T("fromChat", "Opened from the chat"));
    }
  }
  /**
   * "Edit in…" (the editors' hand-off, editor-handoff.ts): only entries whose tool exists on this computer are shown;
   * "Make a 3D model from this" needs a picture-to-3D flow, so without one the whole button stays hidden.
   */
  async function showEditIn() {
    const caps = await kesher.call("editor.capabilities").catch(() => ({}));
    if (!caps.image3d) return;
    $("editIn").hidden = false;
    $("editIn").onclick = async () => {
      const am = await import("./add-media.js");
      am.setHebrew(he);
      am.openMenu($("editIn"), T("editInT", "Opens the other editor; \"Return to…\" there brings you back"), [
        { icon: "🧊", label: T("make3d", "Make a 3D model from this"), hint: T("make3dHint", "one object, on your computer"), run: () => void make3d() },
      ]);
    };
  }
  /** The picture as it is now, turned into a 3D model that opens in the 3D editor, with "Return to the picture editor" there. */
  async function make3d() {
    busy(T("making3d", "Making the 3D model… (several minutes, on your computer)"));
    try {
      const r = await kesher.call("editor.make3d", { name: `${docName}-for-3d.png`, data: flatten().toDataURL("image/png") });
      if (r?.downloading) msg(T("model3dDownloading", "The 3D model is downloading (see the downloads circle); try again when it is done."));
    } catch (e) {
      msg(e.message, true);
    } finally {
      busy("");
    }
  }
  $("toBack").onclick = async () => {
    if (!fromChat?.returnTo) return;
    busy(T("sending", "Sending…"));
    try {
      await kesher.call("editor.handBack", { name: `${docName}-edited.png`, data: flatten().toDataURL("image/png") });
    } catch (e) {
      msg(e.message, true);
    } finally {
      busy("");
    }
  };
  function sendToChat() {
    if (!fromChat) return;
    $("chatThumb").src = flatten().toDataURL("image/png");
    $("chatDialog").showModal();
    $("chatText").focus();
  }
  $("toChat").onclick = sendToChat;
  $("chatDialog").addEventListener("close", async () => {
    if ($("chatDialog").returnValue !== "ok") return;
    busy(T("sending", "Sending…"));
    try {
      await kesher.call("chat.sendFile", { name: `${docName}-edited.png`, data: flatten().toDataURL("image/png"), text: $("chatText").value.trim() });
      $("chatText").value = "";
    } catch (e) {
      msg(e.message, true);
    } finally {
      busy("");
    }
  });

  // ---------- the task bar under the selection ----------
  // Empty means Photoshop's "Generative fill" with no words: fill the area so it matches what is around it.
  const FILL = "fill this area so it matches its surroundings seamlessly, same light and texture";
  $("taskbar").onsubmit = (e) => {
    e.preventDefault();
    $("prompt").value = $("taskPrompt").value.trim() || FILL;
    $("aiInpaint").click();
  };
  // ×3: three versions to step through with ‹ 1/3 › (Photoshop's), then Keep.
  $("task3").onclick = () => {
    $("prompt").value = $("taskPrompt").value.trim() || FILL;
    inpaint($("prompt").value, 3);
  };
  $("taskClear").onclick = () => clearSelection();
  $("taskDone").onclick = () => $("selNone").click();

  // ---------- phone: the bottom bar, and the dock as a sheet ----------
  const app = $("app");
  function sheet(name) {
    const open = app.classList.contains(`sheet-${name}`);
    app.classList.remove("sheet", "sheet-layers", "sheet-ai", "sheet-top");
    if (!open) app.classList.add("sheet", `sheet-${name}`);
    document.querySelectorAll(".phonebar [data-sheet]").forEach((b) => b.classList.toggle("on", !open && b.dataset.sheet === name));
  }
  document.querySelectorAll(".phonebar [data-sheet]").forEach((b) => (b.onclick = () => sheet(b.dataset.sheet)));
  document.querySelectorAll(".phonebar [data-phone]").forEach((b) => (b.onclick = () => {
    const what = b.dataset.phone;
    if (what === "fit") return fit();
    // Select: rectangle, then lasso, then magic wand, then rectangle again.
    setTool(what === "select" ? (tool === "rect" ? "lasso" : tool === "lasso" ? "wand" : "rect") : what === "crop" || what === "text" || what === "shape" ? what : "brush");
  }));

  // ---------- "?": the shortcuts ----------
  const KEYS = [["U", "hShape", "Shape (Shift: square, circle, 45°)"], ["T", "hText", "Text"], ["B", "hBrush", "Brush"], ["E", "hEraser", "Eraser"], ["M", "rect", "Rectangle selection"], ["L", "lasso", "Lasso"], ["W", "hWand", "Magic wand"], ["V", "hMove2", "Move"], ["C", "crop", "Crop"], ["G", "hFill", "Fill"], ["R", "hGradient", "Gradient on the layer mask"], ["S / J", "hRetouch", "Clone stamp / Spot healing (the mode is in the bar)"], ["F", "hLiquify", "Liquify (push, bloat, pucker, twirl)"], ["I", "picker", "Color picker"], ["H / Space", "hand", "Pan"], ["[  ]", "size", "Size"], ["X", "swap", "Swap colors"], ["Ctrl+Z / Ctrl+Y", "undo", "Undo / redo"], ["Ctrl+A / Ctrl+D", "selAll", "Select all / deselect"], ["Ctrl+J", "duplicate", "Duplicate layer"], ["Ctrl+E", "mergeDown", "Merge down"], ["Ctrl+S", "saveProject", "Save project"], ["Ctrl+Shift+E", "export", "Export PNG"], ["Ctrl+0", "fit", "Fit"], ["Ctrl+Enter", "toChat", "Send to the chat"], ["Del", "clear", "Clear"]];
  function showKeys() {
    $("keysTable").replaceChildren(...KEYS.map(([k, key, en]) => {
      const tr = document.createElement("tr");
      const a = document.createElement("td");
      const kbd = document.createElement("kbd");
      kbd.textContent = k;
      a.append(kbd);
      const b = document.createElement("td");
      b.textContent = T(key, en);
      tr.append(a, b);
      return tr;
    }));
    $("keysDialog").showModal();
  }
  $("keysBtn").onclick = showKeys;
  addEventListener("keydown", (e) => {
    if (e.key === "?" && !e.target.closest?.("input, textarea, select")) showKeys();
  });

  // ---------- start ----------
  buildMenus();
  renderHistory();
  kesher.call("storage.get", { key: "persona" }).then((p) => p && setPersona(p)).catch(() => undefined);
  kesher.call("info").then((i) => {
    he = i.locale === "he";
    openFile?.setHebrew(he);
    if (!he) return;
    buildMenus();
    renderHistory();
    document.documentElement.dir = "rtl";
    document.querySelectorAll("[data-t]").forEach((el) => (el.textContent = T(el.dataset.t, el.textContent)));
    document.querySelectorAll("[data-tp]").forEach((el) => (el.placeholder = T(el.dataset.tp, el.placeholder)));
    buildFxKinds();
    document.querySelectorAll("[data-tt]").forEach((el) => { el.title = T(el.dataset.tt, el.title); el.setAttribute("aria-label", el.title); });
    const OPT = { brightness: "בהירות", contrast: "ניגודיות", saturate: "רוויה", "hue-rotate": "גוון", blur: "טשטוש", grayscale: "שחור-לבן", sepia: "ספיה", invert: "היפוך", sharpen: "חידוד", curves: "עקומות", shadows: "צללים (הארה)", highlights: "אורות (שחזור)", vibrance: "חיוניות צבע", warmth: "חום (חם / קר)", autotone: "טון אוטומטי", autocolor: "צבע אוטומטי", autowhite: "איזון לבן אוטומטי", "denoise-median": "הפחתת רעש (חציון, כתמים)", "denoise-bilateral": "הפחתת רעש (שומר קצוות)", autostraighten: "יישור אוטומטי", "source-over": "רגיל", multiply: "הכפלה", screen: "מסך", overlay: "שכבת-על", darken: "הכהיה", lighten: "הבהרה", "color-dodge": "הבהרת צבע", "color-burn": "צריבת צבע", "soft-light": "אור רך", difference: "הפרש", color: "צבע", luminosity: "בהירות אור" };
    document.querySelectorAll("#filter option, #blend option").forEach((o) => (o.textContent = OPT[o.value] ?? o.textContent));
    const RANGE_HE = { reds: "אדומים", yellows: "צהובים", greens: "ירוקים", cyans: "טורקיזים", blues: "כחולים", magentas: "מג׳נטה" };
    document.querySelectorAll("#ranges [data-range]").forEach((b) => b.dataset.range && b.setAttribute("aria-label", RANGE_HE[b.dataset.range]));
    $("ranges").setAttribute("aria-label", T("rangeGroup", "Colour range"));
    const CH_HE = { rgb: "כל הצבעים", r: "אדום", g: "ירוק", b: "כחול" };
    document.querySelectorAll("#curveChans [data-ch]").forEach((b) => b.setAttribute("aria-label", CH_HE[b.dataset.ch]));
    $("curveChans").setAttribute("aria-label", T("curveChan", "Channel"));
    $("curve").setAttribute("aria-label", T("curveAria", "Curve: tap to add a point, drag to move it, drag it out or double-tap to remove it"));
    if (doc.layers[0]) doc.layers[0].name = T("background", "Background");
    renderLayers();
  }).catch(() => undefined);
  new ResizeObserver(resize).observe(stage);
  setTool("brush");
  newDoc(1024, 1024, true);
  requestAnimationFrame(() => { resize(); fit(); });
  openFromChat().then(() => fromChat && buildMenus()).catch((e) => msg(e.message, true));
})();
