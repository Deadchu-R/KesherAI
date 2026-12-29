// KesherAI's video editor, stage 1 (docs/RESEARCH_LOG.md → "The video editor's screen"): a magnetic main track of
// stretches of one source video, split / trim / delete / move with the keys editors know, played back as the edit,
// and exported by FFmpeg on the computer (video.cut). A plugin page with no build step: it talks to KesherAI only
// through window.kesher (kesher.js).
/* global File, window, performance, document, kesher, Blob, URL, requestAnimationFrame, addEventListener, setTimeout, clearTimeout, ResizeObserver, CanvasRenderingContext2D, FileReader, Option, getComputedStyle, setInterval, clearInterval, removeEventListener */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);

  // ---------- words (English / Hebrew) ----------
  const HE = {
    editIn: "✎ ערוך ב…", editInT: "פותח את העורך השני; \"חזרה ל…\" שם מחזירה אותך", editAudio: "ערוך סאונד בעורך הסאונד", editAudioHint: "חוזר אל ציר הזמן",
    kMark: "סמן כאן / הסמן הקודם / הבא", kRange: "התחלת / סוף הטווח כאן", kRangeDel: "חיתוך הטווח, הרווח נסגר",
    duckAtk: "יורדת תוך", duckRel: "חוזרת תוך",
    markH: "סמנים וטווח", markAdd: "◆ סמן", rangeIn: "⟦ התחלה", rangeOut: "סוף ⟧", rangeDel: "מחק טווח", snapL: "🧲 להידבק לקצוות ולסמנים",
    markNone: "אין סמן כאן", markNoMore: "אין עוד סמנים", rangeNone: "סמן התחלה וסוף של טווח (I, O)", rangeInfo: (a, b) => `טווח ${a} עד ${b} (${(b - a).toFixed(1)} שנ׳)`, sec: "שנ׳", trimLen: "אורך", rangeGone: (n) => `נמחקו ${n} שניות והרווח נסגר (Ctrl+Z מבטל)`, rangeMiss: "הטווח לא נוגע בעריכה",
    rampL: "עקומת מהירות", rampNone: "בחירה…", rampOwn: "ציור ביד…", rampHint: "הקשה מוסיפה נקודה, גרירה מזיזה, הקשה כפולה מסירה. למעלה = מהר יותר.", rampApply: "החל את העקומה", rampFlat: "קו ישר", rampClose: "סגור", rampFlatMsg: "העקומה ישרה: קודם הזיזו נקודה", rampDone: (n) => `עקומת מהירות הוחלה: ${n} חלקים (Ctrl+Z מבטל)`,
    addB: "＋ הוסף", addS: "הוסף", addAt: "נכנס במקום הסמן", fromDevice: "מהמחשב / מהטלפון", fromChat: "מהקבצים של הצ׳אט", fromBank: "מבנק היצירות", fromProject: "מפרויקט משחק", dragToo: "גם גרירה", picClip: "תמונה כקליפ", speedL: "מהירות", clipVol: "עוצמה", picWords: "תמונה ממילים", picWordsHint: "מודל התמונות, 5 שנ׳", picWordsAsk: "מה לצייר? (למשל: שקיעה מעל הים, בסגנון קולנועי)", picMaking: "מצייר… (דקה-שתיים)", textOver: "טקסט על הסרטון", textHint: "מהסמן, 3 שנ׳", textAsk: "מה לכתוב?", textLane: "🔤 טקסט", textDrag: "גרירה: מתי הוא מופיע · לחיצה כפולה: עריכה", textStyle: "סגנון", sBox: "רקע כהה", sPlain: "קו מתאר", sBig: "גדול", pBottom: "למטה", pCenter: "באמצע", pTop: "למעלה", textDel: "מחיקת הטקסט", textPos: "מיקום", textFont: "גופן", fSans: "נקי", fSerif: "קלאסי", fMono: "מכונת כתיבה", textSize: "גודל", zAuto: "לפי הסגנון", zS: "קטן", zM: "בינוני", zL: "גדול", textStart: "מ- (שנ׳)", textEnd: "עד (שנ׳)", noMusicYet: "קודם בוחרים מוזיקה (מוזיקה בצד)", musicHere: "המוזיקה מתחילה כאן", kMusic: "מוזיקה מכאן", dip: "דהייה לשחור בין הקליפים", titleCard: "כרטיס כותרת", freeze: "הקפאת פריים", aiClip: "✦ עם AI…", aiH: "הקליפ הזה, עם AI", aiPicture: "תמונה ממילים במקומו (מודל התמונות, דקה-שתיים)", aiRestyle: "השוט הזה בסגנון אחר (הפריים שלו, מצויר מחדש)", aiContinue: "המשך את השוט הזה (הפריים האחרון שלו בתנועה, דרך הצ׳אט; נכנס אחריו)", aiVideo: "קליפ וידאו ממילים במקומו (דרך הצ׳אט, כמה דקות; נכנס לבד)", aiWhat: "מה זה צריך להיות?", aiGo: "צור", aiNoWords: "כתוב מה זה צריך להיות", aiWaiting: "ביקשתי מהצ׳אט; הקליפ ייכנס לבד כשיהיה מוכן (כמה דקות)", aiLate: "הקליפ לא הגיע תוך 20 דקות; הוסף אותו מקבצי הצ׳אט כשיגיע", saveFrame: "שמירת הפריים כתמונה", saveFrameHint: "לצ׳אט ולבנק", frameSaved: "הפריים נשמר בקבצי הצ׳אט (ובבנק)", freezeHint: "הפריים כאן, 2 שנ׳", freezeNone: "קודם שמים את הסמן על קליפ וידאו", titleHint: "טקסט על רקע, 3 שנ׳", titleAsk: "מה לכתוב בכרטיס?", picHint: "5 שנ׳, מקצרים בקיצוץ", addedClip: (n) => `נוסף: ${n}`, needChat: "כדי להוסיף קליפים, פתח את עורך הווידאו מצ׳אט", startVideo: "התחל מסרטון: תמונה נכנסת אחרי שיש וידאו", cantPlay: "את הסרטון הזה אי אפשר לנגן כאן",
    export: "ייצוא", toChat: "שלח לצ'אט", empty: "פתח וידאו מצ'אט: \"עריכה בעורך הווידאו\" בתצוגה שלו.", clipH: "הקליפ הנבחר",
    split: "✂ פיצול", delete: "⌫ מחיקה", trimStart: "⇤ קיצוץ התחלה", trimEnd: "קיצוץ סוף ⇥", moveLeft: "◀ הזזה", moveRight: "הזזה ▶",
    soonH: "בקרוב", soon: "התמלול (מוחקים מילים כדי לחתוך), כתוביות מהדיבור, ו\"מה לעשות כאן?\" עם מודל הווידאו.",
    kHomeEnd: "התחלה / סוף", videoTrack: "וידאו", musicTrack: "🎵 מוזיקה", musicH: "🎵 מוזיקה", musicNone: "＋ מהצ'אט…", musicFile: "מהמכשיר…", musicVol: "עוצמה", fadeIn: "הופעה", fadeOut: "היעלמות", duck: "להנמיך כשמדברים", musicRemove: "✕", duckDepth: "עומק ההנמכה", duckThr: "רגישות לקול", textColor: "צבע", textOutline: "קו מתאר", textAnim: "אנימציה", aFade: "עמעום", aNone: "בלי", aRise: "עולה", aDrop: "יורד", aType: "מכונת כתיבה", aLetters: "אות אחרי אות", tkValueL: "ערך במיקום הנגן", textSpeed: "מהירות", spFast: "מהירה", spNormal: "רגילה", spSlow: "איטית", cWhite: "לבן", cYellow: "צהוב", cRed: "אדום", cCyan: "תכלת", cGreen: "ירוק", cBlack: "שחור", oAuto: "לפי הסגנון", oNone: "בלי", oThin: "דק", oThick: "עבה", zXS: "זעיר", zXL: "ענק", musicPickL: "מוזיקה מהצ'אט", musicAdding: "מוסיף את המוזיקה לצ'אט…", musicDrag: "גרירה: מאיפה המוזיקה מתחילה", noMusic: "אין קבצי שמע בצ'אט", hint: "Space נגן · J/K/L · S פיצול · Q/W קיצוץ · Delete · המסלול הראשי סוגר רווחים",
    splitS: "פיצול", trimS: "התחלה", trimE: "סוף", deleteS: "מחיקה", playS: "נגן",
    toChatH: "שליחה לצ'אט", toChatMsg: "הודעה איתו (לא חובה)", cancel: "ביטול", send: "שלח", keysH: "קיצורים (כמו ב-Premiere וב-CapCut)", close: "סגור",
    withCaptions: "כתוביות מהתמלול (קובץ srt. לצידו)", transcriptH: "תמלול", transcribe: "תמלל", transcriptHint: "לחיצה על שורה מעבירה אליה; ✂ חותך מהווידאו את מה שנאמר בה. Whisper רץ במחשב שלך.", wordsS: "קליפ",
    transcribing: "מתמלל במחשב… (whisper)", burnCaptions: "וגם לצרוב אותן בתמונה (לטלפונים ולרשתות)", capSize: "גודל כתוביות", capS: "קטן", capM: "בינוני", capL: "גדול", capColor: "צבע", capWhite: "לבן", capYellow: "צהוב", capCyan: "תכלת", capGreen: "ירוק", capPos: "מיקום", capBottom: "למטה", capMiddle: "באמצע", capTop: "למעלה", capBox: "תיבה כהה מאחור", capKaraoke: "הדגשת כל מילה כשאומרים אותה", capKaraokeNo: "בתמלול הזה אין זמנים למילים, ולכן הכתוביות ייצרבו רגילות.", capKaraokeYes: "יש זמני מילים: המילה שנאמרת תודגש בצהוב (בלבן על קו צהוב).", capSample: "ככה ייראו הכתוביות", shape: "צורה", shapeKeep: "כמו שהיא", shape916: "9:16 (טלפון, רילס, טיקטוק)", shape11: "1:1 (ריבוע)", shape45: "4:5 (פוסט באינסטגרם)", shape169: "16:9 (רחב)", transHint: "נראה בנגן בכל חיתוך, וגם בייצוא", between: "בין הקליפים", tCut: "חיתוך", intoL: "כניסה לקליפ", intoAll: "כמו בין כל הקליפים", tDip: "דהייה לשחור", tDissolve: "המסה", tFade: "מעבר הדרגתי", tWhite: "דרך לבן", tSlide: "החלקה", tWipe: "ניגוב", tCircle: "עיגול", tZoom: "זום פנימה", tPixel: "פיקסלים", dup: "⧉ שכפול", kDup: "שכפול הקליפ", outSize: "גודל", sizeKeep: "כמו שהוא", outQuality: "איכות", qHigh: "גבוהה", qNormal: "רגילה", qSmall: "קובץ קטן", scenes: "🎬 פיצול במעברי שוט", findingScenes: "מחפש מעברי שוט… (FFmpeg במחשב)", noScenes: "לא נמצאו מעברי שוט", scenesDone: (n) => `פוצל ב-${n} מעברי שוט`, quietCut: "🔇 חיתוך שקטים (לפי עוצמת הקול)", findingQuiet: "מחפש קטעים שקטים… (FFmpeg במחשב)", noQuiet: "אין קטעים שקטים ארוכים", quietDone: (n) => `נחתכו ${n} קטעים שקטים`, quietMarked: (n) => `סומנו ${n} קטעים שקטים`, quietSel: (n) => `מחק ${n} מסומנים`, quietAll: "סמן הכל", quietNone: "בטל סימון", quietClear: "נקה סימונים", quietDel: "מחק קטע שקט", quietTog: "סמן / בטל סימון", quietHint: "הקטעים השקטים מסומנים בציר הזמן. הקש על קטע כדי לסמן או לבטל, ומחק את מה שנשאר מסומן.", silences: (n) => `סמן ${n} שתיקות ארוכות`, noSilences: "אין שתיקות ארוכות",
    soundTrack: "סאונד", newSound: "סאונד חדש", openingSound: "מוציא את הסאונד לעורך הסאונד…", dbl: "לחיצה כפולה: עריכה בעורך הסאונד (כלי נגינה, קולות…)", replaced: "הסאונד הוחלף מעורך הסאונד",
    voiceH: "ניקוי קול", voiceNoise: "רעש רקע", vOff: "כבוי", vLight: "קל", vStrong: "חזק", voiceRumble: "חיתוך רעש נמוך (המהום)", voiceLevel: "איזון עוצמת הקול", voiceDeess: "ריכוך צלילי ס' חדים", voiceNote: "נשמע בייצוא, לא בנגן.",
    cropH: "יישור וחיתוך", pCropZ: "גודל חלון החיתוך", pCropX: "חיתוך: לרוחב", pCropY: "חיתוך: לגובה", cropAngle: "זווית", cropS0: "הכול", cropL: "שמאל", cropT: "למעלה", cropR: "ימין", cropB: "למטה", cropFit: "מלא, בלי פינות ריקות", cropDrag: "גרירה על התמונה",
    ovL: "להזיז איתם טקסטים, מוזיקה וסימונים כשמקצרים או גוזרים טווח", trimDragS: "גרור כדי לקצר את ההתחלה", trimDragE: "גרור כדי לקצר את הסוף", rollL: "גלגול: להזיז את החיתוך ולשמור על האורך", slipL: "החלקה פנימית: גרור קליפ כדי להזיז מה שהוא מראה (Alt)", slideL: "החלקה: גרור קליפ בין שני קליפים ושמור על האורך (Shift)",
    markName: "שם", markChapters: "לשמור את הסמנים כפרקים בסרטון", markUnnamed: "סמן ללא שם",
    orientH: "סיבוב והיפוך", orL: "⟲ שמאלה", orR: "⟳ ימינה", orFH: "⇋ מראה", orFV: "⇅ הפוך", orLT: "סיבוב שמאלה", orRT: "סיבוב ימינה", orFHT: "מראה ימין־שמאל", orFVT: "היפוך למעלה־למטה", opacityH: "שקיפות", colorH: "צבע", colorReset: "איפוס", colB: "בהירות", colC: "ניגודיות", colS: "רוויה", gradeH: "גלגלי צבע", wLift: "צללים", wGamma: "גוונים בינוניים", wGain: "הארות", wLiftL: "Lift: צללים", wGammaL: "Gamma: גוונים בינוניים", wGainL: "Gain: הארות", lutH: "LUT", lutL: "LUT", lutNone: "בלי LUT", lutAdd: "+ ‎.cube", lutDel: "הסר LUT מהפרויקט", lutNote: "ה-LUT מופיע בנגן ובסרטון המיוצא", lutBad: "קובץ ה-LUT לא תקין (נדרש LUT תלת־ממדי בפורמט cube)", lutFull: "אפשר עד 4 LUT בפרויקט", lutBig: "ה-LUT גדול מדי", pScale: "גודל", colKey: "◆ מפתחות צבע", colUnkey: "הפסק אנימציה", duckKey: "◆ מפתח עומק", duckClear: "נקה מפתחות", pX: "מיקום אופקי", pY: "מיקום אנכי", propL: "מה להנפיש", keyAdd: "◆ מפתח", keyDel: "✕ מפתח", keyEase: "מהמפתח הזה", eLinear: "ישר", eEase: "חלק", eHold: "מחזיק", opacityL: "שקיפות", curveL: "מפתחות השקיפות", opacityKeyed: (n) => `${n} מפתחות שקיפות`,
    clip: "קליפ", of: "מתוך", length: "אורך", from: "מ-", cutting: "חותך במחשב… (FFmpeg)", saved: "נשמר בתיקיית הצ'אט:", tooShort: "קצר מדי לפיצול כאן",
    nothing: "אין קליפ מתחת לראש הניגון", summary: (n, len) => `${n} קליפים · ${len}`, loading: "טוען את הווידאו…",
    cutLine: "לחתוך את זה מהווידאו", kPlay: "נגן / עצור", kJkl: "אחורה 5 שנ׳ / עצור / קדימה (פעמיים = מהר)", kFrame: "פריים", kSec: "שנייה", kSplit: "פיצול בראש הניגון", kTrim: "קיצוץ ההתחלה / הסוף עד ראש הניגון", kDel: "מחיקת הקליפ (הרווח נסגר)", kUndo: "ביטול / ביצוע שוב", kZoom: "זום בציר הזמן", kMove: "הזזת הקליפ שמאלה / ימינה",
  };
  let he = false;
  const T = (k, en) => (he && HE[k]) || en;

  // ---------- the edit: stretches of the source, in order ----------
  const video = $("video");
  // The new sound from the sound editor plays in step with the video (which is muted then).
  const newAudio = document.createElement("audio");
  video.addEventListener("play", () => { if (soundPath) { newAudio.currentTime = video.currentTime; newAudio.playbackRate = video.playbackRate; newAudio.play().catch(() => undefined); } });
  video.addEventListener("pause", () => newAudio.pause());
  video.addEventListener("seeked", () => { if (soundPath) newAudio.currentTime = video.currentTime; });
  let source = null; // { name, duration }
  let clips = []; // [{ id, from, to, m? }] in seconds of their file (m: which of `media`; none = the opened video)
  // The files in the edit: [0] the video the editor opened, then the clips added with ＋ Add (videos, pictures).
  let media = []; // [{ path, kind: "video" | "image", url, duration, name }]
  const mOf = (c) => c?.m ?? 0;
  let loadedM = 0; // which file the <video> holds
  let switching = false;
  let lastT = 0;
  const still = document.createElement("img");
  still.className = "still";
  still.alt = "";
  still.hidden = true;
  video.after(still);
  // The transition's preview (the export's tpad + xfade, seen in the player): the last frame of the clip that ends,
  // laid over the next one and taken away the chosen way over the chosen time.
  const veil = document.createElement("canvas");
  veil.className = "veil";
  veil.hidden = true;
  still.after(veil);
  function showTransition(next) {
    const own = next?.into;
    const kind = own ? (own.kind === "cut" ? "" : own.kind) : $("trans").value;
    if (!kind) return;
    const from = still.hidden ? video : still;
    const w = from.videoWidth || from.naturalWidth, h = from.videoHeight || from.naturalHeight;
    if (!w || !h) return;
    veil.width = w;
    veil.height = h;
    veil.getContext("2d").drawImage(from, 0, 0, w, h);
    const d = (own?.seconds ?? Number($("transSec").value)) * 1000 / rate;
    const end = {
      dip: [{ opacity: 1, filter: "brightness(1)" }, { opacity: 1, filter: "brightness(0)", offset: 0.5 }, { opacity: 0, filter: "brightness(0)" }],
      fadewhite: [{ opacity: 1, filter: "brightness(1)" }, { opacity: 1, filter: "brightness(3)", offset: 0.5 }, { opacity: 0, filter: "brightness(3)" }],
      slideleft: [{ transform: "translateX(0)" }, { transform: "translateX(-100%)" }],
      wipeleft: [{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(0 100% 0 0)" }],
      circleopen: [{ clipPath: "circle(150% at 50% 50%)" }, { clipPath: "circle(0% at 50% 50%)" }],
      zoomin: [{ transform: "scale(1)", opacity: 1 }, { transform: "scale(1.6)", opacity: 0 }],
      pixelize: [{ filter: "blur(0)", opacity: 1 }, { filter: "blur(18px)", opacity: 0 }],
    }[kind === "fadeblack" ? "dip" : kind] ?? [{ opacity: 1 }, { opacity: 0 }];
    veil.hidden = false;
    veil.getAnimations().forEach((a) => a.cancel());
    veil.animate(end, { duration: d, easing: "ease-in-out", fill: "forwards" }).onfinish = () => (veil.hidden = true);
  }
  /** Shows a file of the edit: a video in the player (loaded if it is another one), a picture over it. */
  async function setMedia(m) {
    const md = media[m];
    if (!md) return;
    if (md.kind === "image") { still.src = md.url; still.hidden = false; video.style.visibility = "hidden"; video.pause(); return; }
    still.hidden = true;
    video.style.visibility = "";
    if (loadedM !== m) {
      switching = true;
      loadedM = m;
      video.src = md.url;
      await new Promise((resolve) => { video.onloadedmetadata = resolve; video.onerror = resolve; });
      switching = false;
    }
    // The sound editor's new sound belongs to the opened video only.
    video.muted = m === 0 && !!soundPath;
    if (m !== 0) newAudio.pause();
  }
  let chosen = -1;
  let now = 0; // the playhead, in seconds of the edit
  let nextId = 1;
  let zoom = 40; // px per second
  const undoStack = [];
  const redoStack = [];
  const LAB = 56; // the track label's width
  const KF = window.KKeyframes; // the clips' keys: opacity, scale, x, y (keyframes.js)
  let prop = "opacity"; // the property the inspector edits (a key of KF.PROPS)
  const PR = () => KF.PROPS[prop];
  let keySel = -1; // the chosen key of the chosen clip
  let keyClip = 0; // the clip that key belongs to
  let cropEdit = false; // the crop box is shown over the picture ("Drag on the picture")
  let sliding = false; // one undo step for a whole drag of the slider

  // A clip's speed (CapCut's Speed: 0.25× to 4×): it lasts its stretch of the file divided by its speed.
  const spd = (c) => c?.speed ?? 1;
  const len = (c) => (c.to - c.from) / spd(c);
  const total = () => clips.reduce((s, c) => s + len(c), 0);
  /** Where the edit's time t is: which clip, and the time in the source. */
  function locate(t) {
    let at = 0;
    for (let i = 0; i < clips.length; i++) {
      const l = len(clips[i]);
      if (t < at + l || i === clips.length - 1) return { i, src: clips[i].from + Math.min(l, Math.max(0, t - at)) * spd(clips[i]), start: at };
      at += l;
    }
    return { i: -1, src: 0, start: 0 };
  }
  /**
   * The keys (opacity, scale, x, y) of clip `c` for the part of it from `a` to `b` seconds (as played), moved to start
   * at 0, as an object to spread into a clip (only the properties the clip has keys for). Used when a clip is split or trimmed.
   */
  const keysOf = (c, a, b) => Object.fromEntries(Object.entries(window.KKeyframes.PROPS).filter(([n]) => c[n]?.length).map(([n, r]) => [n, window.KKeyframes.slice(c[n], a, b, r.min, r.max)]));
  const startOf = (i) => clips.slice(0, i).reduce((s, c) => s + len(c), 0);
  const fmt = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

  /** Texts, the music's start, the ducking points and the markers as one copy: undo gives them back after a trim or a ripple delete moved them. */
  const overlaySnap = () => ({ t: JSON.parse(JSON.stringify(texts)), m: music ? music.start : null, mc: music?.cuts, k: duckKeys.map((k) => ({ ...k })), mk: markers.map((m) => ({ ...m })) });
  /** Puts a copy made by {@link overlaySnap} back (the copy itself is not kept, so it can be used again). */
  function overlaysRestore(o) {
    texts = JSON.parse(JSON.stringify(o.t));
    if (music && o.m !== null) { music.start = o.m; music.cuts = o.mc; }
    duckKeys = o.k.map((k) => ({ ...k }));
    markers = o.mk.map((m) => ({ ...m }));
    if (chosenText !== null && !texts.some((x) => x.id === chosenText)) { chosenText = null; showTextTools(); }
    syncDuckKeys();
  }
  /** The state undo and redo keep: the clips, and the texts and music too when `withOverlays` (the step moved them). */
  const undoState = (withOverlays) => JSON.stringify({ c: clips, o: withOverlays ? overlaySnap() : undefined });
  /** Saves a step for undo; pass true when this step also moves texts and music (a ripple), so undo puts them back. */
  function remember(withOverlays = false) {
    undoStack.push(undoState(withOverlays));
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
  }
  function undo() {
    if (!undoStack.length) return;
    const s = JSON.parse(undoStack.pop());
    redoStack.push(undoState(!!s.o));
    clips = s.c;
    if (s.o) overlaysRestore(s.o);
    after();
  }
  function redo() {
    if (!redoStack.length) return;
    const s = JSON.parse(redoStack.pop());
    undoStack.push(undoState(!!s.o));
    clips = s.c;
    if (s.o) overlaysRestore(s.o);
    after();
  }
  /**
   * Moves the texts, the music's start, the ducking points and the markers of `base` (an {@link overlaySnap}) along with a change of the edit's
   * length (window.KTimeline.moveSpans / mapTime); with the "move along" tick off, or no change, they go back to `base`. A text that
   * falls wholly inside a cut range is removed (undo gives it back).
   */
  function moveOverlays(base, ch) {
    if (!ch || !$("ovOn").checked) return overlaysRestore(base);
    const K = window.KTimeline;
    overlaysRestore(base);
    const moved = K.moveSpans(texts, ch);
    texts = texts.map((x, j) => moved[j]).filter(Boolean);
    if (music) {
      // A deleted range under the music takes that stretch of the music with it (not a trim drag).
      if (ch.cutsMusic) music.cuts = K.cutMusic(music.cuts, music.start, music.duration, ch.lo, ch.hi);
      music.start = Math.min(K.mapTime(music.start, ch), Math.max(0, total() - 0.5));
    }
    duckKeys = duckKeys.map((k) => ({ ...k, t: K.mapTime(k.t, ch) })).filter((k, j, a) => !a.slice(j + 1).some((n) => n.t === k.t));
    if (chosenText !== null && !texts.some((x) => x.id === chosenText)) { chosenText = null; showTextTools(); }
    markers = K.moveMarkers(markers, ch);
    syncDuckKeys();
  }
  function after() {
    chosen = Math.min(chosen, clips.length - 1);
    now = Math.min(now, Math.max(0, total() - 0.01));
    seek(now);
    render();
  }

  // ---------- editing ----------
  function split() {
    const { i, src } = locate(now);
    const c = clips[i];
    if (!c || src - c.from < 0.1 || c.to - src < 0.1) return msg(T("tooShort", "Too short to split here"), true);
    remember();
    const cut = (src - c.from) / spd(c);
    clips.splice(i, 1, { ...c, id: nextId++, from: c.from, to: src, ...keysOf(c, 0, cut) }, { ...c, id: nextId++, from: src, to: c.to, ...keysOf(c, cut, len(c)) });
    chosen = i + 1;
    render();
  }
  /**
   * A clip for each shot: the video's shot changes (FFmpeg's scene score, on the computer) split the clips that hold
   * them, in source time, so it works after other edits too.
   */
  async function splitScenes() {
    busy(T("findingScenes", "Finding the shot changes… (FFmpeg on your computer)"));
    try {
      const times = await kesher.call("video.scenes", { threshold: 0.3 });
      let n = 0;
      const next = [];
      for (const c of clips) {
        if (mOf(c)) { next.push(c); continue; }
        let from = c.from;
        for (const t of times) if (t > from + 0.1 && t < c.to - 0.1) { next.push({ id: nextId++, from, to: t }); from = t; n++; }
        next.push(from === c.from ? c : { id: nextId++, from, to: c.to });
      }
      if (!n) return msg(T("noScenes", "No shot changes found"));
      remember();
      clips = next;
      after();
      msg(he ? HE.scenesDone(n) : `Split at ${n} shot changes`);
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  }
  function remove() {
    const i = chosen >= 0 ? chosen : locate(now).i;
    if (i < 0 || clips.length <= 1) return;
    remember();
    clips.splice(i, 1);
    // The main track is magnetic: what came after moves up and the playhead goes to where the clip was.
    now = Math.min(startOf(i), Math.max(0, total() - 0.01));
    chosen = Math.min(i, clips.length - 1);
    after();
  }
  /** A copy of the chosen clip right after it (CapCut's Duplicate, Ctrl+D): the same stretch, speed and volume. */
  function duplicateClip() {
    const i = chosen >= 0 ? chosen : locate(now).i;
    const c = clips[i];
    if (!c) return msg(T("nothing", "No clip under the playhead"), true);
    remember();
    clips.splice(i + 1, 0, { ...c, id: nextId++ });
    chosen = i + 1;
    now = startOf(i + 1);
    after();
    void saveEdit();
  }
  /** The length of the file a clip comes from, in seconds (a picture can be as long as you like; unknown: no growing). */
  const sourceLen = (c) => (media[mOf(c)]?.kind === "image" ? Infinity : media[mOf(c)]?.duration > 0 ? media[mOf(c)].duration : c.to);
  /**
   * Dragging a clip's edge (Premiere's ripple trim, CapCut's drag of a clip's end). The clips go back to how they were and the
   * move is worked out again from the pointer on every step, so it never adds up errors; the edge sticks to other edges and
   * markers when the magnet is on; one undo step. With Alt or the Roll tick the cut between two clips moves instead and the
   * edit keeps its length. Only the clip bars are redrawn while dragging; the whole timeline is drawn when the finger lets go.
   */
  function dragTrim(e, grip, i, edge) {
    e.stopPropagation();
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const base = clips.map((c) => ({ ...c })), x0 = e.clientX;
    const roll = (e.altKey || $("rollOn").checked) && (edge === "start" ? i > 0 : i < base.length - 1);
    // Rolling always works on the cut between two clips: the end of the left one and the start of the right one.
    const left = roll && edge === "start" ? i - 1 : i;
    const edgeAt = (list) => (edge === "start" && !roll ? startOf(i) : list.slice(0, (roll ? left + 1 : i + 1)).reduce((t, c) => t + len(c), 0));
    const t0 = edgeAt(base);
    const baseO = overlaySnap(), clipEnd = base.slice(0, i + 1).reduce((t, c) => t + len(c), 0);
    let remembered = false;
    grip.onpointermove = (ev) => {
      clips.splice(0, clips.length, ...base.map((c) => ({ ...c })));
      // The edge sticks to other edges and markers when it is the one that moves on screen (an end, or a cut); a start edge
      // keeps its place on the timeline while the clip shrinks, so there is nothing to stick to.
      const raw = t0 + (ev.clientX - x0) / zoom, to = edge === "start" && !roll ? raw : snapT(raw, [t0]);
      const r = roll
        ? window.KTimeline.rollEdge(clips, left, to - t0, [sourceLen(clips[left]), sourceLen(clips[left + 1])], window.KRamp.slice)
        : window.KTimeline.trimEdge(clips, i, edge, to - t0, sourceLen(clips[i]), window.KRamp.slice);
      if (r.moved && !remembered) { clips.splice(0, clips.length, ...base); remember($("ovOn").checked && !roll); remembered = true; }
      clips.splice(0, clips.length, ...r.clips);
      // Ripple: the texts and music after the clip's end follow it (a roll keeps the length, so nothing moves).
      if (!roll) moveOverlays(baseO, window.KTimeline.trimChange(clipEnd, edge === "end" ? r.moved : -r.moved));
      layoutClips();
      drawLanes();
      drawMarks();
      // The readout while dragging: the clip's length and the change; a roll shows both sides of the cut.
      const parts = (roll ? [left, left + 1] : [i]).map((j) => {
        const n = window.KTimeline.trimReadout(len(base[j]), len(clips[j]));
        return `\u2066${n.len} ${T("sec", "s")} (${n.delta})\u2069`;
      });
      msg(`${T("trimLen", "Length")} ${parts.join(" | ")}`);
    };
    const done = () => {
      grip.onpointermove = grip.onpointerup = grip.onpointercancel = null;
      if (!remembered) { clips.splice(0, clips.length, ...base); return; }
      chosen = roll ? left + (edge === "start" ? 1 : 0) : i;
      now = Math.min(now, Math.max(0, total() - 0.01));
      after();
      void saveEdit();
    };
    grip.onpointerup = grip.onpointercancel = done;
  }
  /**
   * Dragging a clip's body with Slip or Slide (Premiere's Y and U). Slip: the clip keeps its place and length and shows other
   * footage (the picture follows the pointer). Slide: the clip moves, its neighbours' edges trim and the edit keeps its length.
   * Like dragTrim: worked out from the pointer each step, one undo step, the export reads the same from/to.
   */
  function dragSlip(e, bar, i, mode) {
    e.preventDefault();
    bar.setPointerCapture(e.pointerId);
    const base = clips.map((c) => ({ ...c })), x0 = e.clientX;
    let remembered = false;
    bar.onpointermove = (ev) => {
      clips.splice(0, clips.length, ...base.map((c) => ({ ...c })));
      const dt = (ev.clientX - x0) / zoom;
      const r = mode === "slip"
        ? window.KTimeline.slipClip(clips, i, -dt, sourceLen(clips[i]))
        : window.KTimeline.slideClip(clips, i, dt, [sourceLen(clips[i - 1]), sourceLen(clips[i + 1])], window.KRamp.slice);
      if (r.moved && !remembered) { clips.splice(0, clips.length, ...base); remember(false); remembered = true; }
      clips.splice(0, clips.length, ...r.clips);
      layoutClips();
      drawLanes();
      drawMarks();
      msg(`${mode === "slip" ? "Slip" : "Slide"} ⁦${r.moved > 0 ? "+" : ""}${r.moved} ${T("sec", "s")}⁩`);
    };
    const done = () => {
      bar.onpointermove = bar.onpointerup = bar.onpointercancel = null;
      if (!remembered) { clips.splice(0, clips.length, ...base); return; }
      after();
      void saveEdit();
    };
    bar.onpointerup = bar.onpointercancel = done;
  }
  /** Moves and resizes the clip bars to the clips as they are now (while a trim is dragged, without redrawing everything). */
  function layoutClips() {
    const box = $("clips");
    box.style.width = `${total() * zoom + 40}px`;
    [...box.children].forEach((d, j) => {
      if (!clips[j]) return;
      d.style.left = `${startOf(j) * zoom}px`;
      d.style.width = `${Math.max(4, len(clips[j]) * zoom - 2)}px`;
    });
  }
  function trim(edge) {
    const { i, src, start } = locate(now);
    const c = clips[i];
    if (!c) return msg(T("nothing", "No clip under the playhead"), true);
    if (edge === "start" ? src - c.from < 0.05 || c.to - src < 0.1 : c.to - src < 0.05 || src - c.from < 0.1) return;
    remember();
    const was = len(c);
    if (edge === "start") { Object.assign(c, keysOf(c, (src - c.from) / spd(c), was)); c.from = src; now = start; } else { c.to = src; Object.assign(c, keysOf(c, 0, len(c))); }
    chosen = i;
    after();
  }
  function moveClip(dir) {
    const i = chosen;
    const j = i + dir;
    if (i < 0 || j < 0 || j >= clips.length) return;
    remember();
    [clips[i], clips[j]] = [clips[j], clips[i]];
    chosen = j;
    now = startOf(j);
    after();
  }

  // ---------- playback: the edit, clip after clip ----------
  let playing = false;
  let rate = 1;
  // ---------- exact frames (WebCodecs, frames.js): a paused scrub of the opened video shows the exact frame ----------
  const exact = $("exact");
  let frames = null; // { frameAt, close } for media 0 when the browser and the file allow it, else null (the <video> shows it)
  /** Opens the opened video's bytes for exact frames; quietly stays off for a file or browser that cannot. */
  async function openExact(bytes) {
    frames?.close();
    frames = null;
    hideExact();
    try { frames = await window.KFrames.open(bytes, { VideoDecoder: window.VideoDecoder, EncodedVideoChunk: window.EncodedVideoChunk }); } catch { frames = null; }
  }
  function hideExact() { exact.hidden = true; }
  /** Draws the frame at `t` seconds of the opened file over the player; nothing changes when it is not ready. */
  function showExact(t) {
    const f = frames;
    if (!f) return;
    void f.frameAt(t).then((frame) => {
      if (!frame || frames !== f || playing || !still.hidden || loadedM !== 0) return;
      if (exact.width !== frame.displayWidth || exact.height !== frame.displayHeight) { exact.width = frame.displayWidth; exact.height = frame.displayHeight; }
      exact.getContext("2d").drawImage(frame, 0, 0);
      exact.hidden = false;
    }).catch(() => undefined);
  }
  function seek(t) {
    now = Math.max(0, Math.min(t, Math.max(0, total() - 0.001)));
    const { i, src } = locate(now);
    const m = mOf(clips[i]);
    if (source && clips[i]) {
      if (media[m]?.kind === "image") void setMedia(m);
      else if (loadedM !== m || !still.hidden) void setMedia(m).then(() => { video.currentTime = src; });
      else if (Math.abs(video.currentTime - src) > 0.03) video.currentTime = src;
      if (m === 0 && media[0]?.kind !== "image" && !playing) showExact(src); else hideExact();
    }
    drawHead();
  }
  function play(on = !playing) {
    if (!source) return;
    if (on) hideExact();
    playing = on;
    if (playing) {
      if (now >= total() - 0.05) seek(0);
      video.playbackRate = rate;
      lastT = performance.now();
      if (media[mOf(clips[locate(now).i])]?.kind !== "image") video.play().catch(() => (playing = false));
      requestAnimationFrame(tick);
    } else video.pause();
    $("play").textContent = playing ? "⏸" : "▶";
  }
  function tick() {
    if (!playing) return;
    if (switching) return requestAnimationFrame(tick);
    const { i, start } = locate(now);
    const c = clips[i];
    const t = performance.now();
    if (c) {
      const pic = media[mOf(c)]?.kind === "image";
      // A picture has no clock of its own: the edit's time moves on with the real one.
      if (pic) now += ((t - lastT) / 1000) * rate;
      if (pic ? now >= start + len(c) : video.currentTime >= c.to - 0.03) {
        // The end of this stretch: on to the next one (another file is loaded first), or stop at the end.
        if (i + 1 < clips.length) {
          const n = clips[i + 1];
          showTransition(n);
          now = start + len(c);
          if (mOf(n) === mOf(c) && !pic) video.currentTime = n.from;
          else void setMedia(mOf(n)).then(() => { if (media[mOf(n)]?.kind !== "image") { video.currentTime = n.from; if (playing) video.play().catch(() => undefined); } });
        } else { now = total(); play(false); }
      } else if (!pic) {
        now = start + Math.max(0, video.currentTime - c.from) / spd(c);
        // The player runs at the clip's speed (times the J/K/L rate).
        if (video.playbackRate !== rate * spd(c)) video.playbackRate = rate * spd(c);
        const vol = Math.min(1, c.vol ?? 1);
        if (Math.abs(video.volume - vol) > 0.01) video.volume = vol;
      }
    }
    lastT = t;
    // The colour of the clip under the playhead (it changes as the playhead crosses a cut).
    drawColor();
    drawHead();
    requestAnimationFrame(tick);
  }

  // ---------- drawing ----------
  const tracks = $("tracks");
  /** The music and text lanes under the clips (also redrawn while a clip's end is dragged, as they move along). */
  function drawLanes() {
    const box = $("clips");
    // The music lane: one bar from where it starts to the end of the edit (or of the music), dragged to move it.
    const ml = $("musicLane");
    ml.style.width = box.style.width;
    if (music) {
      const d = document.createElement("div");
      const m = musicSettings();
      d.className = "clip mus";
      d.style.left = `${music.start * zoom}px`;
      d.style.width = `${Math.max(4, Math.min(window.KTimeline.musicLength(music.cuts, music.duration), total() - music.start) * zoom - 2)}px`;
      d.textContent = `🎵 ${music.name}${music.cuts?.length ? " ✂" : ""} · ${Math.round(m.volume * 100)}%${m.duck ? " · ⇣" : ""}`;
      d.title = T("musicDrag", "Drag: where the music starts");
      d.onpointerdown = (e) => {
        e.stopPropagation();
        d.setPointerCapture(e.pointerId);
        const x0 = e.clientX, s0 = music.start;
        d.onpointermove = (ev) => { music.start = Math.max(0, Math.min(total() - 0.5, snapT(s0 + (ev.clientX - x0) / zoom, [music.start]))); d.style.left = `${music.start * zoom}px`; };
        d.onpointerup = () => { d.onpointermove = null; render(); };
      };
      ml.replaceChildren(d);
    } else ml.replaceChildren();
    // The text lane: a bar per text, dragged to move it in time; a double-click edits its words.
    const tl = $("textLane");
    tl.style.width = box.style.width;
    tl.replaceChildren(...texts.map((t) => {
      const d = document.createElement("div");
      d.className = `clip txt${t.id === chosenText ? " on" : ""}`;
      d.style.left = `${t.start * zoom}px`;
      d.style.width = `${Math.max(4, (t.end - t.start) * zoom - 2)}px`;
      d.textContent = `🔤 ${t.text.replace(/\s+/g, " ")}`;
      d.dir = "auto";
      d.title = T("textDrag", "Drag: when it shows · double-click: edit");
      // Its end edge (the last 10 px, or the end handle) lengthens or shortens it; the rest moves it.
      const grip = document.createElement("span");
      grip.className = "txt-end";
      grip.setAttribute("aria-hidden", "true");
      d.append(grip);
      d.onpointerdown = (e) => {
        e.stopPropagation();
        chosenText = t.id;
        showTextTools();
        d.setPointerCapture(e.pointerId);
        const x0 = e.clientX, s0 = t.start, e0 = t.end, l0 = t.end - t.start;
        const r = d.getBoundingClientRect();
        const atEnd = e.target === grip || e.clientX > r.right - 10;
        d.onpointermove = atEnd
          ? (ev) => { t.end = Math.max(t.start + 0.3, Math.min(total(), snapT(e0 + (ev.clientX - x0) / zoom, [t.start, t.end]))); d.style.width = `${Math.max(4, (t.end - t.start) * zoom - 2)}px`; }
          : (ev) => { const raw = s0 + (ev.clientX - x0) / zoom, a = snapT(raw, [t.start, t.end]), b = snapT(raw + l0, [t.start, t.end]); t.start = Math.max(0, Math.min(total() - 0.1, Math.abs(a - raw) <= Math.abs(b - raw - l0) ? a : b - l0)); t.end = Math.min(total(), t.start + l0); d.style.left = `${t.start * zoom}px`; };
        d.onpointerup = () => { d.onpointermove = null; void saveEdit(); render(); };
      };
      d.ondblclick = (e) => { e.stopPropagation(); const v = window.prompt(T("textAsk", "What should it say?"), t.text); if (v?.trim()) { t.text = v.trim(); textPics.delete(t.id); void saveEdit(); render(); } };
      return d;
    }));
  }
  /** The sound under each clip: its waveform and its gain line (drag it up or down), as Premiere's clip volume band. */
  function drawSounds() {
    const sb = $("sounds");
    sb.style.width = $("clips").style.width;
    sb.replaceChildren(...clips.map((c, i) => {
      const d = document.createElement("div");
      d.className = "clip snd";
      d.style.left = `${startOf(i) * zoom}px`;
      d.style.width = `${Math.max(4, len(c) * zoom - 2)}px`;
      d.textContent = mOf(c) ? (media[mOf(c)]?.kind === "image" ? "" : "〰") : soundPath ? `🔊 ${T("newSound", "New sound")}` : "〰〰〰";
      d.title = T("dbl", "Double-click: edit in the sound editor (instruments, voices…)");
      d.ondblclick = (e) => { e.stopPropagation(); openSound(); };
      if (media[mOf(c)]?.kind !== "image") drawGain(d, c, i);
      return d;
    }));
  }
  /** Draws one clip's waveform (once its sound is read) and the gain line over it. */
  function drawGain(d, c, i) {
    const env = voiceOf(!mOf(c) && soundPath ? newAudio.src : media[mOf(c)]?.url);
    const wave = document.createElement("canvas");
    wave.className = "wave";
    wave.width = Math.min(2000, Math.max(4, Math.round(len(c) * zoom - 2)));
    wave.height = 34;
    const paint = (vol) => {
      const g = wave.getContext("2d");
      g.clearRect(0, 0, wave.width, wave.height);
      if (!env) return;
      g.fillStyle = "rgba(0,0,0,0.5)";
      window.KDuck.waveBars(env, c.from, c.to, wave.width / 3, vol).forEach((v, n) => g.fillRect(n * 3, wave.height - v * wave.height, 2, v * wave.height));
    };
    paint(c.vol ?? 1);
    if (env) d.textContent = "";
    const h = document.createElement("span");
    h.className = "gain-h";
    h.setAttribute("role", "slider");
    h.setAttribute("aria-label", T("clipVol", "Volume"));
    h.setAttribute("aria-valuemin", "0");
    h.setAttribute("aria-valuemax", "200");
    h.tabIndex = 0;
    const place = (vol) => {
      h.style.bottom = `${(vol / 2) * 100}%`;
      h.dataset.v = `${Math.round(vol * 100)}%`;
      h.title = `${T("clipVol", "Volume")} ${h.dataset.v}`;
      h.setAttribute("aria-valuenow", String(Math.round(vol * 100)));
    };
    place(c.vol ?? 1);
    const set = (vol) => { if (vol === 1) delete c.vol; else c.vol = vol; place(vol); paint(vol); };
    const done = () => { void saveEdit(); render(); };
    h.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      chosen = i;
      const r = d.getBoundingClientRect(), before = c.vol ?? 1, y0 = e.clientY;
      let moved = false;
      h.setPointerCapture?.(e.pointerId);
      h.onpointermove = (m) => {
        const vol = window.KDuck.gainFromLine(before / 2 + (y0 - m.clientY) / r.height);
        if (vol === (c.vol ?? 1)) return;
        if (!moved) { remember(); moved = true; }
        set(vol);
      };
      h.onpointerup = h.onpointercancel = () => { h.onpointermove = h.onpointerup = h.onpointercancel = null; done(); };
    };
    h.onkeydown = (e) => {
      const step = e.key === "ArrowUp" ? 0.05 : e.key === "ArrowDown" ? -0.05 : 0;
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      remember();
      set(Math.round(Math.min(2, Math.max(0, (c.vol ?? 1) + step)) * 100) / 100);
      done();
      $("sounds").children[i]?.querySelector(".gain-h")?.focus(); // drawn anew: the keyboard stays on it
    };
    h.ondblclick = (e) => { e.stopPropagation(); if ((c.vol ?? 1) !== 1) { remember(); set(1); done(); } };
    d.append(wave, h);
  }
  function render() {
    const box = $("clips");
    box.style.width = `${total() * zoom + 40}px`;
    box.replaceChildren(...clips.map((c, i) => {
      const d = document.createElement("div");
      d.className = `clip${i === chosen ? " on" : ""}`;
      d.style.left = `${startOf(i) * zoom}px`;
      d.style.width = `${Math.max(4, len(c) * zoom - 2)}px`;
      const md = media[mOf(c)];
      d.textContent = mOf(c) ? `${md?.kind === "image" ? "🖼" : "🎬"} ${md?.name ?? ""}` : `🎬 ${T("clip", "Clip")} ${i + 1}`;
      if (mOf(c)) d.classList.add("added");
      const s = document.createElement("small");
      // Its speed and volume, when changed, so a faster or quieter clip shows on the timeline.
      const marks = [(c.speed ?? 1) !== 1 ? `${c.speed}×` : "", (c.vol ?? 1) !== 1 ? `🔊${Math.round(c.vol * 100)}%` : "", c.opacity?.length ? "◐" : "", window.KVoice.mark(c.voice), c.scale?.length || c.x?.length || c.y?.length ? "⤢" : "", c.kz?.length || c.kx?.length || c.ky?.length ? "⛶" : ""].filter(Boolean).join(" ");
      s.textContent = `${fmt(c.from)}–${fmt(c.to)}${marks ? ` · ${marks}` : ""}`;
      d.append(s);
      // The two ends of the clip are handles: drag one to trim (the clips after it follow; Alt or the Roll tick moves the cut instead).
      for (const edge of ["start", "end"]) {
        const g = document.createElement("span");
        g.className = `trim-h ${edge === "start" ? "l" : "r"}`;
        g.setAttribute("aria-hidden", "true");
        g.title = T(edge === "start" ? "trimDragS" : "trimDragE", edge === "start" ? "Drag to trim the start" : "Drag to trim the end");
        g.onpointerdown = (e) => dragTrim(e, g, i, edge);
        d.append(g);
      }
      d.onpointerdown = (e) => {
        e.stopPropagation();
        const mode = e.altKey || $("slipOn").checked ? "slip" : e.shiftKey || $("slideOn").checked ? "slide" : "";
        if (mode && (mode === "slip" || (i > 0 && i < clips.length - 1))) { chosen = i; dragSlip(e, d, i, mode); return; }
        chosen = i;
        seek(startOf(i) + (e.clientX - d.getBoundingClientRect().left) / zoom);
        render();
      };
      return d;
    }));
    // The sound under each clip; double-click opens the video's sound in the sound editor (asked 2026-11-18).
    drawSounds();
    drawLanes();
    // The inspector's text fields follow a drag on the lane.
    if (chosenText !== null) showTextTools();
    const c = clips[chosen];
    $("speed").value = String(spd(c));
    $("clipVol").value = String(Math.round((c?.vol ?? 1) * 100));
    $("clipVolV").textContent = `${$("clipVol").value}%`;
    syncColor(c);
    syncVoice(c);
    $("clipVol").disabled = !c || media[mOf(c)]?.kind === "image";
    $("speed").disabled = !c || media[mOf(c)]?.kind === "image";
    $("ramp").disabled = $("speed").disabled;
    if ($("ramp").disabled) $("rampDraw").hidden = true;
    // Its own way in (CapCut lets each cut have its own transition): the first clip has none.
    $("intoRow").hidden = !c || chosen === 0;
    $("into").value = c?.into?.kind ?? "";
    $("clipInfo").textContent = c ? `${T("clip", "Clip")} ${chosen + 1} ${T("of", "of")} ${clips.length} · ${T("length", "length")} ${fmt(len(c))} · ${T("from", "from ")}${fmt(c.from)}` : "";
    if (parts.length) renderTranscript();
    renderQuiet();
    drawMarks();
    drawCurve();
    $("undo").disabled = !undoStack.length;
    $("redo").disabled = !redoStack.length;
    drawHead();
  }
  function drawHead() {
    const x = LAB + now * zoom;
    $("playhead").style.left = `${x}px`;
    $("time").textContent = `${fmt(now)} / ${fmt(total())}`;
    syncMusic(now, playing);
    syncText(now);
    drawOpacity();
    // Keep the playhead in view while playing (the phone's timeline follows it).
    if (x < tracks.scrollLeft + LAB || x > tracks.scrollLeft + tracks.clientWidth - 30) tracks.scrollLeft = x - tracks.clientWidth / 2;
    const all = total() || 1;
    const w = $("window");
    w.style.left = `${(tracks.scrollLeft / zoom / all) * 100}%`;
    w.style.width = `${Math.min(100, ((tracks.clientWidth - LAB) / zoom / all) * 100)}%`;
  }
  tracks.addEventListener("pointerdown", (e) => {
    const r = tracks.getBoundingClientRect();
    seek(snapT((e.clientX - r.left + tracks.scrollLeft - LAB) / zoom));
  });
  tracks.addEventListener("scroll", () => drawHead());
  $("overview").addEventListener("pointerdown", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * total());
  });
  function fitZoom() {
    zoom = Math.max(2, Math.min(400, (tracks.clientWidth - LAB - 20) / Math.max(1, total())));
    render();
  }
  function zoomBy(k) {
    zoom = Math.max(2, Math.min(400, zoom * k));
    render();
  }

  // ---------- the transcript: what is said, and cutting it out (text-based editing, as Premiere and Descript) ----------
  let parts = []; // [{ start, end, text }] in seconds of the source
  /** Cuts a stretch of the source out of every clip it falls in (the rest of each clip stays, in its place). */
  function cutSource(a, b) {
    clips = window.KQuiet.cut(clips, a, b, mOf, () => nextId++);
  }
  /** Whether a stretch of the source is still in the edit. */
  const kept = (a, b) => clips.some((c) => !mOf(c) && c.from < b - 0.05 && c.to > a + 0.05);
  /** The edit's time of a moment of the source, if it is still in. */
  function editTimeOf(src) {
    let at = 0;
    for (const c of clips) {
      if (!mOf(c) && src >= c.from && src < c.to) return at + (src - c.from) / spd(c);
      at += len(c);
    }
    return undefined;
  }
  /** Long pauses: between the pieces of speech, and before the first and after the last (over 1 second). */
  function silences() {
    if (!parts.length || !source) return [];
    const out = [];
    const edges = [{ end: 0 }, ...parts, { start: source.duration }];
    for (let i = 1; i < edges.length; i++) {
      const a = edges[i - 1].end + 0.25, b = edges[i].start - 0.25;
      if (b - a >= 1 && kept(a, b)) out.push([a, b]);
    }
    return out;
  }
  function renderTranscript() {
    const here = locate(now).src;
    $("transcript").replaceChildren(...parts.map((p) => {
      const li = document.createElement("li");
      const gone = !kept(p.start, p.end);
      li.className = `${gone ? "gone" : ""}${here >= p.start && here < p.end && !gone ? " here" : ""}`;
      const t = document.createElement("time");
      t.textContent = fmt(p.start).replace(/\.\d$/, "");
      const s = document.createElement("span");
      s.dir = "auto";
      s.textContent = p.text;
      li.append(t, s);
      if (!gone) {
        const cut = document.createElement("button");
        cut.textContent = "✂";
        cut.title = T("cutLine", "Cut this out of the video");
        cut.onclick = (e) => { e.stopPropagation(); remember(); cutSource(p.start, p.end); after(); };
        li.append(cut);
      }
      li.onclick = () => { const t2 = editTimeOf(p.start + 0.01); if (t2 !== undefined) seek(t2); };
      return li;
    }));
    const quiet = silences();
    const b = $("silences");
    b.hidden = !parts.length;
    b.disabled = !quiet.length;
    b.textContent = quiet.length ? (he ? HE.silences(quiet.length) : `Mark ${quiet.length} long silences`) : T("noSilences", "No long silences");
  }
  // The transcript's pauses are MARKED like the sound-level ones (quiet.js); the user deletes them from the list or the timeline.
  $("silences").onclick = () => {
    const quiet = silences();
    if (!quiet.length) return;
    const before = quietMarks.length;
    quietMarks = Q.merge(quietMarks, quiet, nextMark);
    const added = quietMarks.length - before;
    nextMark += quiet.length;
    render();
    msg(he ? HE.quietMarked(added) : `Marked ${added} quiet stretches`);
  };
  // ---------- the quiet parts: marked first, deleted by the user (select / deselect each, delete one or the selected) ----------
  const Q = window.KQuiet;
  let quietMarks = []; // [{ id, a, b, on }] in seconds of the source (quiet.js)
  let nextMark = 1;
  /** The marks that are still in the edit. */
  const quietShown = () => Q.visible(quietMarks, kept);
  /** Deletes the given marks' stretches in one undo step. */
  function deleteQuiet(list) {
    if (!list.length) return;
    remember();
    for (const m of list) cutSource(m.a, m.b);
    after();
    msg(he ? HE.quietDone(list.length) : `Cut ${list.length} quiet stretches`);
  }
  /** Draws the list in the inspector (works on the phone sheet too) and the marks on the video track. */
  function renderQuiet() {
    const shown = quietShown();
    const sel = shown.filter((m) => m.on).length;
    $("quietBox").hidden = !shown.length;
    $("quietSel").textContent = he ? HE.quietSel(sel) : `Delete ${sel} marked`;
    $("quietSel").disabled = !sel;
    $("quietList").replaceChildren(...shown.map((m, i) => {
      const li = document.createElement("li");
      const lab = document.createElement("label");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = m.on;
      cb.setAttribute("aria-label", T("quietTog", "Mark / unmark"));
      cb.onchange = () => { quietMarks = Q.toggle(quietMarks, m.id); render(); };
      const t = document.createElement("span");
      t.dir = "ltr";
      t.textContent = `${i + 1}. ${fmt(m.a)}–${fmt(m.b)}`;
      lab.append(cb, t);
      const del = document.createElement("button");
      del.textContent = "✕";
      del.title = del.ariaLabel = T("quietDel", "Delete this quiet part");
      del.onclick = () => deleteQuiet([m]);
      li.append(lab, del);
      return li;
    }));
    // On the timeline: a band over each stretch; a tap marks or unmarks it, and does not move the playhead.
    $("quietBands").replaceChildren(...Q.layout(shown, clips, mOf).map((p) => {
      const d = document.createElement("div");
      d.className = `qband${p.on ? " on" : ""}`;
      d.style.left = `${p.start * zoom}px`;
      d.style.width = `${Math.max(6, (p.end - p.start) * zoom - 2)}px`;
      d.title = T("quietTog", "Mark / unmark");
      d.onpointerdown = (e) => { e.stopPropagation(); quietMarks = Q.toggle(quietMarks, p.id); render(); };
      return d;
    }));
  }
  /**
   * Finds the quiet stretches by the sound's level (FFmpeg's silencedetect on the computer, as Premiere's and Descript's
   * "remove silences") and MARKS them, none is deleted yet: the user selects or deselects each, deletes one with its ✕
   * or all the selected at once (one undo step). No transcript needed, so it works for music and game capture too. A
   * little sound is kept on each side (0.15 s) so the cuts do not clip the first and last syllables.
   */
  async function cutQuiet() {
    busy(T("findingQuiet", "Finding the quiet stretches… (FFmpeg on your computer)"));
    try {
      const ranges = await kesher.call("video.silences", { noiseDb: -30, minSec: 1 });
      const quiet = ranges.map(([a, b]) => [a + 0.15, b - 0.15]).filter(([a, b]) => b - a >= 0.4 && kept(a, b));
      if (!quiet.length) return msg(T("noQuiet", "No long quiet stretches"));
      quietMarks = Q.make(quiet, nextMark);
      nextMark += quiet.length;
      render();
      msg(he ? HE.quietMarked(quiet.length) : `Marked ${quiet.length} quiet stretches`);
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  }
  $("quietSel").onclick = () => deleteQuiet(Q.selected(quietMarks, kept));
  $("quietAll").onclick = () => { quietMarks = Q.setAll(quietMarks, true); render(); };
  $("quietNone").onclick = () => { quietMarks = Q.setAll(quietMarks, false); render(); };
  $("quietClear").onclick = () => { quietMarks = []; render(); };
  $("quietCut").onclick = cutQuiet;
  $("transcribe").onclick = async () => {
    busy(T("transcribing", "Transcribing on your computer… (whisper)"));
    try {
      parts = await kesher.call("video.transcript");
      renderTranscript();
    } catch (e) {
      msg(e.message, true);
    } finally {
      busy("");
    }
  };

  // ---------- the round trip with the sound editor ----------
  let soundPath = null; // a new sound from the sound editor, when the video came back with one
  // ---------- the music track ----------
  // { path, name, start (s of the edit), duration } and the settings in the inspector; heard with the preview, lowered
  // while a transcript line is spoken (the export does it properly, with FFmpeg's side-chain compressor).
  let music = null;
  // Text over the picture (CapCut's text track): [{ id, text, start, end, style: "box" | "plain" | "big", pos: "bottom" |
  // "center" | "top" }] in seconds of the edit. Each is drawn on a canvas (Hebrew and the font come out right), shown
  // over the player while it is on, and sent as a PNG of the frame's size to be laid over the exported video.
  let texts = [];
  // Markers (seconds of the edit; they stay where they are when a range is cut out), the In-Out range, and the magnet (timeline.js).
  let markers = [];
  let markSig = ""; // what the marker chips were last built from
  let rangeA = null;
  let rangeB = null;
  let nextText = 1;
  let chosenText = null;
  const textPics = new Map();
  // A text's font and size (inspector; optional fields of a text, so older saved edits keep their look). Fonts the
  // computer and the phone both have, with Hebrew; the size is the frame's height divided by this.
  const TEXT_FONTS = { sans: "Heebo, Arial, sans-serif", serif: "'Frank Ruhl Libre', 'David Libre', Georgia, 'Times New Roman', serif", mono: "'Courier New', Courier, monospace" };
  /** The frame's size: the opened video's own. */
  const frameSize = () => ({ w: media[0] && loadedM === 0 && video.videoWidth ? video.videoWidth : source?.w ?? 1920, h: media[0] && loadedM === 0 && video.videoHeight ? video.videoHeight : source?.h ?? 1080 });
  /** A text drawn on a clear frame, as a PNG data URL. */
  function textPic(t) {
    const { w, h } = frameSize();
    const key = `${t.text}|${t.style}|${t.pos}|${t.font ?? ""}|${t.size ?? ""}|${t.color ?? ""}|${t.outline ?? ""}|${window.KTextAnim.isTyped(t) ? 1 : 0}|${w}x${h}`;
    if (textPics.get(t.id)?.key === key) return textPics.get(t.id).url;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    // Size: the chosen one (small / medium / large), else the look's own ("big" is large).
    const look = window.KTextStyle.metrics(h, t), size = look.size;
    g.font = `700 ${size}px ${TEXT_FONTS[t.font] ?? TEXT_FONTS.sans}`;
    g.textAlign = "center"; g.textBaseline = "middle";
    g.direction = /[\u0590-\u05FF\u0600-\u06FF]/.test(t.text) ? "rtl" : "ltr";
    const lines = [];
    for (const para of t.text.split("\n")) {
      let line = "";
      for (const word of para.split(/\s+/)) { const x = line ? `${line} ${word}` : word; if (g.measureText(x).width > w * 0.84 && line) { lines.push(line); line = word; } else line = x; }
      lines.push(line);
    }
    const lh = size * 1.3, block = lines.length * lh;
    const cy = t.pos === "top" ? h * 0.12 + block / 2 : t.pos === "center" ? h / 2 : h * 0.86 - block / 2;
    if (t.style === "box") {
      const bw = Math.min(w * 0.92, Math.max(...lines.map((l) => g.measureText(l).width)) + size * 1.2);
      g.fillStyle = "rgba(0,0,0,0.62)";
      g.beginPath();
      g.roundRect?.(w / 2 - bw / 2, cy - block / 2 - size * 0.35, bw, block + size * 0.7, size * 0.35);
      g.fill();
    }
    lines.forEach((l, i) => {
      const y = cy - block / 2 + lh * (i + 0.5);
      if (look.strokeWidth) { g.lineWidth = look.strokeWidth; g.lineJoin = "round"; g.strokeStyle = look.stroke; g.strokeText(l, w / 2, y); }
      g.fillStyle = look.fill;
      g.fillText(l, w / 2, y);
    });
    const url = c.toDataURL("image/png");
    // A typed text (typewriter / letter by letter) also gets the pieces it appears in, measured from the letters drawn.
    const rtl = g.direction === "rtl";
    const pieces = window.KTextAnim.isTyped(t) ? window.KTextAnim.piecesOf(lines.map((l, i) => { const lw = g.measureText(l).width, y0 = cy - block / 2 + lh * i; return { text: l, x0: w / 2 - lw / 2, x1: w / 2 + lw / 2, y0, y1: y0 + lh, rtl }; }), (x) => g.measureText(x).width, w, h) : [];
    textPics.set(t.id, { key, url, pieces, cy: cy / h });
    return url;
  }
  const textOver = document.createElement("img");
  textOver.className = "still text-over";
  textOver.alt = "";
  textOver.hidden = true;
  video.parentElement.append(textOver);
  // A typed text is drawn piece by piece on a canvas of the frame's size (an <img> cannot show part of itself in steps).
  const textCanvas = document.createElement("canvas");
  textCanvas.className = "still text-over";
  textCanvas.hidden = true;
  video.parentElement.append(textCanvas);
  const textImages = new Map();
  /** The picture of a text as a loaded image (kept by its data URL), or undefined until it has loaded. */
  function textImage(url) {
    let im = textImages.get(url);
    if (!im) { im = document.createElement("img"); im.src = url; im.onload = () => syncText(now); textImages.clear(); textImages.set(url, im); }
    return im.complete && im.naturalWidth ? im : undefined;
  }
  /** Shows the text that is on at the playhead over the player. */
  function syncText(t) {
    const on = texts.filter((x) => t >= x.start && t < x.end).at(-1);
    const typed = !!on && window.KTextAnim.isTyped(on);
    textOver.hidden = !on || typed;
    textCanvas.hidden = !on || !typed;
    if (!on) return;
    const url = textPic(on), pic = textPics.get(on.id);
    // The same in and out as the export (textanim.js): a fade by default, or a slide, or none, or typed letter by letter.
    const look = window.KTextAnim.at(on, t);
    // And the text's own keys (textkeys.js): opacity, size and place over its time.
    const k = window.KTextKeys.at(on.keys, t - on.start);
    const el = typed ? textCanvas : textOver;
    if (typed) {
      const im = textImage(url);
      const { w, h } = frameSize();
      if (textCanvas.width !== w || textCanvas.height !== h) { textCanvas.width = w; textCanvas.height = h; }
      const g = textCanvas.getContext("2d");
      g.clearRect(0, 0, w, h);
      if (im) {
        const times = window.KTextAnim.pieceTimes(pic.pieces.length, on);
        pic.pieces.forEach(([x, y, pw, ph], i) => {
          const a = window.KTextAnim.pieceAlpha(on, times, i, t);
          if (a <= 0) return;
          g.globalAlpha = a;
          g.drawImage(im, x, y, pw, ph, x, y, pw, ph);
        });
        g.globalAlpha = 1;
      }
    } else textOver.src = url;
    el.style.opacity = String(look.opacity * k.o);
    el.style.transformOrigin = `50% ${((pic?.cy ?? 0.5) * 100).toFixed(2)}%`;
    const dy = (look.dy + k.y) * 100, dx = k.x * 100;
    el.style.transform = dy || dx || k.s !== 1 ? `translate(${dx.toFixed(2)}%, ${dy.toFixed(2)}%) scale(${k.s.toFixed(4)})` : "";
  }
  const musicAudio = document.createElement("audio");
  /** The depth over the timeline ({ t, v } in seconds and dB; duck.js); none = the fixed "Lowered by" depth everywhere. */
  let duckKeys = [];
  const musicSettings = () => ({ volume: Number($("musicVol").value) / 100, fadeIn: Number($("fadeIn").value) || 0, fadeOut: Number($("fadeOut").value) || 0, duck: $("duck").checked, duckKeys, ...(() => { const d = window.KDuck.clean({ depth: Number($("duckDepth").value), threshold: Number($("duckThr").value) }); return { duckDepth: d.depth, duckThreshold: d.threshold }; })(), ...(() => { const t = window.KDuck.cleanTiming({ attack: Number($("duckAtk").value), release: Number($("duckRel").value) }); return { duckAttack: t.attack, duckRelease: t.release }; })() });
  function musicLevel(t) {
    if (!music) return 0;
    const m = musicSettings(), rel = t - music.start, end = total() - music.start;
    if (rel < 0 || rel > end) return 0;
    let v = m.volume;
    if (m.fadeIn && rel < m.fadeIn) v *= rel / m.fadeIn;
    if (m.fadeOut && end - rel < m.fadeOut) v *= Math.max(0, end - rel) / m.fadeOut;
    // Someone speaking now: lower, as the export's ducking does.
    if (m.duck) v *= duckFactor(m, t);
    return Math.min(1, v);
  }
  // The voice the player ducks under: the loudness of each file's own sound, read once, the first time ducking needs
  // it. Kept by the file's address: the blobs themselves, because the page may not fetch (no connections at all).
  const voiceBlobs = new Map();
  const voiceLevels = new Map(); // address -> an envelope (duck.js), or null while it is read or when it cannot be
  /** An address for a file's bytes, remembered so its sound can be read later. */
  function mediaUrl(bytes, type) {
    const blob = new Blob([bytes], type ? { type } : {}), url = URL.createObjectURL(blob);
    voiceBlobs.set(url, blob);
    return url;
  }
  function voiceOf(url) {
    if (!voiceLevels.has(url) && voiceBlobs.has(url)) {
      voiceLevels.set(url, null);
      // 8 kHz is plenty for how loud a voice is, and keeps a long video small in memory.
      void voiceBlobs.get(url).arrayBuffer()
        .then((b) => new window.OfflineAudioContext(1, 1, 8000).decodeAudioData(b))
        .then((a) => { voiceLevels.set(url, window.KDuck.envelope(Array.from({ length: a.numberOfChannels }, (_, i) => a.getChannelData(i)), a.sampleRate)); drawSounds(); })
        .catch(() => undefined); // no sound in the file, or a kind the browser cannot decode: the transcript stands in
    }
    return voiceLevels.get(url) ?? null;
  }
  /** How loud the video's own sound is (dB, at the clip's volume) at timeline second `t`, or null when not known. */
  function voiceLevel(t) {
    let start = 0;
    for (const c of clips) {
      const d = len(c);
      if (t < start + d) {
        if (media[mOf(c)]?.kind === "image") return -120;
        const env = voiceOf(!mOf(c) && soundPath ? newAudio.src : media[mOf(c)]?.url);
        return env ? window.KDuck.levelAt(env, c.from + (t - start) * spd(c)) + 20 * Math.log10((c.vol ?? 1) || 1e-6) : null;
      }
      start += d;
    }
    return null;
  }
  // The ducking the player applies eases with the same attack and release times as the export's compressor.
  let duckNow = 1;
  let duckAt = 0;
  /** The multiplier for the music at `t`: down while the voice is over the threshold, going down and coming back at the set speeds. */
  function duckFactor(m, t) {
    const level = voiceLevel(t);
    const spoken = level === null ? captions().some((c) => t >= c.start && t <= c.end) : level >= m.duckThreshold;
    const target = spoken ? window.KDuck.gainAt(m.duckKeys, t, m.duckDepth) : 1;
    const at = performance.now(), dt = at - duckAt;
    duckAt = at;
    // After a pause or a jump the music is simply where it should be.
    duckNow = dt > 400 || !playing ? target : window.KDuck.follow(duckNow, target, dt, m.duckAttack, m.duckRelease);
    return duckNow;
  }
  function syncMusic(t, playing) {
    if (!music) return;
    const rel = t - music.start;
    musicAudio.volume = musicLevel(t);
    const at = window.KTimeline.musicSource(music.cuts, rel);
    if (rel < 0 || at > musicAudio.duration) { musicAudio.pause(); return; }
    if (Math.abs(musicAudio.currentTime - at) > (music.cuts?.length ? 0.15 : 0.3)) musicAudio.currentTime = at;
    if (playing && musicAudio.paused) musicAudio.play().catch(() => undefined);
    if (!playing) musicAudio.pause();
  }
  async function setMusic(path) {
    busy(T("loading", "Loading…"));
    try {
      const bytes = await kesher.call("video.soundBytes", { path });
      musicAudio.src = URL.createObjectURL(new Blob([bytes]));
      await new Promise((res) => { musicAudio.onloadedmetadata = res; musicAudio.onerror = res; });
      music = { path, name: path.split("/").pop(), start: music?.start ?? 0, duration: musicAudio.duration || total() };
      $("musicTools").hidden = false;
      $("musicRemove").hidden = false;
      render();
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  }
  async function listMusic() {
    try {
      const files = await kesher.call("video.sounds", {});
      const sel = $("musicPick");
      sel.replaceChildren(sel.options[0], ...files.map((f) => { const o = document.createElement("option"); o.value = f; o.textContent = f.split("/").pop(); return o; }));
      if (!files.length) sel.options[0].textContent = `${T("musicNone", "＋ From the chat…")} (${T("noMusic", "no sound files in the chat")})`;
    } catch { /* not opened from a chat */ }
  }
  $("musicPick").onchange = () => { if ($("musicPick").value) void setMusic($("musicPick").value); };
  $("musicFile").onclick = () => $("musicInput").click();
  $("musicInput").onchange = async () => {
    const f = $("musicInput").files?.[0];
    if (!f) return;
    busy(T("musicAdding", "Adding the music to the chat…"));
    try {
      const r = await kesher.call("video.addSound", { name: f.name, bytes: await f.arrayBuffer() });
      await listMusic();
      await setMusic(r.path);
    } catch (e) { msg(e.message, true); } finally { busy(""); $("musicInput").value = ""; }
  };
  $("musicRemove").onclick = () => { music = null; duckKeys = []; syncDuckKeys(); musicAudio.pause(); musicAudio.removeAttribute("src"); $("musicTools").hidden = true; $("musicRemove").hidden = true; $("musicPick").value = ""; render(); };
  for (const id of ["musicVol", "fadeIn", "fadeOut", "duck", "duckDepth", "duckThr", "duckAtk", "duckRel"]) $(id).oninput = () => { $("duckAtkN").textContent = `${$("duckAtk").value} ms`; $("duckRelN").textContent = `${$("duckRel").value} ms`; $("musicVolN").textContent = `${$("musicVol").value}%`; $("duckDepthN").textContent = `${$("duckDepth").value} dB`; $("duckThrN").textContent = `${$("duckThr").value} dB`; $("duckSet").hidden = !$("duck").checked; render(); };
  /** The ducking keys' row: how many there are, and the button that clears them. */
  function syncDuckKeys() {
    $("duckKeysN").textContent = duckKeys.length ? `◆ ${duckKeys.length}` : "";
    $("duckClear").hidden = !duckKeys.length;
  }
  // Keys: the slider sets a key at the playhead once there are keys (like the opacity slider); the button adds the first.
  $("duckKey").onclick = () => { duckKeys = window.KDuck.setKey(duckKeys.length ? duckKeys : [{ t: 0, v: Number($("duckDepth").value) }], now, Number($("duckDepth").value)); syncDuckKeys(); render(); };
  $("duckClear").onclick = () => { duckKeys = []; syncDuckKeys(); render(); };
  $("duckDepth").addEventListener("change", () => { if (duckKeys.length) { duckKeys = window.KDuck.setKey(duckKeys, now, Number($("duckDepth").value)); syncDuckKeys(); render(); } });
  const editKey = () => `edit:${source?.path ?? ""}`;
  /** The edit is kept while she is in the sound editor, so coming back finds it as it was. */
  const saveEdit = () => kesher.call("storage.set", { key: editKey(), value: { clips, media: media.slice(1).map(({ path, kind, duration, name }) => ({ path, kind, duration, name })), texts, luts, markers, at: Date.now() } }).catch(() => undefined);
  /** "Edit in…" (editor-handoff.ts): the video's audio goes to the sound editor (installed first when it is missing). */
  async function editInMenu(anchor) {
    const am = await import("./add-media.js");
    am.setHebrew(he);
    am.openMenu(anchor, T("editInT", "Opens the other editor; \"Return to…\" there brings you back"), [
      { icon: "🎚", label: T("editAudio", "Edit audio in the sound editor"), hint: T("editAudioHint", "comes back into the timeline"), run: () => void openSound() },
    ]);
  }
  $("editIn").onclick = () => void editInMenu($("editIn"));
  async function openSound() {
    if (!source) return;
    play(false);
    await saveEdit();
    busy(T("openingSound", "Taking the sound out for the sound editor…"));
    try { await kesher.call("video.openSound"); } catch (e) { msg(e.message, true); } finally { busy(""); }
  }

  // ---------- open from the chat, export, send ----------

  // ---------- ＋ Add (RESEARCH_LOG "Adding files and objects to the editors"): a video or a picture from the device,
  // this chat or the bank, put into the edit at the playhead (CapCut's "+"), the clip there split around it ----------
  const addedMsg = (n) => (he ? HE.addedClip(n) : `Added: ${n}`);
  /**
   * Puts a video or picture into the edit: at the playhead (the clip there split around it), or with `replace` in place
   * of that clip at its length (a picture lasts as long; a shorter video is slowed to fill it, down to 0.25×).
   */
  async function addClip(fileName, path, bytes, replace) {
    if (!path) throw new Error(T("needChat", "To add clips, open the video editor from a chat"));
    const kind = /\.(png|jpe?g|webp|gif|bmp)$/i.test(fileName) ? "image" : "video";
    const url = mediaUrl(bytes);
    let duration = 5;
    if (kind === "video") {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.src = url;
      duration = await new Promise((resolve, reject) => { v.onloadedmetadata = () => resolve(v.duration); v.onerror = () => reject(new Error(T("cantPlay", "This video cannot be played here"))); });
    }
    // An empty editor: the first video becomes the one it edits.
    if (!source) {
      if (kind === "image") throw new Error(T("startVideo", "Start with a video: a picture goes in once there is one"));
      $("empty").hidden = true;
      $("name").textContent = fileName;
      video.src = url;
      await new Promise((resolve) => { video.onloadedmetadata = resolve; video.onerror = resolve; });
      source = { name: fileName, path, duration };
      media = [{ path, kind, url, duration, name: fileName }];
      loadedM = 0;
      clips = [{ id: nextId++, from: 0, to: duration }];
      chosen = 0; fitZoom(); seek(0); void listMusic();
      return;
    }
    media.push({ path, kind, url, duration, name: fileName });
    const m = media.length - 1;
    remember();
    const old = replace == null ? null : clips[replace];
    if (old) {
      const want = len(old);
      const next = { id: nextId++, from: 0, to: kind === "image" ? want : Math.min(duration, want), m };
      if (kind === "video" && duration < want) next.speed = Math.max(0.25, Math.round((duration / want) * 100) / 100);
      clips.splice(replace, 1, next);
      chosen = replace;
      now = startOf(replace);
      after();
      void saveEdit();
      return msg(addedMsg(fileName));
    }
    const { i, src } = locate(now);
    const c = clips[i];
    let at = clips.length;
    if (c && src - c.from >= 0.1 && c.to - src >= 0.1) { clips.splice(i, 1, { ...c, id: nextId++, to: src }, { ...c, id: nextId++, from: src }); at = i + 1; }
    else if (c) at = src - c.from < 0.1 ? i : i + 1;
    clips.splice(at, 0, { id: nextId++, from: 0, to: duration, m });
    chosen = at;
    now = startOf(at);
    after();
    void saveEdit();
    msg(addedMsg(fileName));
  }
  /**
   * "Open from project" (open-from-project.js): a movie of a found Unity or Unreal project, added as a clip (copied into
   * the chat like a file from the computer, so the export can use it). Saving a video back is not offered.
   */
  async function openProject() {
    const am = await import("./add-media.js");
    const op = await import("./open-from-project.js");
    op.setHebrew(he);
    try {
      const got = await op.openFromProject(["video"]);
      if (!got) return;
      busy(T("loading", "Loading the video…"));
      try { const { path, bytes } = await am.uploadMedia(new File([got.bytes], got.name, { type: "video/mp4" })); await addClip(got.name, path, bytes); } finally { busy(""); }
    } catch (e) { msg(e.message || String(e), true); }
  }
  async function addFrom(from) {
    const am = await import("./add-media.js");
    try {
      if (from === "device" || from === "picture") {
        for (const f of await am.pickDevice(from === "picture" ? "image/*" : "video/*,image/*")) {
          busy(T("loading", "Loading the video…"));
          try { const { path, bytes } = await am.uploadMedia(f); await addClip(f.name, path, bytes); } finally { busy(""); }
        }
        return;
      }
      const it = await am.pickMedia(from, ["video", "image"]);
      if (!it) return;
      busy(T("loading", "Loading the video…"));
      try { const { path, bytes } = await am.takeMedia(it); await addClip(it.name, path, bytes); } finally { busy(""); }
    } catch (e) { msg(e.message || String(e), true); }
  }
  /** A title card (CapCut's text clip, simply): the words drawn on a dark frame of the video's size, added as a picture. */
  async function addTitle() {
    if (!source) return msg(T("startVideo", "Start with a video: a picture goes in once there is one"), true);
    const words = window.prompt(T("titleAsk", "What should the card say?"));
    if (!words?.trim()) return;
    const w = media[0] && loadedM === 0 && video.videoWidth ? video.videoWidth : 1920, h = loadedM === 0 && video.videoHeight ? video.videoHeight : 1080;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.fillStyle = "#111114"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#ffffff"; g.textAlign = "center"; g.textBaseline = "middle"; g.direction = /[\u0590-\u05FF]/.test(words) ? "rtl" : "ltr";
    // The words in lines that fit 80 % of the width, as big as fits.
    let size = Math.round(h / 8), lines = [];
    for (; size > 12; size -= 4) {
      g.font = `700 ${size}px Heebo, Arial, sans-serif`;
      lines = [];
      let line = "";
      for (const word of words.trim().split(/\s+/)) { const t = line ? `${line} ${word}` : word; if (g.measureText(t).width > w * 0.8 && line) { lines.push(line); line = word; } else line = t; }
      lines.push(line);
      if (lines.length * size * 1.3 < h * 0.7) break;
    }
    lines.forEach((l, i) => g.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * size * 1.3));
    const blob = await new Promise((resolve) => c.toBlob(resolve, "image/png"));
    const am = await import("./add-media.js");
    busy(T("loading", "Loading the video…"));
    try {
      const file = new File([blob], `title-${Date.now().toString(36)}.png`, { type: "image/png" });
      const { path, bytes } = await am.uploadMedia(file);
      await addClip(file.name, path, bytes);
      const last = clips[chosen];
      if (last && media[mOf(last)]?.kind === "image") { remember(); last.to = 3; after(); void saveEdit(); }
    } catch (e) { msg(e.message || String(e), true); } finally { busy(""); }
  }
  // ---------- ✦ With AI (FUTURE_FEATURES "Mark it and let the model work"; RESEARCH_LOG): the chosen clip made again
  // from words, at its place and length, as Premiere's Generative Media tool fills a chosen range ----------
  const blobUrl = (b) => new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(b); });
  $("aiClip").onclick = () => {
    const c = clips[chosen];
    if (!c) return msg(T("nothing", "No clip under the playhead"), true);
    $("aiInfo").textContent = `${T("clip", "Clip")} ${chosen + 1} · ${fmt(len(c))}`;
    // A picture clip has no frame of its own to redraw.
    document.querySelector('[name="aiKind"][value="restyle"]').disabled = media[mOf(c)]?.kind === "image";
    document.querySelector('[name="aiKind"][value="continue"]').disabled = media[mOf(c)]?.kind === "image";
    $("aiDialog").showModal();
    $("aiText").focus();
  };
  $("aiDialog").addEventListener("close", () => {
    if ($("aiDialog").returnValue !== "ok") return;
    const words = $("aiText").value.trim();
    if (!words) return msg(T("aiNoWords", "Write what it should be"), true);
    const kind = document.querySelector('[name="aiKind"]:checked').value;
    void (kind === "video" ? videoFromWords(words) : kind === "continue" ? continueShot(words) : pictureFor(words, kind === "restyle"));
  });
  /** A picture from words (or this shot's frame redrawn by the words) in place of the chosen clip, at its length. */
  async function pictureFor(words, restyle) {
    const id = clips[chosen]?.id;
    const { w, h } = frameSize();
    const wide = w >= h;
    let image;
    if (restyle) {
      seek(startOf(chosen) + 0.05);
      await new Promise((r) => setTimeout(r, 250));
      const f = await frameNow();
      if (!f) return;
      image = await blobUrl(f);
    }
    busy(T("picMaking", "Drawing… (a minute or two)"));
    try {
      const [url] = await kesher.call(restyle ? "image.edit" : "image.generate", { prompt: words, width: wide ? 1024 : 576, height: wide ? 576 : 1024, ...(image ? { image, strength: 0.6 } : {}) });
      if (!url) throw new Error("No picture came back.");
      const blob = (await import("./data-url.js")).dataUrlBlob(url);
      const am = await import("./add-media.js");
      const file = new File([blob], `${words.slice(0, 30).replace(/[^\p{L}\p{N}]+/gu, "-")}-${Date.now().toString(36)}.png`, { type: "image/png" });
      const { path, bytes } = await am.uploadMedia(file);
      const at = clips.findIndex((c) => c.id === id);
      await addClip(file.name, path, bytes, at >= 0 ? at : undefined);
    } catch (e) { msg(e.message || String(e), true); } finally { busy(""); }
  }
  /**
   * A video clip from words: the chat's video model makes it (asked through the chat, which asks the person first);
   * the editor watches the chat's files and, when a new video arrives, puts it in place of the clip (slowed to fill it
   * if it is shorter). It waits up to 20 minutes; the editor can be used meanwhile.
   */
  let waitingVideo = null;
  /**
   * Continue this shot (Premiere's reference frames; the chat's animate_picture, Wan 2.2 5B): the clip's last frame
   * goes into the chat, the chat sets it in motion by the words, and the new clip goes in right after this one.
   */
  async function continueShot(words) {
    const i = chosen, c = clips[i];
    if (!c) return;
    seek(startOf(i) + len(c) - 0.05);
    await new Promise((r) => setTimeout(r, 300));
    const f = await frameNow();
    if (!f) return;
    const am = await import("./add-media.js");
    let path;
    try { ({ path } = await am.uploadMedia(new File([f], `last-frame-${Date.now().toString(36)}.png`, { type: "image/png" }))); } catch (e) { return msg(e.message || String(e), true); }
    if (!path) return msg(T("needChat", "To add clips, open the video editor from a chat"), true);
    await waitForVideo(`Continue the shot from its last frame (attached: ${path}): ${words}. Use animate_picture with image ${path} and seconds 5.`, c.id, true);
  }
  // What the chat makes is kept in the bank (the asset store) and what is saved into the chat is in its folder: both.
  const allMedia = async (kind) => (await Promise.all(["chat", "bank"].map((from) => kesher.call("media.list", { from, kind }).catch(() => [])))).flat();
  async function videoFromWords(words) {
    const c = clips[chosen];
    const seconds = Math.max(1, Math.min(5, Math.round(len(c))));
    await waitForVideo(`Make a video clip for my edit: ${words}. Use generate_video with seconds ${seconds}.`, c?.id, false);
  }
  /**
   * Asks the chat (which asks the person first), then watches the chat's files and the bank; the first new video goes
   * in place of the clip `id` (slowed to fill it when shorter) or, with `after`, right after it. Up to 20 minutes.
   */
  async function waitForVideo(ask, id, after) {
    const before = new Set((await allMedia("video")).map((x) => x.id));
    try {
      await kesher.call("chat.ask", { text: ask });
    } catch (e) { return msg(e.message || String(e), true); }
    clearInterval(waitingVideo);
    const until = Date.now() + 20 * 60_000;
    msg(T("aiWaiting", "Asked the chat; the clip goes in by itself when it is ready (a few minutes)"));
    waitingVideo = setInterval(async () => {
      if (Date.now() > until) { clearInterval(waitingVideo); return msg(T("aiLate", "The clip did not come in 20 minutes; add it from the chat's files when it does"), true); }
      const fresh = (await allMedia("video")).find((x) => !before.has(x.id) && !/-edited|clip-edited/.test(x.name));
      if (!fresh) return;
      clearInterval(waitingVideo);
      try {
        const am = await import("./add-media.js");
        const { path, bytes } = await am.takeMedia(fresh);
        const at = clips.findIndex((c) => c.id === id);
        if (after) {
          // At the end of that clip (or of the edit), so it goes in after it.
          now = at >= 0 ? startOf(at) + len(clips[at]) : total();
          await addClip(fresh.name, path, bytes);
        } else await addClip(fresh.name, path, bytes, at >= 0 ? at : undefined);
      } catch (e) { msg(e.message || String(e), true); }
    }, 10_000);
  }


  /** The frame under the playhead as a PNG, or undefined (with a message) when it is not on a video clip. */
  async function frameNow() {
    if (!source) return void msg(T("startVideo", "Start with a video: a picture goes in once there is one"), true);
    const c0 = clips[locate(now).i];
    if (!c0 || media[mOf(c0)]?.kind === "image" || !video.videoWidth) return void msg(T("freezeNone", "Put the playhead on a video clip first"), true);
    const c = document.createElement("canvas");
    c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext("2d").drawImage(video, 0, 0);
    return new Promise((resolve) => c.toBlob(resolve, "image/png"));
  }
  /** This frame as a picture in the chat's files and the bank (Premiere's Export Frame, DaVinci's Grab Still). */
  async function saveFrame() {
    const blob = await frameNow();
    if (!blob) return;
    const am = await import("./add-media.js");
    try {
      const { path } = await am.uploadMedia(new File([blob], `frame-${fmt(now).replace(/[:.]/g, "-")}-${Date.now().toString(36)}.png`, { type: "image/png" }));
      if (!path) throw new Error(T("needChat", "To add clips, open the video editor from a chat"));
      msg(T("frameSaved", "The frame is in the chat's files (and the bank)"));
    } catch (e) { msg(e.message || String(e), true); }
  }
  /** A freeze frame (CapCut's "Freeze"): the frame under the playhead held for 2 s, as a still clip at the playhead. */
  async function addFreeze() {
    const blob = await frameNow();
    if (!blob) return;
    const am = await import("./add-media.js");
    busy(T("loading", "Loading the video…"));
    try {
      const file = new File([blob], `freeze-${Date.now().toString(36)}.png`, { type: "image/png" });
      const { path, bytes } = await am.uploadMedia(file);
      await addClip(file.name, path, bytes);
      const last = clips[chosen];
      if (last && media[mOf(last)]?.kind === "image") { remember(); last.to = 2; after(); void saveEdit(); }
    } catch (e) { msg(e.message || String(e), true); } finally { busy(""); }
  }
  /**
   * A picture made from words as a clip at the playhead (B-roll without a video model): the picture model draws it in
   * the video's shape, it goes into the chat (and the bank), and in as a 5-second still.
   */
  async function addPictureFromWords() {
    if (!source) return msg(T("startVideo", "Start with a video: a picture goes in once there is one"), true);
    const words = window.prompt(T("picWordsAsk", "What to draw? (a sunset over the sea, cinematic…)"));
    if (!words?.trim()) return;
    const { w, h } = frameSize();
    const wide = w >= h;
    busy(T("picMaking", "Drawing… (a minute or two)"));
    try {
      const [url] = await kesher.call("image.generate", { prompt: words.trim(), width: wide ? 1024 : 576, height: wide ? 576 : 1024 });
      if (!url) throw new Error("No picture came back.");
      const blob = (await import("./data-url.js")).dataUrlBlob(url);
      const am = await import("./add-media.js");
      const file = new File([blob], `${words.trim().slice(0, 30).replace(/[^\p{L}\p{N}]+/gu, "-")}-${Date.now().toString(36)}.png`, { type: "image/png" });
      const { path, bytes } = await am.uploadMedia(file);
      await addClip(file.name, path, bytes);
    } catch (e) { msg(e.message || String(e), true); } finally { busy(""); }
  }
  // The chosen clip's colour (colour.js): sliders for brightness, contrast and saturation. One undo step per drag, as the volume.
  const COLOR_SLIDERS = { b: ["colB", 100, (v) => `${v > 0 ? "+" : ""}${v}`], c: ["colC", 100, (v) => `${v}%`], s: ["colS", 100, (v) => `${v}%`] };
  /** Shows the chosen clip's colour in the sliders. */
  function syncColor(c) {
    // Sliders show the colour at the playhead (a keyed setting moves along its curve).
    const col = (c && window.KColor.at(c, Math.max(0, Math.min(len(c), now - startOf(chosen))))) ?? {};
    for (const [n, [id, k, label]] of Object.entries(COLOR_SLIDERS)) {
      $(id).value = String(Math.round((col[n] ?? window.KColor.RANGE[n].def) * k));
      $(id + "V").textContent = label($(id).value);
      $(id).disabled = !c || media[mOf(c)]?.kind === "image";
    }
    $("colorReset").disabled = !c?.color && !window.KColor.animated(c);
    $("colUnkey").hidden = !window.KColor.animated(c);
    $("colKey").disabled = !c || media[mOf(c)]?.kind === "image";
    // The player shows the colour of the clip under the playhead.
    syncGrade(c);
  }
  // ---------- the wheels and the LUT in the player (glgrade.js): a WebGL shader over the video; the SVG filter is the fallback ----------
  const glCanvas = $("glgrade");
  let glr; // undefined: not tried yet, null: no WebGL on this device, else the shader
  const lutParsed = new Map(); // a LUT's .cube text -> its packed strip (parsed once)
  let preCanvas = null; // for the colour sliders, applied before the wheels like the export does
  /** The parsed strip of the LUT a clip uses, or `null` (none chosen, or a file the shader cannot read). */
  function lutOf(c) {
    const cube = c?.lut !== undefined ? luts[c.lut]?.cube : undefined;
    if (!cube) return null;
    if (!lutParsed.has(cube)) { try { lutParsed.set(cube, window.KGL.parseCube(cube)); } catch { lutParsed.set(cube, null); } }
    return lutParsed.get(cube);
  }
  /**
   * Draws the picture through the wheels and the LUT on the shader's canvas. Returns false when it cannot (no WebGL, the
   * browser refuses the frame): the caller then uses the SVG filter.
   */
  function drawGl(c, grade, lut, colorCss) {
    if (glr === undefined) { try { glr = window.KGL.create(glCanvas); } catch { glr = null; } }
    if (!glr || !glr.setLut(lut)) return false;
    let src = !exact.hidden ? exact : video;
    glCanvas.style.filter = "";
    if (colorCss) {
      // The slider colour first, then the wheels, as the export orders them. Where a canvas cannot filter, it goes on after.
      if ("filter" in CanvasRenderingContext2D.prototype && src.videoWidth !== 0) {
        preCanvas ??= document.createElement("canvas");
        const w = src.videoWidth || src.width, h = src.videoHeight || src.height;
        if (preCanvas.width !== w || preCanvas.height !== h) { preCanvas.width = w; preCanvas.height = h; }
        const g = preCanvas.getContext("2d");
        g.filter = colorCss;
        g.drawImage(src, 0, 0, w, h);
        src = preCanvas;
      } else glCanvas.style.filter = colorCss;
    }
    if (!glr.draw(src, window.KGL.params(grade))) return false;
    return true;
  }
  /** The player's colour for the clip under the playhead: the sliders (colour.js `at`), the wheels and the LUT (shader, else the SVG filter). */
  function drawColor() {
    const { i, start } = locate(now);
    const c = clips[i] ?? {};
    const grade = window.KGrade.clean(c.grade);
    const colorCss = window.KColor.css(window.KColor.at(c, now - start)).trim();
    const lut = lutOf(c);
    if ((grade || lut) && drawGl(c, grade, lut, colorCss)) {
      glCanvas.hidden = false;
      video.style.visibility = exact.style.visibility = "hidden";
      if (video.style.filter) video.style.filter = "";
      return;
    }
    glCanvas.hidden = true;
    video.style.visibility = exact.style.visibility = "";
    // The wheels ride on an SVG filter (grade.js `table`): its three curves are only rewritten when the wheels change.
    const key = JSON.stringify(grade ?? null);
    if (key !== gradeKey) {
      gradeKey = key;
      for (const [id, ch] of [["kgR", 0], ["kgG", 1], ["kgB", 2]]) $(id).setAttribute("tableValues", window.KGrade.table(grade ?? {}, ch));
    }
    const look = `${colorCss}${grade ? " url(#kgrade)" : ""}`.trim();
    if (video.style.filter !== look) video.style.filter = look;
  }
  let gradeKey = "null";
  for (const [n, [id, k, label]] of Object.entries(COLOR_SLIDERS)) {
    $(id).oninput = () => { $(id + "V").textContent = label($(id).value); };
    $(id).onchange = () => {
      const c = clips[chosen];
      if (!c) return;
      remember();
      const v = Number($(id).value) / k, f = window.KColor.KEYS[n], r = window.KColor.RANGE[n];
      if (c[f]?.length) c[f] = window.KKeyframes.addKey(c[f], Math.max(0, Math.min(len(c), now - startOf(chosen))), v, undefined, r.min, r.max); // keyed: a key at the playhead
      else c.color = window.KColor.set(c.color, n, v);
      if (!c.color) delete c.color;
      after();
      void saveEdit();
    };
  }
  $("colKey").onclick = () => {
    const c = clips[chosen];
    if (!c) return;
    remember();
    Object.assign(c, window.KColor.keyAll(c, Math.max(0, Math.min(len(c), now - startOf(chosen)))));
    after();
    void saveEdit();
  };
  $("colUnkey").onclick = () => {
    const c = clips[chosen];
    if (!c) return;
    remember();
    clips[chosen] = window.KColor.unkey(c, Math.max(0, Math.min(len(c), now - startOf(chosen))));
    after();
    void saveEdit();
  };
  $("colorReset").onclick = () => {
    const c = clips[chosen];
    if (!c?.color && !window.KColor.animated(c)) return;
    remember();
    delete c.color;
    for (const f of Object.values(window.KColor.KEYS)) delete c[f];
    after();
    void saveEdit();
  };
  // ---------- colour wheels and LUTs (grade.js) ----------
  let luts = []; // [{ name, cube }]: the project's LUTs (.cube texts); a clip's `lut` is a place in this list
  /** Puts each wheel's puck where the chosen clip's grade has it, and the LUT picker on the clip's LUT. */
  function syncGrade(c) {
    const g = window.KGrade.clean(c?.grade) ?? {};
    for (const d of document.querySelectorAll(".disc")) {
      const w = g[d.dataset.w] ?? { x: 0, y: 0 };
      d.firstElementChild.style.left = `${50 + w.x * 50}%`;
      d.firstElementChild.style.top = `${50 - w.y * 50}%`;
      d.style.opacity = c && media[mOf(c)]?.kind !== "image" ? "" : "0.4";
    }
    $("gradeReset").disabled = !g.lift && !g.gamma && !g.gain && c?.lut === undefined;
    const pick = $("lutPick");
    pick.replaceChildren(...[[T("lutNone", "No LUT"), ""], ...luts.map((l, i) => [l.name, String(i)])].map(([text, value]) => Object.assign(document.createElement("option"), { textContent: text, value })));
    pick.value = c?.lut !== undefined && luts[c.lut] ? String(c.lut) : "";
    pick.disabled = !c || media[mOf(c)]?.kind === "image";
    $("lutDel").disabled = !pick.value;
    $("lutAdd").disabled = !c || luts.length >= window.KGrade.MAX_LUTS;
    drawColor();
  }
  for (const d of document.querySelectorAll(".disc")) {
    const move = (e, c) => {
      const box = d.getBoundingClientRect(), r = box.width / 2;
      const x = (e.clientX - box.left - r) / r, y = -(e.clientY - box.top - r) / r;
      const g = window.KGrade.set(c.grade, d.dataset.w, x, y);
      if (g) c.grade = g; else delete c.grade;
      syncGrade(c);
    };
    d.onpointerdown = (e) => {
      const c = clips[chosen];
      if (!c || media[mOf(c)]?.kind === "image") return;
      e.preventDefault();
      remember();
      d.setPointerCapture?.(e.pointerId);
      move(e, c);
      d.onpointermove = (ev) => move(ev, c);
      const up = () => { d.onpointermove = null; d.onpointerup = d.onpointercancel = null; after(); void saveEdit(); };
      d.onpointerup = d.onpointercancel = up;
    };
    // A double tap puts one puck back in the middle; the arrow keys nudge it (for a keyboard).
    d.ondblclick = () => {
      const c = clips[chosen];
      if (!c?.grade?.[d.dataset.w]) return;
      remember();
      const g = window.KGrade.set(c.grade, d.dataset.w, 0, 0);
      if (g) c.grade = g; else delete c.grade;
      after(); void saveEdit();
    };
    d.onkeydown = (e) => {
      const c = clips[chosen], dx = { ArrowRight: 1, ArrowLeft: -1 }[e.key] ?? 0, dy = { ArrowUp: 1, ArrowDown: -1 }[e.key] ?? 0;
      if (!c || (!dx && !dy)) return;
      e.preventDefault();
      remember();
      const w = c.grade?.[d.dataset.w] ?? { x: 0, y: 0 };
      const g = window.KGrade.set(c.grade, d.dataset.w, w.x + dx * 0.05, w.y + dy * 0.05);
      if (g) c.grade = g; else delete c.grade;
      after(); void saveEdit();
    };
  }
  $("gradeReset").onclick = () => {
    const c = clips[chosen];
    if (!c || (!c.grade && c.lut === undefined)) return;
    remember();
    delete c.grade;
    delete c.lut;
    after(); void saveEdit();
  };
  $("lutPick").onchange = () => {
    const c = clips[chosen];
    if (!c) return;
    remember();
    if ($("lutPick").value === "") delete c.lut; else c.lut = Number($("lutPick").value);
    after(); void saveEdit();
  };
  $("lutAdd").onclick = () => $("lutFile").click();
  $("lutFile").onchange = async () => {
    const f = $("lutFile").files?.[0];
    $("lutFile").value = "";
    const c = clips[chosen];
    if (!f || !c) return;
    if (luts.length >= window.KGrade.MAX_LUTS) return msg(T("lutFull", "A project can hold 4 LUTs"), true);
    if (f.size > 8_000_000) return msg(T("lutBig", "The LUT is too big"), true);
    try {
      const cube = await f.text();
      const info = window.KGrade.checkCube(cube);
      const name = (info.title || f.name.replace(/\.cube$/i, "")).replace(/\s+/g, " ").slice(0, 40) || "LUT";
      remember();
      luts.push({ name, cube });
      c.lut = luts.length - 1;
      after(); void saveEdit();
    } catch { msg(T("lutBad", "Not a usable 3D LUT (.cube)"), true); }
  };
  // Removing a LUT from the project: clips that used it lose it, the later ones move up one place.
  $("lutDel").onclick = () => {
    const i = Number($("lutPick").value);
    if ($("lutPick").value === "" || !luts[i]) return;
    remember();
    luts.splice(i, 1);
    for (const k of clips) { if (k.lut === i) delete k.lut; else if (k.lut > i) k.lut--; }
    after(); void saveEdit();
  };
  // The chosen clip's volume (0–200 %), heard in the player and applied in the export.
  $("clipVol").oninput = () => { $("clipVolV").textContent = `${$("clipVol").value}%`; };
  $("clipVol").onchange = () => {
    const c = clips[chosen];
    if (!c) return;
    remember();
    const v = Number($("clipVol").value) / 100;
    if (v === 1) delete c.vol; else c.vol = v;
    after();
    void saveEdit();
  };
  // The chosen clip's own way in: as the edit's "Between clips", a plain cut, or another transition.
  $("into").onchange = () => {
    const c = clips[chosen];
    if (!c) return;
    remember();
    const k = $("into").value;
    if (!k) delete c.into; else c.into = { kind: k, seconds: Number($("transSec").value) };
    after();
    void saveEdit();
  };
  // ---------- voice clean-up (voice.js): rumble cut, noise reduction, de-essing and an even level, done by FFmpeg in the export ----------
  /** Shows the chosen clip's voice settings; a picture clip or a clip with no sound has none. */
  function syncVoice(c) {
    const v = window.KVoice.clean(c?.voice) ?? {};
    const off = !c || media[mOf(c)]?.kind === "image";
    $("voiceN").value = String(v.n ?? 0);
    $("voiceR").checked = !!v.r;
    $("voiceS").checked = !!v.s;
    $("voiceL").checked = !!v.l;
    for (const id of ["voiceN", "voiceR", "voiceS", "voiceL"]) $(id).disabled = off;
    $("voiceReset").disabled = off || !c.voice;
  }
  /** One voice setting changed on the chosen clip: one undo step, saved at once. */
  function setVoice(name, value) {
    const c = clips[chosen];
    if (!c) return;
    remember();
    const v = window.KVoice.set(c.voice, name, value);
    if (v) c.voice = v; else delete c.voice;
    after();
    void saveEdit();
  }
  $("voiceN").onchange = () => setVoice("n", Number($("voiceN").value));
  $("voiceR").onchange = () => setVoice("r", $("voiceR").checked);
  $("voiceS").onchange = () => setVoice("s", $("voiceS").checked);
  $("voiceL").onchange = () => setVoice("l", $("voiceL").checked);
  $("voiceReset").onclick = () => {
    const c = clips[chosen];
    if (!c?.voice) return;
    remember();
    delete c.voice;
    after();
    void saveEdit();
  };
  // The chosen clip's speed (its sound keeps its pitch: FFmpeg's atempo).
  $("speed").onchange = () => {
    const c = clips[chosen];
    if (!c) return;
    remember();
    const v = Number($("speed").value);
    // The keys are in played seconds: a faster clip is shorter, so they move closer.
    for (const [n, r] of Object.entries(KF.PROPS)) if (c[n]?.length) c[n] = KF.clean(c[n].map((k) => ({ ...k, t: (k.t * spd(c)) / v })), r.min, r.max);
    if (v === 1) delete c.speed; else c.speed = v;
    after();
    void saveEdit();
  };
  // ---------- markers, snapping and deleting a range (timeline.js) ----------
  /** Where a drag may stick: the clips' edges, the markers, the text and music edges, the range's ends, and the playhead (minus `skip`). */
  function snapPoints(skip = []) {
    const pts = [...window.KTimeline.edgeTimes(clips), ...markers.map((m) => m.t), now, total()];
    for (const t of texts) pts.push(t.start, t.end);
    if (music) pts.push(music.start);
    if (rangeA !== null) pts.push(rangeA);
    if (rangeB !== null) pts.push(rangeB);
    return pts.filter((p) => !skip.some((s) => Math.abs(s - p) < 1e-6));
  }
  /** `t` stuck to the nearest edge or marker within about 8 px of the timeline (when the magnet is on). */
  const snapT = (t, skip) => ($("snapOn").checked ? window.KTimeline.snap(t, snapPoints(skip), 8 / zoom).t : t);
  /** The markers and the range over the video lane (the lane scrolls with the timeline, so these do too). */
  function drawMarks() {
    const box = $("markBands");
    const kids = markers.map((m) => {
      const d = document.createElement("div");
      d.className = "mk";
      d.style.left = `${m.t * zoom}px`;
      const b = document.createElement("b");
      b.textContent = "◆";
      b.title = m.label || fmt(m.t);
      b.onpointerdown = (e) => { e.stopPropagation(); seek(m.t); };
      d.append(b);
      if (m.label) {
        const nm = document.createElement("span");
        nm.className = "mk-name";
        nm.dir = "auto";
        nm.textContent = m.label;
        d.append(nm);
      }
      return d;
    });
    drawMarkList();
    if (rangeA !== null || rangeB !== null) {
      const r = document.createElement("div");
      r.className = "rng";
      const a = rangeA ?? rangeB, b = rangeB ?? rangeA;
      r.style.left = `${Math.min(a, b) * zoom}px`;
      r.style.width = `${Math.max(2, Math.abs(b - a) * zoom)}px`;
      kids.push(r);
    }
    box.replaceChildren(...kids);
    const ok = rangeA !== null && rangeB !== null && Math.abs(rangeB - rangeA) > 0.05;
    $("rangeDel").disabled = !ok;
    $("rangeInfo").textContent = ok ? (he ? HE.rangeInfo(fmt(Math.min(rangeA, rangeB)), fmt(Math.max(rangeA, rangeB))) : `Range ${fmt(Math.min(rangeA, rangeB))} to ${fmt(Math.max(rangeA, rangeB))} (${Math.abs(rangeB - rangeA).toFixed(1)} s)`) : T("rangeNone", "Mark the range's start and end (I, O)");
  }
  /** The marker chips under the buttons (tap one to go there) and the name box of the marker at the playhead. */
  function drawMarkList() {
    const here = window.KTimeline.markerNear(markers, now);
    // The playhead calls this on every tick: only rebuild the chips when a marker, a name or the marker under the playhead changed.
    const sig = `${markers.map((m) => `${m.t}:${m.label}`).join("|")}@${here?.t ?? ""}`;
    if (sig !== markSig) {
      markSig = sig;
      buildMarkList(here);
    }
    if (document.activeElement !== $("markName")) $("markName").value = here?.label ?? "";
  }
  /** Builds the marker chips (one per marker, the one under the playhead marked). */
  function buildMarkList(here) {
    $("markList").replaceChildren(...markers.map((m) => {
      const b = document.createElement("button");
      b.dir = "auto";
      b.className = m === here ? "on" : "";
      b.textContent = `◆ ${fmt(m.t)}${m.label ? ` ${m.label}` : ""}`;
      b.title = m.label || fmt(m.t);
      b.onclick = () => seek(m.t);
      return b;
    }));
    $("markList").hidden = !markers.length;
  }
  /** Names the marker at the playhead (an empty name clears it); typing a name where there is no marker makes one there. */
  function nameMark() {
    const label = $("markName").value;
    const had = window.KTimeline.markerNear(markers, now);
    if (!had && !label.trim()) return;
    markers = had ? window.KTimeline.renameMarker(markers, now, label) : window.KTimeline.addMarker(markers, now, label);
    void saveEdit();
    render();
  }
  $("markName").onchange = nameMark;
  $("markName").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); nameMark(); $("markName").blur(); } e.stopPropagation(); };
  function addMark() {
    markers = window.KTimeline.addMarker(markers, now);
    void saveEdit();
    render();
  }
  function stepMark(dir) {
    const t = window.KTimeline.stepMarker(markers, now, dir);
    if (t === undefined) return msg(T("markNoMore", "No more markers"));
    seek(t);
  }
  function removeMark() {
    const near = markers.find((m) => Math.abs(m.t - now) < 0.1);
    if (!near) return msg(T("markNone", "No marker here"));
    markers = markers.filter((m) => m !== near);
    void saveEdit();
    render();
  }
  function setRange(end) {
    if (end === "in") rangeA = now; else rangeB = now;
    render();
  }
  /** Cuts the In-Out range out of every clip and closes the gap; one undo step (texts, music, the ducking points and the markers move along unless the tick is off). */
  function deleteRange() {
    if (rangeA === null || rangeB === null) return msg(T("rangeNone", "Mark the range's start and end (I, O)"), true);
    const r = window.KTimeline.rippleDelete(clips, rangeA, rangeB, () => nextId++, window.KRamp.slice);
    if (!r.removed) return msg(T("rangeMiss", "The range does not touch the edit"), true);
    const baseO = overlaySnap();
    remember($("ovOn").checked);
    clips = r.clips;
    moveOverlays(baseO, { kind: "gap", cutsMusic: true, lo: Math.min(rangeA, rangeB), hi: Math.max(rangeA, rangeB) });
    for (const c of clips) for (const [n, p] of Object.entries(window.KKeyframes.PROPS)) if (c[n]?.length) c[n] = window.KKeyframes.clean(c[n], p.min, p.max);
    now = Math.min(Math.min(rangeA, rangeB), Math.max(0, total() - 0.01));
    rangeA = rangeB = null;
    chosen = Math.min(chosen, clips.length - 1);
    after();
    msg(he ? HE.rangeGone(r.removed.toFixed(1)) : `Removed ${r.removed.toFixed(1)} s and closed the gap (Ctrl+Z undoes it)`);
    void saveEdit();
  }
  $("markAdd").onclick = addMark;
  $("markPrev").onclick = () => stepMark(-1);
  $("markNext").onclick = () => stepMark(1);
  $("markDel").onclick = removeMark;
  $("rangeIn").onclick = () => setRange("in");
  $("rangeOut").onclick = () => setRange("out");
  $("rangeDel").onclick = deleteRange;
  $("rangeClear").onclick = () => { rangeA = rangeB = null; render(); };
  // The chosen clip's speed ramp (CapCut's Curve speed): the clip becomes a few pieces that each play at one speed
  // (ramp.js), so the timeline, the player and the export need nothing new; one undo step takes it back.
  for (const p of window.KRamp.PRESETS) {
    const o = document.createElement("option");
    o.value = p.id;
    o.textContent = he ? p.he : p.en;
    $("ramp").append(o);
  }
  $("ramp").append(new Option(T("rampOwn", "Draw by hand…"), "draw"));
  $("ramp").onchange = () => {
    const id = $("ramp").value, preset = window.KRamp.PRESETS.find((p) => p.id === id);
    $("ramp").value = "";
    if (id === "draw") { $("rampDraw").hidden = false; drawRamp(); }
    else if (preset) applyRamp(preset.keys);
  };
  // Drawing the curve by hand (Premiere's and CapCut's curve graph): the point maths is in ramp.js.
  let drawn = window.KRamp.FLAT(), dragKey = -1, lastTap = { i: -1, at: 0 };
  function drawRamp() {
    const cv = $("rampGraph"), w = cv.clientWidth, h = cv.clientHeight, d = window.devicePixelRatio || 1;
    if (!w) return;
    cv.width = Math.round(w * d);
    cv.height = Math.round(h * d);
    const g = cv.getContext("2d"), css = getComputedStyle(cv);
    g.scale(d, d);
    // 10 px of room round the curve, so a point at the edge is whole and easy to reach.
    const X = (t) => 10 + t * (w - 20), Y = (v) => 10 + window.KRamp.graphY(v) * (h - 20);
    g.font = "10px sans-serif";
    g.fillStyle = css.color;
    g.strokeStyle = css.color;
    for (const v of [4, 2, 1, 0.5, 0.25]) {
      g.globalAlpha = v === 1 ? 0.5 : 0.18;
      g.beginPath(); g.moveTo(X(0), Y(v)); g.lineTo(X(1), Y(v)); g.stroke();
      g.globalAlpha = 0.7;
      g.fillText(`${v}×`, X(0) + 3, v === 0.25 ? Y(v) - 3 : Y(v) + 10);
    }
    g.globalAlpha = 1;
    g.strokeStyle = g.fillStyle = "#4aa3ff";
    g.lineWidth = 2;
    g.beginPath();
    for (let i = 0; i <= 100; i++) g[i ? "lineTo" : "moveTo"](X(i / 100), Y(window.KRamp.speedAt(drawn, i / 100)));
    g.stroke();
    for (const k of drawn) { g.beginPath(); g.arc(X(k.t), Y(k.v), 6, 0, Math.PI * 2); g.fill(); }
  }
  /** A pointer place as shares of the graph (inside its 10 px frame). */
  const rampAt = (e) => {
    const r = $("rampGraph").getBoundingClientRect();
    return { x: (e.clientX - r.left - 10) / (r.width - 20), y: (e.clientY - r.top - 10) / (r.height - 20), rx: 20 / (r.width - 20), ry: 20 / (r.height - 20) };
  };
  $("rampGraph").onpointerdown = (e) => {
    const p = rampAt(e);
    let i = window.KRamp.hit(drawn, p.x, p.y, p.rx, p.ry);
    const again = i >= 0 && lastTap.i === i && e.timeStamp - lastTap.at < 350;
    lastTap = { i, at: e.timeStamp };
    if (again) { drawn = window.KRamp.removeKey(drawn, i); lastTap.i = -1; return drawRamp(); }
    if (i < 0) ({ keys: drawn, i } = window.KRamp.addKey(drawn, p.x, p.y));
    dragKey = i;
    $("rampGraph").setPointerCapture(e.pointerId);
    drawRamp();
  };
  $("rampGraph").onpointermove = (e) => {
    if (dragKey < 0) return;
    const p = rampAt(e);
    drawn = window.KRamp.moveKey(drawn, dragKey, p.x, p.y);
    drawRamp();
  };
  $("rampGraph").onpointerup = $("rampGraph").onpointercancel = () => { dragKey = -1; };
  $("rampFlat").onclick = () => { drawn = window.KRamp.FLAT(); drawRamp(); };
  $("rampClose").onclick = () => { $("rampDraw").hidden = true; };
  $("rampApply").onclick = () => {
    if (!window.KRamp.clean(drawn).length) return msg(T("rampFlatMsg", "The curve is straight: move a point first"), true);
    if (applyRamp(drawn)) $("rampDraw").hidden = true;
  };
  window.addEventListener("resize", () => { if (!$("rampDraw").hidden) drawRamp(); });
  /** Replaces the chosen clip by the pieces of a ramp; true when it did. */
  function applyRamp(keys) {
    const c = clips[chosen];
    if (!c || media[mOf(c)]?.kind === "image") return false;
    const pieces = window.KRamp.pieces(c.from, c.to, keys), base = spd(c);
    if (pieces.length < 2) { msg(T("tooShort", "Too short to split here"), true); return false; }
    remember();
    clips.splice(chosen, 1, ...pieces.map((p, i) => {
      // This piece's stretch as played before (at the clip's own speed) and after (at its new speed): its keys move and stretch to fit.
      const a = (p.from - c.from) / base, b = (p.to - c.from) / base, scale = (p.to - p.from) / p.speed / (b - a);
      const piece = { ...c, id: nextId++, from: p.from, to: p.to };
      for (const [n, r] of Object.entries(window.KKeyframes.PROPS)) if (c[n]?.length) piece[n] = window.KKeyframes.clean(window.KRamp.slice(c[n], a, b, scale), r.min, r.max);
      if (p.speed === 1) delete piece.speed; else piece.speed = p.speed;
      if (i) delete piece.into;
      return piece;
    }));
    after();
    msg(he ? HE.rampDone(pieces.length) : `Speed ramp applied: ${pieces.length} pieces (Ctrl+Z undoes it)`);
    void saveEdit();
    return true;
  }
  // ---------- turn and flip (orient.js) ----------
  /** Enables the turn and flip buttons for the chosen clip and marks the ones that are on. */
  function syncOrient(c) {
    const o = window.KOrient.clean(c?.orient);
    for (const id of ["orL", "orR", "orFH", "orFV"]) $(id).disabled = !c;
    $("orFH").classList.toggle("on", !!o?.flipH);
    $("orFV").classList.toggle("on", !!o?.flipV);
    $("orientReset").disabled = !o;
  }
  /** Changes the chosen clip's setting by `f` (one undo step), then redraws and saves. */
  function changeOrient(f) {
    const c = clips[chosen];
    if (!c) return;
    remember();
    const o = f(c.orient);
    if (o) c.orient = o; else delete c.orient;
    after();
    void saveEdit();
  }
  $("orL").onclick = () => changeOrient((o) => window.KOrient.turnBy(o, -1));
  $("orR").onclick = () => changeOrient((o) => window.KOrient.turnBy(o, 1));
  $("orFH").onclick = () => changeOrient((o) => window.KOrient.flip(o, "h"));
  $("orFV").onclick = () => changeOrient((o) => window.KOrient.flip(o, "v"));
  $("orientReset").onclick = () => changeOrient(() => undefined);
  // ---------- straighten and crop (crop.js) ----------
  /** The slider of each side (a function declaration, so the player can draw before this section has run). */
  function cropSides() { return { l: "cropL", t: "cropT", r: "cropR", b: "cropB" }; }
  /** The chosen clip's picture size in pixels after its quarter turn (0 by 0 until the video has loaded). */
  function pictureSize(c) {
    const el = still.hidden ? video : still;
    const w = el.videoWidth || el.naturalWidth || 0, h = el.videoHeight || el.naturalHeight || 0;
    return window.KOrient.sideways(window.KOrient.clean(c?.orient)) ? { w: h, h: w } : { w, h };
  }
  /** Shows the chosen clip's crop in the sliders and enables the buttons. */
  function syncCrop(c) {
    const k = window.KCrop.clean(c?.crop), sd = window.KCrop.sides(k), ready = !!c && pictureSize(c).w > 0;
    $("cropAngle").value = String(k?.angle ?? 0);
    $("cropAngleV").textContent = `${k?.angle ?? 0}°`;
    for (const [s, id] of Object.entries(cropSides())) { $(id).value = String(sd[s]); $(id + "V").textContent = `${sd[s]}%`; $(id).disabled = !ready; }
    for (const id of ["cropAngle", "cropS0", "cropS169", "cropS916", "cropS11", "cropS45", "cropS43", "cropFit"]) $(id).disabled = !ready;
    $("cropReset").disabled = !k;
  }
  /** Changes the chosen clip's crop by `f` (a slider drag is one undo step), then redraws; `done` saves it. */
  function changeCrop(f, done = true) {
    const c = clips[chosen];
    if (!c) return;
    if (done) remember(); else if (!sliding) { remember(); sliding = true; }
    const k = f(c.crop, pictureSize(c));
    if (k) c.crop = k; else delete c.crop;
    if (done) { after(); void saveEdit(); } else drawOpacity();
  }
  /** The picture's size after its quarter turn on screen, the frame the crop box lives in (as crop.js `view` computes it). */
  function cropFrameSize(c, pic) {
    const side = window.KOrient.sideways(window.KOrient.clean(c?.orient));
    const fit = side ? Math.min(pic.w, pic.h) / Math.max(pic.w, pic.h) : 1;
    return side ? { w: pic.h * fit, h: pic.w * fit } : { w: pic.w, h: pic.h };
  }
  /** Places the crop box over the picture (same move and angle as the picture), or hides it when `c` is nothing. */
  function drawCropBox(c, pic, move, angle) {
    const over = $("cropOver");
    over.hidden = !c;
    $("cropDrag").setAttribute("aria-pressed", String(cropEdit));
    if (!c) return;
    const f = cropFrameSize(c, pic), k = window.KCrop.clean(c.crop) ?? { x: 0, y: 0, w: 1, h: 1 };
    Object.assign(over.style, { left: "50%", top: "50%", width: `${f.w}px`, height: `${f.h}px`, marginLeft: `${-f.w / 2}px`, marginTop: `${-f.h / 2}px`, transform: [move, angle ? `rotate(${angle}deg)` : ""].filter(Boolean).join(" ") });
    Object.assign($("cropRect").style, { left: `${k.x * 100}%`, top: `${k.y * 100}%`, width: `${k.w * 100}%`, height: `${k.h * 100}%` });
  }
  $("cropDrag").onclick = () => { cropEdit = !cropEdit; drawOpacity(); };
  // One drag of the box or a handle is one undo step; the pointer's move is turned back by the picture's angle.
  $("cropOver").addEventListener("pointerdown", (e) => {
    const c = clips[chosen], handle = e.target.closest?.("[data-h]")?.dataset.h;
    if (!c || !handle) return;
    e.preventDefault();
    const f = cropFrameSize(c, { w: (still.hidden ? video : still).clientWidth, h: (still.hidden ? video : still).clientHeight });
    const angle = window.KCrop.clean(c.crop)?.angle ?? 0, base = window.KCrop.clean(c.crop), x0 = e.clientX, y0 = e.clientY;
    remember();
    const grab = e.target;
    grab.setPointerCapture?.(e.pointerId);
    const onMove = (m) => {
      const d = window.KCrop.frameDelta(m.clientX - x0, m.clientY - y0, angle, f.w, f.h);
      const k = window.KCrop.drag(base, handle, d.dx, d.dy);
      if (k) c.crop = k; else delete c.crop;
      drawOpacity();
    };
    const onUp = () => {
      grab.removeEventListener("pointermove", onMove);
      grab.removeEventListener("pointerup", onUp);
      grab.removeEventListener("pointercancel", onUp);
      void saveEdit();
      render();
    };
    grab.addEventListener("pointermove", onMove);
    grab.addEventListener("pointerup", onUp);
    grab.addEventListener("pointercancel", onUp);
  });
  const cropDone = () => { sliding = false; void saveEdit(); render(); };
  $("cropAngle").oninput = () => changeCrop((k, p) => window.KCrop.straighten(k, Number($("cropAngle").value), p.w, p.h), false);
  $("cropAngle").onchange = cropDone;
  for (const [s, id] of Object.entries(cropSides())) {
    $(id).oninput = () => changeCrop((k) => window.KCrop.setSide(k, s, Number($(id).value)), false);
    $(id).onchange = cropDone;
  }
  for (const [id, r] of [["cropS0", "free"], ["cropS169", "16:9"], ["cropS916", "9:16"], ["cropS11", "1:1"], ["cropS45", "4:5"], ["cropS43", "4:3"]]) $(id).onclick = () => changeCrop((k, p) => window.KCrop.shape(k, r, p.w, p.h));
  $("cropFit").onclick = () => changeCrop((k, p) => window.KCrop.straighten(k, window.KCrop.clean(k)?.angle ?? 0, p.w, p.h));
  $("cropReset").onclick = () => changeCrop(() => undefined);
  // ---------- opacity keys (keyframes.js) ----------
  /** The chosen clip's opacity keys, and the playhead's time inside it. */
  const opacityNow = () => {
    const c = clips[chosen];
    return { c, keys: c?.[prop] ?? [], at: c ? Math.max(0, Math.min(len(c), now - startOf(chosen))) : 0 };
  };
  /** The picture's opacity at the playhead (the player shows it over the dark well, so 0 is black), and the inspector with it. */
  function drawOpacity() {
    const { i, start } = locate(now);
    const o = KF.valueAt(clips[i]?.opacity, now - start, 1);
    video.style.opacity = exact.style.opacity = glCanvas.style.opacity = still.style.opacity = o >= 1 ? "" : String(o);
    // Size and place: the picture moves inside the player (a fraction of its own size, as the export moves it by the frame's).
    const sc = KF.valueAt(clips[i]?.scale, now - start, 1), px = KF.valueAt(clips[i]?.x, now - start, 0), py = KF.valueAt(clips[i]?.y, now - start, 0);
    // Turn and flip (orient.js): after the move, so the clip turns around its own middle; shrunk to fit when on its side.
    const move = sc === 1 && !px && !py ? "" : `translate(${(px * 100).toFixed(2)}%, ${(py * 100).toFixed(2)}%) scale(${sc})`;
    const turned = window.KOrient.css(clips[i]?.orient, video.clientWidth || still.clientWidth, video.clientHeight || still.clientHeight);
    // Straighten and crop (crop.js): the picture turns by its angle and the cut rectangle is enlarged to the player; each
    // picture is clipped to that rectangle (canvases fill the player, the video and the still are as big as their picture).
    const area = video.parentElement, shown = still.hidden ? video : still;
    // Crop keys move a window inside that crop over the clip's time.
    const [kz, kx, ky] = ["kz", "kx", "ky"].map((n) => KF.valueAt(clips[i]?.[n], now - start, KF.PROPS[n].def));
    const cv = window.KCrop.view(window.KCrop.windowed(clips[i]?.crop, kz, kx, ky), window.KOrient.clean(clips[i]?.orient), { w: shown.clientWidth, h: shown.clientHeight }, { w: area.clientWidth, h: area.clientHeight });
    // While the crop box is being dragged on the picture, the whole picture shows (turned by the angle, not cut or enlarged).
    const editing = cropEdit && !!clips[i] && pictureSize(clips[i]).w > 0;
    const angleNow = window.KCrop.clean(clips[i]?.crop)?.angle ?? 0;
    const shownView = editing ? { scale: "", turn: angleNow ? `rotate(${angleNow}deg)` : "", clip: () => "" } : cv;
    video.style.transform = exact.style.transform = glCanvas.style.transform = still.style.transform = [move, shownView?.scale, shownView?.turn, turned].filter(Boolean).join(" ");
    video.style.clipPath = shownView ? shownView.clip(video.clientWidth, video.clientHeight) : "";
    still.style.clipPath = shownView ? shownView.clip(still.clientWidth, still.clientHeight) : "";
    exact.style.clipPath = glCanvas.style.clipPath = shownView ? shownView.clip(area.clientWidth, area.clientHeight) : "";
    drawCropBox(editing ? clips[i] : undefined, { w: shown.clientWidth, h: shown.clientHeight }, move, angleNow);
    syncOrient(clips[i]);
    syncCrop(clips[i]);
    drawMarkList();
    drawColor();
    const { c, keys, at } = opacityNow();
    $("opacity").disabled = !c;
    if (!sliding) $("opacity").value = String(Math.round(KF.valueAt(keys, at, PR().def) * 100));
    $("opacityV").textContent = `${$("opacity").value}%`;
    $("curvePh").style.left = c ? `${(at / Math.max(0.001, len(c))) * 100}%` : "0";
  }
  /** The curve's line and one diamond for each key. */
  function drawCurve() {
    const { c, keys } = opacityNow();
    const l = c ? Math.max(0.001, len(c)) : 1;
    const box = $("curve");
    box.querySelectorAll("i").forEach((x) => x.remove());
    if (keySel >= keys.length || keyClip !== c?.id) keySel = -1;
    keyClip = c?.id ?? 0;
    // Sampled, so ease and hold show their real shape.
    const pts = [];
    const { min, max, def } = PR(), unit = (v) => (v - min) / (max - min);
    for (let s = 0; s <= 100; s += 2) pts.push(`${s},${(4 + (1 - unit(KF.valueAt(keys, (s / 100) * l, def))) * 32).toFixed(1)}`);
    $("curveLine").setAttribute("points", pts.join(" "));
    keys.forEach((k, n) => {
      const d = document.createElement("i");
      d.style.left = `${Math.min(100, (k.t / l) * 100)}%`;
      d.style.top = `calc(${((4 + (1 - unit(k.v)) * 32) / 40) * 100}%)`;
      d.className = n === keySel ? "on" : "";
      d.dataset.k = String(n);
      box.append(d);
    });
    $("easeRow").hidden = keySel < 0;
    if (keySel >= 0) $("keyEase").value = keys[keySel].ease ?? "linear";
    $("keyDel").disabled = keySel < 0;
    $("keyAdd").disabled = !c;
    drawOpacity();
  }
  /** Puts the key (at the playhead, or `t`) with value `v` into the chosen clip; the clip keeps no key of its own until then. */
  function putKey(v, t) {
    const { c, keys, at } = opacityNow();
    if (!c) return;
    const next = keys.length ? KF.addKey(keys, t ?? at, v, undefined, PR().min, PR().max) : [{ t: 0, v }];
    keySel = next.findIndex((k) => Math.abs(k.t - (keys.length ? t ?? at : 0)) < 0.05);
    c[prop] = next;
    drawCurve();
  }
  $("opacity").oninput = () => {
    if (!clips[chosen]) return;
    if (!sliding) { remember(); sliding = true; }
    putKey(Math.min(PR().max, Math.max(PR().min, Number($("opacity").value) / 100)));
  };
  $("opacity").onchange = () => { sliding = false; void saveEdit(); render(); };
  // The property the slider and the curve edit: the slider shows percent (size 25 to 400, place -100 to 100).
  $("keyProp").onchange = () => {
    prop = KF.PROPS[$("keyProp").value] ? $("keyProp").value : "opacity";
    $("opacity").min = String(PR().min * 100);
    $("opacity").max = String(PR().max * 100);
    keySel = -1;
    drawCurve();
  };
  $("keyAdd").onclick = () => {
    const { c, keys, at } = opacityNow();
    if (!c) return;
    remember();
    putKey(KF.valueAt(keys, at, PR().def));
    void saveEdit();
    render();
  };
  $("keyDel").onclick = () => {
    const { c, keys } = opacityNow();
    if (!c || keySel < 0) return;
    remember();
    const next = KF.removeKey(keys, keySel);
    if (next.length) c[prop] = next; else delete c[prop];
    keySel = -1;
    void saveEdit();
    render();
  };
  $("keyEase").onchange = () => {
    const { c, keys } = opacityNow();
    if (!c || keySel < 0) return;
    remember();
    c[prop] = KF.setEase(keys, keySel, $("keyEase").value);
    void saveEdit();
    render();
  };
  // A tap on a diamond chooses its key and goes to it; a tap on the strip goes to that time; a drag on a chosen
  // diamond moves the key (time and value).
  $("curve").onpointerdown = (e) => {
    const { c, keys } = opacityNow();
    if (!c) return;
    const box = $("curve").getBoundingClientRect();
    const l = Math.max(0.001, len(c));
    const timeOf = (ev) => Math.max(0, Math.min(1, (ev.clientX - box.left) / box.width)) * l;
    const valueOf = (ev) => PR().min + Math.max(0, Math.min(1, 1 - ((ev.clientY - box.top) / box.height - 0.1) / 0.8)) * (PR().max - PR().min);
    const hit = e.target.dataset?.k;
    if (hit === undefined) { seek(startOf(chosen) + timeOf(e)); return; }
    keySel = Number(hit);
    seek(startOf(chosen) + keys[keySel].t);
    let moved = false;
    const move = (ev) => {
      if (!moved) { remember(); moved = true; }
      c[prop] = KF.moveKey(c[prop], keySel, timeOf(ev), valueOf(ev), PR().min, PR().max);
      keySel = c[prop].findIndex((k) => Math.abs(k.t - timeOf(ev)) < 0.05);
      drawCurve();
    };
    const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); if (moved) { void saveEdit(); render(); } else drawCurve(); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  /** Text over the video from the playhead (3 s, a dark box low in the frame; change it in the inspector). */
  function addText() {
    if (!source) return msg(T("startVideo", "Start with a video: a picture goes in once there is one"), true);
    const words = window.prompt(T("textAsk", "What should it say?"));
    if (!words?.trim()) return;
    const start = Math.min(now, Math.max(0, total() - 0.5));
    const t = { id: nextText++, text: words.trim(), start, end: Math.min(total(), start + 3), style: "box", pos: "bottom" };
    texts.push(t);
    chosenText = t.id;
    showTextTools();
    void saveEdit();
    render();
  }
  /** The inspector's text tools for the chosen text: its look, its place, and delete. */
  function showTextTools() {
    const t = texts.find((x) => x.id === chosenText);
    $("textTools").hidden = !t;
    if (!t) return;
    $("textStyle").value = t.style;
    $("textPos").value = t.pos;
    $("textFont").value = t.font ?? "sans";
    $("textSize").value = t.size ?? "";
    $("textColor").value = t.color ?? "#ffffff";
    $("textOutline").value = t.outline ?? "";
    $("textAnim").value = t.anim ?? "fade";
    $("textSpeed").value = t.animSpeed ?? "normal";
    // The times follow a drag on the text lane, but not while one of them is being typed into.
    for (const [id, v] of [["textStart", t.start], ["textEnd", t.end]]) if (document.activeElement !== $(id)) $(id).value = v.toFixed(1);
    showTextKeys();
  }
  /** Changes one field of the chosen text, then saves and draws again. */
  const setChosenText = (fn) => { const t = texts.find((x) => x.id === chosenText); if (t) { fn(t); void saveEdit(); render(); } };
  $("textFont").onchange = () => setChosenText((t) => { t.font = $("textFont").value; });
  $("textSize").onchange = () => setChosenText((t) => { if ($("textSize").value) t.size = $("textSize").value; else delete t.size; });
  $("textColor").onchange = () => setChosenText((t) => { const c = window.KTextStyle.clean({ color: $("textColor").value }).color; if (c && c !== "#ffffff") t.color = c; else delete t.color; });
  $("textOutline").onchange = () => setChosenText((t) => { if ($("textOutline").value) t.outline = $("textOutline").value; else delete t.outline; });
  // In / out animation: the default (fade, normal) is not stored, so an older text is unchanged.
  const setAnim = () => setChosenText((t) => { delete t.anim; delete t.animSpeed; Object.assign(t, window.KTextAnim.clean({ anim: $("textAnim").value, animSpeed: $("textSpeed").value })); });
  $("textAnim").onchange = setAnim;
  $("textSpeed").onchange = setAnim;
  // Text keyframes (textkeys.js): the picked curve's value at the playhead; the slider sets a key there, ◆ keeps the value as a key.
  const tkProp = () => (window.KTextKeys.RANGES[$("tkProp").value] ? $("tkProp").value : "o");
  const tkText = () => texts.find((x) => x.id === chosenText);
  const tkRel = (t) => Math.min(Math.max(0, now - t.start), t.end - t.start);
  /** Puts the slider, its label and the key buttons in step with the chosen text, curve and playhead. */
  function showTextKeys() {
    const t = tkText();
    if (!t) return;
    const p = tkProp(), [min, max] = window.KTextKeys.RANGES[p], v = window.KTextKeys.at(t.keys, tkRel(t))[p];
    $("tkValue").min = String(min); $("tkValue").max = String(max);
    if (document.activeElement !== $("tkValue")) $("tkValue").value = String(v);
    $("tkLabel").textContent = p === "o" || p === "s" ? `${Math.round(v * 100)}%` : `${v > 0 ? "+" : ""}${Math.round(v * 100)}%`;
    $("tkDel").disabled = !window.KTextKeys.hasKeyAt(t.keys, p, tkRel(t));
  }
  const setTextKey = (value) => setChosenText((t) => { t.keys = window.KTextKeys.setKey(t.keys, tkProp(), tkRel(t), value, t.end - t.start); if (!Object.keys(t.keys).length) delete t.keys; });
  $("tkProp").onchange = showTextKeys;
  $("tkAdd").onclick = () => { const t = tkText(); if (t) setTextKey(window.KTextKeys.at(t.keys, tkRel(t))[tkProp()]); };
  $("tkValue").oninput = () => setTextKey(Number($("tkValue").value));
  $("tkDel").onclick = () => setChosenText((t) => { t.keys = window.KTextKeys.removeKey(t.keys, tkProp(), tkRel(t), t.end - t.start); if (!Object.keys(t.keys).length) delete t.keys; });
  // Start and end in seconds: kept inside the edit, the end at least 0.2 s after the start.
  $("textStart").onchange = () => setChosenText((t) => { const v = Number($("textStart").value); if (Number.isFinite(v)) t.start = Math.max(0, Math.min(v, t.end - 0.2)); $("textStart").value = t.start.toFixed(1); });
  $("textEnd").onchange = () => setChosenText((t) => { const v = Number($("textEnd").value); if (Number.isFinite(v)) t.end = Math.min(total(), Math.max(v, t.start + 0.2)); $("textEnd").value = t.end.toFixed(1); });
  $("textStyle").onchange = () => { const t = texts.find((x) => x.id === chosenText); if (t) { t.style = $("textStyle").value; void saveEdit(); render(); } };
  $("textPos").onchange = () => { const t = texts.find((x) => x.id === chosenText); if (t) { t.pos = $("textPos").value; void saveEdit(); render(); } };
  $("textDel").onclick = () => { texts = texts.filter((x) => x.id !== chosenText); chosenText = null; showTextTools(); void saveEdit(); render(); };
  /** The texts for the export: each drawn at the frame's size and put in the chat's folder. */
  async function textPlan() {
    if (!texts.length) return {};
    const am = await import("./add-media.js");
    const { dataUrlBlob } = await import("./data-url.js");
    const out = [];
    for (const t of texts.filter((x) => x.end > x.start + 0.05)) {
      const blob = dataUrlBlob(textPic(t));
      const { path } = await am.uploadMedia(new File([blob], `text-${t.id}-${Date.now().toString(36)}.png`, { type: "image/png" }));
      if (!path) throw new Error(T("needChat", "To add clips, open the video editor from a chat"));
      const pic = textPics.get(t.id);
      // A typed text goes with the pieces it appears in; keys and the anchor (the text's middle) go with every text.
      out.push({ path, start: Math.round(t.start * 1000) / 1000, end: Math.round(t.end * 1000) / 1000, ...window.KTextAnim.clean(t), ...(pic?.pieces?.length ? { pieces: pic.pieces } : {}), ...(t.keys ? { keys: t.keys } : {}), cy: Math.round((pic?.cy ?? 0.5) * 1000) / 1000 });
    }
    return { texts: out };
  }
  async function addMenu(anchor) {
    const am = await import("./add-media.js");
    am.setHebrew(he);
    am.openMenu(anchor, T("addAt", "Goes in at the playhead"), [
      { icon: "💻", label: T("fromDevice", "From the computer / phone"), hint: T("dragToo", "drag in too"), run: () => addFrom("device") },
      { icon: "💬", label: T("fromChat", "From this chat's files"), run: () => addFrom("chat") },
      { icon: "🗂", label: T("fromBank", "From everything made"), run: () => addFrom("bank") },
      { icon: "🎮", label: T("fromProject", "From a game project"), hint: "Unity · Unreal", run: () => void openProject() },
      "-",
      { icon: "🖼", label: T("picClip", "A picture as a clip"), hint: T("picHint", "5 s, shorten it with trim"), run: () => addFrom("picture") },
      { icon: "✨", label: T("picWords", "A picture from words"), hint: T("picWordsHint", "the picture model, 5 s"), run: () => void addPictureFromWords() },
      { icon: "💬", label: T("textOver", "Text over the video"), hint: T("textHint", "from the playhead, 3 s"), run: addText },
      { icon: "🔤", label: T("titleCard", "A title card"), hint: T("titleHint", "words on a plain background, 3 s"), run: () => void addTitle() },
      { icon: "⏸", label: T("freeze", "Freeze frame"), hint: T("freezeHint", "the frame here, 2 s"), run: () => void addFreeze() },
      "-",
      { icon: "📷", label: T("saveFrame", "Save this frame as a picture"), hint: T("saveFrameHint", "to the chat and the bank"), run: () => void saveFrame() },
    ]);
  }
  $("addBtn").onclick = () => addMenu($("addBtn"));
  // Open… / Ctrl+O replace the project with the video; a drop on an empty editor opens it, on a project adds the clips.
  // The video is copied into the chat's folder first (in pieces): the cut is made there, on the computer.
  let openFile = null; // open-file.js, once loaded
  /** Empties the editor, as it is before a video is opened. */
  function resetProject() {
    play(false);
    source = null; media = []; clips = []; texts = []; luts = []; chosen = -1; chosenText = null; nextId = 1; nextText = 1; loadedM = 0; soundPath = null; quietMarks = [];
    undoStack.length = redoStack.length = 0;
    video.removeAttribute("src");
    video.load();
    $("empty").hidden = false;
  }
  void import("./open-file.js").then((of) => { openFile = of; of.setHebrew(he); of.wireOpen({
    editor: "video-editor",
    kinds: ["video"],
    target: video.parentElement,
    openBtn: $("openBtn"),
    recentBtn: $("recentBtn"),
    saveBtn: $("saveAsBtn"),
    hasWork: () => !!source,
    dropHint: () => T("openHint", "MP4, WebM or MOV; a picture goes in as a clip"),
    say: (text, error) => msg(text, error),
    onOpen: async (files, ctx) => {
      busy(T("loading", "Loading the video…"));
      try {
        const f = files[0];
        const path = await ctx.keep(f);
        if (!path) throw new Error(T("needChat", "To add clips, open the video editor from a chat"));
        resetProject();
        await addClip(f.name, path, f);
        $("name").textContent = f.name;
      } finally { busy(""); }
    },
    onDrop: async (files, ctx) => {
      for (const f of files) {
        busy(T("loading", "Loading the video…"));
        try { const path = await ctx.keep(f); await addClip(f.name, path, f); } finally { busy(""); }
      }
    },
    onSave: () => exportCut(false, "", true),
  }); });
  let busyCount = 0;
  function busy(text) {
    busyCount += text ? 1 : -1;
    $("busy").hidden = busyCount <= 0;
    if (text) $("busyText").textContent = text;
  }
  let msgTimer;
  function msg(text, error) {
    const m = $("msg");
    m.textContent = text;
    m.className = `status show${error ? " error" : ""}`;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => (m.className = "status"), error ? 6000 : 3500);
  }
  async function open() {
    busy(T("loading", "Loading the video…"));
    try {
      const input = await kesher.call("editor.input");
      if (!input?.bytes) return;
      $("empty").hidden = true;
      $("name").textContent = input.name;
      video.src = mediaUrl(input.bytes, input.type);
      await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = () => reject(new Error("The video could not be played here.")); });
      source = { name: input.name, path: input.path, duration: video.duration };
      media = [{ path: input.path, kind: "video", url: video.src, duration: video.duration, name: input.name }];
      loadedM = 0;
      void openExact(input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes));
      clips = [{ id: nextId++, from: 0, to: video.duration }];
      // Back from the sound editor: the edit as she left it (within a day), and the new sound playing instead.
      const kept = await kesher.call("storage.get", { key: editKey() }).catch(() => null);
      if (kept?.clips?.length && Date.now() - kept.at < 86_400_000 && kept.clips.every((c) => mOf(c) || c.to <= video.duration + 0.01)) {
        // The added files come back from the chat's folder; a clip whose file is gone is left out.
        const back = await Promise.all((kept.media ?? []).map(async (md) => {
          const bytes = await kesher.call("media.bytes", { id: `chat:${md.path}` }).catch(() => null);
          return bytes ? { ...md, url: mediaUrl(bytes) } : null;
        }));
        media = [media[0], ...back.map((b) => b ?? { kind: "gone" })];
        clips = kept.clips.filter((c) => media[mOf(c)] && media[mOf(c)].kind !== "gone").map((c) => ({ ...c, color: window.KColor.clean(c.color), voice: window.KVoice.clean(c.voice), grade: window.KGrade.clean(c.grade), orient: window.KOrient.clean(c.orient), crop: window.KCrop.clean(c.crop), ...Object.fromEntries(Object.entries(window.KKeyframes.PROPS).filter(([n]) => c[n]).map(([n, r]) => [n, window.KKeyframes.clean(c[n], r.min, r.max)])) }));
        luts = Array.isArray(kept.luts) ? kept.luts.filter((l) => typeof l?.cube === "string" && typeof l.name === "string").slice(0, window.KGrade.MAX_LUTS) : [];
        texts = Array.isArray(kept.texts) ? kept.texts.filter((t) => typeof t?.text === "string") : [];
        nextText = Math.max(0, ...texts.map((t) => t.id)) + 1;
        markers = window.KTimeline.cleanMarkers(kept.markers);
        if (!clips.length) clips = [{ id: 1, from: 0, to: video.duration }];
        nextId = Math.max(...clips.map((c) => c.id)) + 1;
      }
      if (input.sound && input.soundBytes) {
        soundPath = input.sound;
        newAudio.src = mediaUrl(input.soundBytes, "audio/wav");
        video.muted = true;
        msg(T("replaced", "The sound was replaced from the sound editor"));
      }
      chosen = 0;
      fitZoom();
      seek(0);
      void listMusic();
    } catch (e) {
      msg(e.message, true);
    } finally {
      busy("");
    }
  }
  /** The transcript in the edit's times (what is still in, clip after clip): the captions of the cut. */
  function captions() {
    const out = [];
    let at = 0;
    for (const c of clips) {
      for (const p of mOf(c) ? [] : parts) {
        const a = Math.max(p.start, c.from), b = Math.min(p.end, c.to);
        if (b - a > 0.2) {
          const at2 = (x) => at + (x - c.from) / spd(c);
          // Word times, when the transcript has them, only the words inside what is still in; the export uses them for the word-by-word look.
          const words = (Array.isArray(p.words) ? p.words : []).filter((w) => w.end > a && w.start < b).map((w) => ({ start: at2(Math.max(a, w.start)), end: at2(Math.min(b, w.end)), text: String(w.text ?? "") }));
          out.push({ start: at2(a), end: at2(b), text: p.text, ...(words.length ? { words } : {}) });
        }
      }
      at += len(c);
    }
    return out;
  }
  /** The burned captions' look from the send dialog (capstyle.js; the export draws it with FFmpeg), `undefined` for the first look. */
  function captionLook() {
    let st;
    for (const [id, name] of [["capSize", "size"], ["capColor", "color"], ["capPos", "pos"]]) st = window.KCapStyle.set(st, name, $(id).value);
    st = window.KCapStyle.set(st, "box", $("capBox").checked);
    return window.KCapStyle.set(st, "karaoke", $("capKaraoke").checked);
  }
  /** Whether the transcript has word times (a part with `words`: the word-by-word look needs them). */
  const hasWordTimes = () => parts.some((p) => Array.isArray(p.words) && p.words.length);
  /** Shows the look in the dialog's small frame (the same colours and place as the export). */
  function showCaptionLook() {
    const p = window.KCapStyle.preview(captionLook());
    const box = $("capPreview"), t = $("capSample");
    box.style.justifyContent = p.align;
    t.style.color = p.color;
    t.style.fontSize = `${p.fontSize}cqw`;
    t.style.background = p.box;
    t.style.padding = p.box ? "2px 8px" : "0";
    t.style.alignSelf = "center";
    const note = $("capKaraokeInfo");
    note.hidden = !$("capKaraoke").checked;
    note.textContent = hasWordTimes() ? T("capKaraokeYes", "Word times found: the word being said is highlighted (yellow, white on a yellow line).") : T("capKaraokeNo", "This transcript has no word times, so the captions are burned normally.");
    // Word by word: the first half of the sample's words is already "said" (the highlight colour), as in the export.
    if (!t.children.length) t.dataset.text = t.textContent;
    const words = (t.dataset.text ?? "").split(/\s+/).filter(Boolean), said = p.highlight ? Math.ceil(words.length / 2) : 0;
    t.replaceChildren(...(said ? words.map((w, i) => Object.assign(document.createElement("span"), { textContent: i < words.length - 1 ? `${w} ` : w, style: `display:inline;${i < said ? `color:${p.highlight}` : ""}` })) : [document.createTextNode(t.dataset.text ?? "")]));
  }
  for (const id of ["capSize", "capColor", "capPos", "capBox", "capKaraoke"]) $(id).addEventListener("change", showCaptionLook);
  $("burnCaptions").addEventListener("change", () => { $("capStyleBox").hidden = !$("burnCaptions").checked; showCaptionLook(); });
  /** The stretches and the added files for the export: each added file once, numbered in the order it is first used. */
  function cutPlan() {
    const used = [];
    const lutOrder = []; // the project's LUTs the stretches use, in the order first used: that is the order they are sent in
    const segments = clips.map((c) => {
      const sp = { ...(spd(c) !== 1 ? { speed: spd(c) } : {}), ...((c.vol ?? 1) !== 1 ? { volume: c.vol } : {}), ...Object.fromEntries(Object.entries(KF.PROPS).filter(([n, r]) => c[n]?.some((k) => k.v !== r.def)).map(([n]) => [n, c[n]])), ...(c.into ? { into: c.into } : {}), ...(window.KVoice.clean(c.voice) ? { voice: window.KVoice.clean(c.voice) } : {}), ...(window.KColor.clean(c.color) ? { color: window.KColor.clean(c.color) } : {}), ...(window.KGrade.clean(c.grade) ? { grade: window.KGrade.clean(c.grade) } : {}), ...(window.KOrient.clean(c.orient) ? { orient: window.KOrient.clean(c.orient) } : {}), ...(window.KCrop.clean(c.crop) ? { crop: window.KCrop.clean(c.crop) } : {}), ...(c.lut !== undefined && luts[c.lut] ? { lut: lutOrder.indexOf(c.lut) < 0 ? lutOrder.push(c.lut) - 1 : lutOrder.indexOf(c.lut) } : {}) };
      if (!mOf(c)) return { from: c.from, to: c.to, ...sp };
      let k = used.indexOf(mOf(c));
      if (k < 0) k = used.push(mOf(c)) - 1;
      return { from: c.from, to: c.to, src: k + 1, ...sp };
    });
    return { segments, ...(used.length ? { clips: used.map((m) => ({ path: media[m].path })) } : {}), ...(lutOrder.length ? { luts: lutOrder.map((i) => luts[i].cube) } : {}) };
  }
  async function exportCut(send, text, saveAs) {
    if (!source) return;
    play(false);
    busy(T("cutting", "Cutting on your computer… (FFmpeg)"));
    try {
      const withCaptions = parts.length > 0 && $("withCaptions").checked;
      const r = await kesher.call("video.cut", { ...cutPlan(), ...(await textPlan()), send, text, ...(withCaptions ? { captions: captions(), burn: $("burnCaptions").checked, ...($("burnCaptions").checked && captionLook() ? { captionStyle: captionLook() } : {}) } : {}), ...($("shape").value ? { shape: $("shape").value } : {}), ...($("trans").value === "dip" ? { fade: Number($("transSec").value) } : $("trans").value ? { transition: { kind: $("trans").value, seconds: Number($("transSec").value) } } : {}), ...($("outSize").value ? { size: Number($("outSize").value) } : {}), quality: $("outQuality").value, ...(music ? { music: { path: music.path, start: music.start, ...(music.cuts?.length ? { cuts: music.cuts } : {}), ...musicSettings() } } : {}), ...(markers.length && $("chaptersOn").checked ? { chapters: markers.map((m) => ({ t: m.t, label: m.label })) } : {}) });
      if (saveAs) {
        // "Save as…": the cut copied out where the person chooses (on a phone: Downloads).
        const bytes = await kesher.call("media.bytes", { id: `chat:${r.path}` });
        await openFile.saveAs(new Blob([bytes], { type: "video/mp4" }), r.path.split(/[\\/]/).pop());
      } else if (!send) msg(`${T("saved", "Saved in the chat's folder:")} ${r.path}`);
    } catch (e) {
      msg(e.message, true);
    } finally {
      busy("");
    }
  }
  $("export").onclick = () => exportCut(false);
  $("toChat").onclick = () => {
    if (!source) return;
    $("chatSummary").textContent = HE.summary && he ? HE.summary(clips.length, fmt(total())) : `${clips.length} clips · ${fmt(total())}`;
    $("capRow").hidden = !parts.length;
    $("burnRow").hidden = !parts.length;
    $("capStyleBox").hidden = !parts.length || !$("burnCaptions").checked;
    showCaptionLook();
    $("chatDialog").showModal();
  };
  $("chatDialog").addEventListener("close", () => {
    if ($("chatDialog").returnValue === "ok") exportCut(true, $("chatText").value.trim());
  });

  // ---------- buttons and keys ----------
  $("undo").onclick = undo;
  $("redo").onclick = redo;
  $("play").onclick = () => play();
  $("splitBtn").onclick = split;
  $("scenes").onclick = splitScenes;
  $("delBtn").onclick = remove;
  $("dupBtn").onclick = duplicateClip;
  $("trimStart").onclick = () => trim("start");
  $("trimEnd").onclick = () => trim("end");
  $("left").onclick = () => moveClip(-1);
  $("right").onclick = () => moveClip(1);
  $("zoomIn").onclick = () => zoomBy(1.4);
  $("zoomOut").onclick = () => zoomBy(1 / 1.4);
  document.querySelectorAll(".phonebar [data-do]").forEach((b) => (b.onclick = () => ({ split, delete: remove, trimStart: () => trim("start"), trimEnd: () => trim("end"), play: () => play(), add: () => addMenu(b), words: () => $("app").classList.toggle("sheet") })[b.dataset.do]()));

  const KEYS = [["Space", "kPlay", "Play / pause"], ["J / K / L", "kJkl", "Back 5 s / stop / forward (twice = faster)"], ["← / →", "kFrame", "A frame"], ["Home / End", "kHomeEnd", "The start / the end"], ["Shift+← / →", "kSec", "A second"], ["S", "kSplit", "Split at the playhead"], ["Q / W", "kTrim", "Trim the start / end to the playhead"], ["Delete", "kDel", "Delete the clip (the gap closes)"], ["Ctrl+D", "kDup", "Duplicate the clip"], ["Alt+← / →", "kMove", "Move the clip left / right"], ["Ctrl+Z / Ctrl+Y", "kUndo", "Undo / redo"], ["M", "kMusic", "The music starts at the playhead"], ["B / , / .", "kMark", "A marker here / the previous / the next marker"], ["I / O", "kRange", "The range starts / ends here"], ["Shift+Delete", "kRangeDel", "Cut the range out, the gap closes"], ["+ / −", "kZoom", "Zoom the timeline"]];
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
    if (e.target.closest?.("input, textarea, dialog")) return;
    const k = e.key.toLowerCase();
    const frame = 1 / 30;
    if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if ((e.ctrlKey || e.metaKey) && k === "y") { e.preventDefault(); return redo(); }
    if ((e.ctrlKey || e.metaKey) && k === "d") { e.preventDefault(); return duplicateClip(); }
    if (e.ctrlKey || e.metaKey) return;
    if (e.altKey && (k === "arrowleft" || k === "arrowright")) { e.preventDefault(); return moveClip(k === "arrowleft" ? -1 : 1); }
    const map = {
      " ": () => play(),
      k: () => { rate = 1; play(false); },
      l: () => { rate = playing && rate < 4 ? rate * 2 : 1; play(true); },
      j: () => seek(now - 5),
      home: () => seek(0),
      end: () => seek(total()),
      arrowleft: () => seek(now - (e.shiftKey ? 1 : frame)),
      arrowright: () => seek(now + (e.shiftKey ? 1 : frame)),
      s: split,
      b: addMark,
      ",": () => stepMark(-1),
      ".": () => stepMark(1),
      i: () => setRange("in"),
      o: () => setRange("out"),
      q: () => trim("start"),
      w: () => trim("end"),
      // The music starts at the playhead (CapCut's "align to playhead").
      m: () => { if (!music) return msg(T("noMusicYet", "Choose music first (Music in the inspector)"), true); music.start = Math.max(0, Math.min(now, total() - 0.5)); render(); msg(T("musicHere", "The music starts here")); },
      delete: () => (e.shiftKey ? deleteRange() : remove()),
      backspace: remove,
      "+": () => zoomBy(1.4),
      "=": () => zoomBy(1.4),
      "-": () => zoomBy(1 / 1.4),
      "?": showKeys,
    };
    if (map[k]) { e.preventDefault(); map[k](); }
  });

  // ---------- start ----------
  new ResizeObserver(() => drawHead()).observe(tracks);
  kesher.call("info").then((i) => {
    he = i.locale === "he";
    openFile?.setHebrew(he);
    if (he) {
      document.documentElement.dir = "rtl";
      document.querySelectorAll("[data-t]").forEach((el) => (el.textContent = T(el.dataset.t, el.textContent)));
      for (const [id, key] of [["orL", "orLT"], ["orR", "orRT"], ["orFH", "orFHT"], ["orFV", "orFVT"]]) $(id).title = T(key, $(id).title);
    }
    render();
  }).catch(() => undefined);
  render();
  open();
})();
