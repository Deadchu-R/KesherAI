// KesherAI's sound editor, stage 1 (docs/RESEARCH_LOG.md → "The sound editor's screen"): the sound decoded in the page,
// a waveform with a selection, edits on the samples (cut, keep, silence, fades, gain, normalize) with undo, the
// transcript from whisper, and a WAV sent back to the chat. A plugin page with no build step: it talks to KesherAI
// only through window.kesher (kesher.js).
/* global confirm, window, OfflineAudioContext, AudioWorkletNode, document, kesher, Blob, URL, AudioContext, requestAnimationFrame, addEventListener, setTimeout, clearTimeout, ResizeObserver, FileReader, devicePixelRatio, setInterval, clearInterval */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);

  const HE = {
    musicWords: "מוזיקה ממילים", projSave: "שמירת הפרויקט", projSaveHint: "ערוצים, עקומות, ראשי", projOpen: "פתיחת פרויקט", projEmpty: "אין עדיין מה לשמור", projSaved: "הפרויקט נשמר", projOpened: "הפרויקט נפתח", musicWordsHint: "דרך הצ׳אט", musicAsk: "איזו מוזיקה? (למשל: פופ שמח עם גיטרה, 40 שניות)", musicSent: "ביקשתי מהצ׳אט. כשהשיר מוכן (כמה דקות), הוסף אותו מ״מבנק היצירות״.", trackHere: "לערוץ משלו", trackVol: "עוצמה", trackPan: "מיקום", solo: "סולו", unsolo: "בטל סולו", trackHint: "אפשר להזיז ולהשתיק", trackN: (n) => `ערוץ ${n}`, mute: "השתק", unmute: "בטל השתקה", mergeT: "מזג לצליל", removeT: "הסר את הערוץ", dragT: "גרירה: מתי הוא מתחיל", autoT: "אוטומציה: צייר עוצמה או מיקום לאורך הזמן", stepsBtn: "🥁 צעדים", stepsBack: "🎹 פסנתר",
    addB: "＋ הוסף", addS: "הוסף", addAt: "נכנס במקום הסמן", fromDevice: "מהמחשב / מהטלפון", fromChat: "מהקבצים של הצ׳אט", fromBank: "מבנק היצירות", fromProject: "מפרויקט משחק", dragToo: "גם גרירה", recHere: "הקלטה כאן", recOverL: "הקלטה מעל הצליל", odCountL1: "ספירה לפני הקלטה מעל הצליל: פועלת", odCountL0: "ספירה לפני הקלטה מעל הצליל: כבויה", odCountHint: "ארבע נקישות בקצב", odOwnL1: "הקלטה מעל הולכת לרצועה משלה: פועל", odOwnL0: "הקלטה מעל הולכת לרצועה משלה: כבוי", odOwnHint: "אפשר להשתיק ולהזיז את הטייק", odOwnOn: "הקלטה מעל: הטייק יקבל רצועה משלו", odOwnOff: "הקלטה מעל: הטייק יתמזג לתוך הצליל", odOwnDone: "הוקלט לרצועה משלו (✕ ברצועה מסיר אותה)", odTake: "טייק", odMeasureL: "מדידת ההשהיה", odMeasureHint: "שלוש נקישות, בלי אוזניות", odListen: "מקשיב… הגבירו את הרמקולים והישארו בשקט", odUnheard: "הנקישות לא נשמעו. נתקו אוזניות, הגבירו ונסו שוב", odMeasured: (ms) => `השהיית ההקלטה נקבעה ל־\u2066${ms} ms\u2069`, odCountOn: "הקלטה מעל הצליל: קודם ארבע נקישות", odCountOff: "הקלטה מעל הצליל: מתחילה מיד", recOverHint: "הצליל מתנגן בזמן ההקלטה · אוזניות", odDelayL: "השהיית הקלטה…", odDelayHint: "ליישור ההקלטה", odNeed: "קודם פותחים צליל: ההקלטה נעשית מעליו", recOver: "מקליט מעל הצליל… עם אוזניות (R או עצור)", odShort: "ההקלטה קצרה מדי לשימוש", odDone: "הוקלט מעל הצליל (Ctrl+Z מבטל)", odAsk: "השהיה נוספת למיקרופון באלפיות שנייה (0 = בלי; אם ההקלטה נוחתת מאוחר מדי, מעלים; -200 עד 500)", odBad: "זה לא מספר", odSaved: "נשמר", micToo: "מהמיקרופון", voiceWords: "קול ממילים", howH: "איך להכניס?", insertHere: "להכניס במקום הסמן", insertHint: "השאר זז קדימה", mixHere: "לערבב מעל, מהסמן", mixHint: "האורך לא משתנה", addedSound: (n) => `נוסף: ${n}`,
    kHomeEnd: "התחלה / סוף",
    needSound: "פתח צליל קודם", spectrumBtn: "📊 ספקטרום", spectrumH: "ספקטרום", spectrumHint: "כמה חזק כל גובה צליל בקטע שנבחר (או בכל הצליל)", spectrumSel: "הקטע שנבחר", spectrumLive: "חי, בזמן הנגינה", spectrumPlay: "▶ נגן", spectrumAll: "כל הצליל", spectrumDb: "‎0 dB = חזק ביותר; ציר תדרים לוגריתמי",
    fxL: "אפקטים", gateTh: "שער", deessTh: "ריכוך ס", limCeil: "תקרה", choMix: "מקהלה", choRate: "קצב", choDepth: "עומק", choRateAria: "מהירות התנודה של המקהלה", choDepthAria: "עומק התנודה של המקהלה", widAmt: "רוחב", limCeilAria: "תקרת המגביל", choMixAria: "כמות המקהלה", widAmtAria: "רוחב הסטריאו", gateAria: "סף שער הרעשים", deessAria: "סף ריכוך צלילי ס", trackFx: "אפקטים לערוץ", trackFxHint: "רק לערוץ הזה, אפשר לבטל", fxHint: "אקולייזר, מדחס וחלל על הקטע שנבחר", fxPick: "בחר…", fxLowCut: "חיתוך נמוכים (רעש רחוק)", fxHighCut: "חיתוך גבוהים (סיס)", fxBass: "יותר בס", fxTreble: "יותר גבוהים", fxVoice: "קול ברור יותר", fxCompress: "איזון עוצמה", fxReverb: "חלל (הד טבעי)", fxGate: "שער רעשים (השתקת רחש)", fxDeess: "ריכוך צלילי ס חדים", fxLimiter: "מגביל (אף שיא מעל ‎-1 dB)", fxChorus: "מקהלה (צליל עבה יותר)", fxWiden: "סטריאו רחב יותר",
    export: "ייצוא WAV", toChat: "שלח לצ'אט", empty: "פתח צליל מצ'אט: \"עריכה בעורך הסאונד\" בתצוגה שלו.",
    cut: "✂ מחיקה", keep: "השאר רק את זה", silence: "השתקה", fadeIn: "◢ דהייה פנימה", fadeOut: "◣ דהייה החוצה", reverse: "⇄ הפוך", echo: "הד", aiSel: "✦ עם AI…", aiH: "הקטע הזה, עם AI", aiSfx: "אפקט קולי בשבילו (גשם, דלת, צעדים…; כמה שניות עד דקה; נכנס לבד)", aiMusic: "מוזיקה בשבילו (מודל השירים של הצ׳אט, כמה דקות; נכנסת לבד)", aiVoice: "מילים אחרות בקול (שלך או טבעי)", aiMix: "מתחת למה שיש (בלי סימון: במקומו)", aiWhat: "מה זה צריך להיות?", aiGo: "צור", aiNoWords: "כתוב מה זה צריך להיות", aiWaiting: "ביקשתי מהצ׳אט; הצליל ייכנס לבד כשיהיה מוכן", aiLate: "הצליל לא הגיע תוך 20 דקות; הוסף אותו מבנק היצירות כשיגיע", aiIn: "הצליל נכנס", gap: "+ שנייה שקטה", speedL: "מהירות", speedHint: "מהיר או איטי יותר; בלי \"שמור גובה\" גם גבוה או נמוך יותר", keepPitch: "שמור גובה", louder: "‎+3 dB", quieter: "‎−3 dB", normalize: "נרמול", normalizeHeadroom: "נרמול -1 dB", dcRemove: "הסר DC", trimZeroCross: "חיתוך לשקט", makeLoop: "צירת לולאה", clean: "🧹 ניקוי רעש", cleaning: "מנקה רעש…", cleanedSel: "הרעש נוקה (נלמד מהקטע שבחרת)", cleanedAuto: "הרעש נוקה (נלמד מהרגעים השקטים)", noLoopPoint: "לא נמצא נקודת לולאה טובה. נסה צליל ארוך וחוזר יותר.", loopDone: (s) => `הלולאה נוצרה (התאמה: ${s}%)`,
    hint: "גרירה לבחירה · Space נגן · Delete מחיקה · Ctrl+A הכל · Esc ביטול בחירה",
    transcriptH: "תמלול", transcribe: "תמלל", transcriptHint: "לחיצה על שורה בוחרת אותה; ✂ חותך אותה. Whisper רץ במחשב שלך.",
    playS: "נגן", cutS: "חיתוך", fadeS: "דהייה", volS: "חזק יותר", wordsS: "מילים",
    toChatH: "שליחה לצ'אט", toChatMsg: "הודעה איתו (לא חובה)", cancel: "ביטול", send: "שלח", keysH: "קיצורים (כמו ב-Audition)", close: "סגור",
    toVideo: "↩ חזרה לווידאו", fromVideo: "הסאונד של הווידאו. כשתסיים: \"חזרה לווידאו\".", lengthChanged: "האורך השתנה, אז הסאונד לא יתאים לווידאו בדיוק. להמשיך?", backing: "מחזיר לווידאו…",
    rec: "הקלטה", stopRec: "עצור", toInst: "🎻 לכלי נגינה…", instH: "לכלי נגינה", snapKey: "לסולם", snapBeat: "על הקצב", octave: "אוקטבה", listen: "האזנה", origVol: "המקור",
    instMix: "ערבב מעל הסאונד", withChords: "אקורדים מתחת", cPiano: "פסנתר", cGuitar: "גיטרה", cStrings: "כלי קשת", cChoir: "מקהלה", instReplace: "החלף בכלי", instS: "כלי", instHint: "זמזם או שרוק צלילים נפרדים (\"טה טה\" עוזר); ביטבוקס הופך לתופים. הכלים: FluidR3 (CC BY 3.0, Frank Wen).",
    found: (n) => `נמצאו ${n} תווים`, hitsFound: (n) => `נמצאו ${n} מכות`, none: "לא נמצאו תווים ברורים. נסה לזמזם חזק וברור יותר.", rendering: "מנגן את הכלי…", countIn: "ספירה…", recording: "מקליט… (R או עצור)", recCancelled: "ההקלטה בוטלה", micAsk: "לחצו על ״להתחיל להקליט״ בפס שלמעלה",
    keyName: (k) => `לסולם: ${k}`,
    toNotes: "🎼 זמזום לתווים", toNotesHint: "זמזום או שריקה לתווים ברצועת סינת׳ (מודל בינה במכשיר, נטען בלחיצה הראשונה)", notesAdd: "＋ הוסף כרצועת סינת׳", notesDrop: "✕", notesFound: (n, lo, hi) => `נמצאו ${n} תווים, ${lo} עד ${hi}`, synthName: "סינת׳", rollBtn: "🎹 פסנתר (פיאנו רול)", notesEdit: "✎ עריכה", prLen: "תו", prWave: "צליל", wSaw: "משונן", wTri: "משולש", wSq: "מרובע", wSine: "סינוס", wDrums: "תופים", prPlay: "▶ נגן", prStop: "■ עצור", prQuant: "יישור", prClear: "ניקוי", prClose: "✕", busName: "מיקס", trackLevel: "עוצמת הרצועה", busFit: "התאם", busFit14: "התאם ל־14− LUFS", busFit16: "התאם ל־16− LUFS", busLufs: (v) => `עוצמה ${v} LUFS`, truePeak: (v) => `שיא אמיתי \u2066${v} dBTP\u2069`, loudness: (v) => `עוצמה \u2066${v} LUFS\u2069`, loudNone: "קצר או שקט מדי למדידת עוצמה", lufsHint: "עוצמה נתפסת (LUFS), כמו בסטרימינג", fitDone: (t, lim) => `הוגדר ל־${t} LUFS${lim ? " (המגביל הופעל)" : ""}`, fitShort: (v) => `הכי קרוב שאפשר: ${v} LUFS`, fitBusy: "מודד…", busLim: "מגביל −1 dB", busLimDb: (d) => `מגביל ${d} dB`, busAuto: "∿", busAutoT: "אפקטים ואוטומציה של הערוץ הראשי (תקרה, רוחב, מקהלה)", busGr: (d) => `המגביל מנמיך עד ${d} dB`, liveLevel: "עוצמה חיה", busMeter: (p, r, clip) => `שיא ${p} dB · ממוצע ${r} dB${clip ? " · קטיעה" : ""}`, prChat: "💬 פתח בצ׳אט", prCount: (n) => `${n} תווים`, prEmpty: "הקש על הרשת להוספת תו, על תו להסרה; גרור תו להזזה, גרור את קצהו לשינוי אורך",
    humLoading: "מוצא תווים… (בפעם הראשונה נטען המודל)", humPct: (p) => `מוצא תווים… ${p}%`, humTooLong: "הקטע ארוך מדקה. בחר קטע קצר יותר.", humSilent: "אין צליל בקטע הזה.",
    humBlocked: "משחק רץ עכשיו, אז המודל לא נטען. נסה שוב אחרי המשחק.", humLoad: "לא הצלחנו לטעון את מודל התווים. טען את העמוד מחדש ונסה שוב.", humOutput: "מודל התווים החזיר תשובה לא תקינה.", humCheck: "לא ניתן לבדוק אם משחק רץ, אז המודל לא נטען.",
    toVoice: "🗣 בקול אחר…", voiceH: "בקול אחר", voiceText: "מה להגיד (מהשורה שנבחרה, או לכתוב)", voicePick: "הקול", voiceNone: "אין עדיין קולות: צור קול משלך בקול ← \"קול משלך\", או הפעל את הקול הטבעי בהגדרות ← דיבור.",
    voiceInsert: "הכנס בראש הניגון", voiceReplace: "החלף את הבחירה", speaking: "הקול מדבר… (במחשב)", clone: "הקול שלך", kokoro: "טבעי (אנגלית)",
    emptyRec: "פתח צליל מצ'אט, או לחץ ● הקלטה וזמזם או שרוק.",
    loading: "טוען את הצליל…", transcribing: "מתמלל במחשב… (whisper)", sending: "שולח…", needSel: "קודם בחר קטע (גרירה על הגל)", tooBig: "הקובץ גדול מ-50MB; ייצא קטע קצר יותר",
    silences: (n) => `הסר ${n} שתיקות ארוכות`, noSilences: "אין שתיקות ארוכות", cutLine: "לחתוך את השורה", sel: "בחירה",
    kPlay: "נגן / עצור (הבחירה, אם יש)", kCut: "מחיקת הבחירה", kAll: "בחירת הכל", kEsc: "ביטול הבחירה", kUndo: "ביטול / ביצוע שוב", kZoom: "זום", kMove: "ראש הניגון שנייה אחורה / קדימה",
  };
  let he = false;
  const T = (k, en) => (he && HE[k]) || en;

  // ---------- the sound: one Float32Array per channel ----------
  let ctx = null;
  let rate = 44100;
  let chans = []; // [Float32Array]
  let name = "sound";
  let sel = null; // [a, b] in samples, a < b
  let head = 0; // playhead, in samples
  let view = { start: 0, perPx: 1 }; // the first sample on screen, samples per CSS pixel
  const undoStack = [];
  const redoStack = [];
  const length = () => chans[0]?.length ?? 0;
  const secs = (n) => n / rate;
  const fmt = (n) => { const s = secs(n); return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`; };

  // More tracks (Audacity's and Descript's lanes): a sound added "on a track of its own" stays apart, moved and
  // muted freely, and is mixed in only when played, exported or merged. [{ id, name, samples, at, muted, solo, gain, pan }]
  let layers = [];
  let nextLayer = 1;
  let busTimer = 0, busFit = 1; // the bus meter's wait and the master that would fit the loudest point
  let master = 1; // the master bus volume (mixer.js): one level for the whole mix, before the clip
  let limitOn = false; // the master limiter (mixer.js makeLimiter): off until the Limiter box is ticked
  /** The limiter's settings for mixer.js (same for the player, the meter and the export), or null when it is off. */
  let ceilingDb = -1, releaseMs = 80, busWidth = 1, busChorus = 0; // the master bus effects' sliders (bus-panel.js): limiter ceiling dB and release ms, stereo width factor, chorus mix
  const busLane = { auto: undefined, at: 0, samples: [], autoKind: "master", autoSel: -1 }; // what the master panel's automation canvas edits (`auto` = the lanes of mixer.js makeBus)
  const limitSet = () => {
    const au = busLane.auto, ceil = !!au?.ceiling?.length;
    return limitOn || ceil || busWidth !== 1 || busChorus > 0 || au
      ? { rate, limiter: limitOn || ceil, ceilingDb, releaseMs, width: busWidth, chorus: busChorus, ...(au ? { auto: au } : {}) }
      : null;
  };
  /** The sound with its tracks mixed in (what is played and exported); the maths is in mixer.js. */
  const mixed = () => window.KMixer.mixTracks(chans, layers, master, limitSet());
  function remember() {
    undoStack.push(chans.map((c) => c.slice()));
    if (undoStack.length > 20) undoStack.shift();
    redoStack.length = 0;
  }
  function undo() { if (undoStack.length) { redoStack.push(chans); chans = undoStack.pop(); after(); } }
  function redo() { if (redoStack.length) { undoStack.push(chans); chans = redoStack.pop(); after(); } }
  function after() {
    renderLayers();
    head = Math.min(head, length());
    if (sel && (sel[1] > length() || sel[0] >= sel[1])) sel = null;
    draw();
    if (parts.length) renderTranscript();
  }
  const need = () => { if (!sel) { msg(T("needSel", "Select a stretch first (drag on the wave)"), true); return false; } return true; };

  // ---------- edits on the samples ----------
  function cutRange(a, b) {
    chans = chans.map((c) => { const n = new Float32Array(c.length - (b - a)); n.set(c.subarray(0, a)); n.set(c.subarray(b), a); return n; });
    // The words after the cut move up with the sound.
    const d = secs(b - a), sa = secs(a), sb = secs(b);
    parts = parts.flatMap((p) => (p.end <= sa ? [p] : p.start >= sb ? [{ ...p, start: p.start - d, end: p.end - d }] : []));
  }
  // ---------- foley post-processing ----------
  // Remove DC offset: subtract the mean value from each channel.
  function dcRemove() {
    if (!length()) return;
    remember();
    chans = chans.map((c) => {
      let sum = 0;
      for (let i = 0; i < c.length; i++) sum += c[i];
      const mean = sum / c.length;
      const out = new Float32Array(c.length);
      for (let i = 0; i < c.length; i++) out[i] = c[i] - mean;
      return out;
    });
    after();
  }
  // Find the nearest zero-crossing to a sample index.
  function zeroCrossing(ch, target) {
    const n = ch.length;
    // Search forward from target
    for (let d = 0; d < Math.min(44100, n - target); d++) {
      if (target + d < n - 1 && (ch[target + d] >= 0) !== (ch[target + d + 1] >= 0)) return target + d;
    }
    // Search backward from target
    for (let d = 1; d <= Math.min(44100, target); d++) {
      if (target - d > 0 && (ch[target - d] >= 0) !== (ch[target - d + 1] >= 0)) return target - d;
    }
    return target; // fallback
  }
  // Trim audio to selection, snapping edges to zero crossings.
  function trimZeroCrossing() {
    if (!need()) return;
    remember();
    const [a, b] = sel;
    // Use first channel for zero-crossing detection (mono or stereo)
    const ch = chans[0];
    const start = zeroCrossing(ch, a);
    const end = zeroCrossing(ch, b);
    chans = chans.map((c) => c.slice(start, end));
    parts = parts.flatMap((p) => (p.end <= secs(start) || p.start >= secs(end) ? [] : [{ ...p, start: Math.max(0, p.start - secs(start)), end: p.end - secs(start) }]));
    sel = null; head = 0; view.start = 0; fitZoom(); after();
  }
  // Normalize peak to -1 dBFS (leaves 1 dB headroom).
  function normalizeHeadroom() {
    if (!length()) return;
    remember();
    const [a, b] = sel ?? [0, length()];
    let peak = 0;
    chans.forEach((c) => { for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(c[i])); });
    if (peak > 0) gainRange(a, b, Math.pow(10, -1 / 20) / peak);
    after();
  }
  // Cross-correlation to find the best loop point. Returns {start, end} sample indices.
  function findLoopPoint() {
    const n = length();
    if (n < 2 * rate) return null; // Need at least 2 seconds
    const ch = mixed()[0]; // mono mix
    const windowLen = Math.floor(rate * 0.5); // 0.5 second window
    const tailStart = n - windowLen;
    // Search area: middle 50% of audio, avoiding the last 25%
    const searchStart = Math.floor(n * 0.25);
    const searchEnd = Math.floor(n * 0.75);
    const tail = ch.subarray(tailStart, tailStart + windowLen);
    // Normalize tail for cross-correlation
    let tailRms = 0;
    for (let i = 0; i < windowLen; i++) tailRms += tail[i] * tail[i];
    tailRms = Math.sqrt(tailRms / windowLen);
    if (tailRms < 0.001) return null; // Too quiet
    let bestScore = -1, bestPos = tailStart;
    // Slide window and compute normalized cross-correlation
    for (let pos = searchStart; pos <= searchEnd - windowLen; pos += 128) { // step by 128 samples for speed
      let num = 0, denA = 0, denB = 0;
      for (let i = 0; i < windowLen; i++) {
        const a = tail[i], b = ch[pos + i];
        num += a * b;
        denA += a * a;
        denB += b * b;
      }
      const score = num / (Math.sqrt(denA) * Math.sqrt(denB) + 1e-10);
      if (score > bestScore) {
        bestScore = score;
        bestPos = pos;
      }
    }
    if (bestScore < 0.5) return null; // Too weak correlation
    return { start: bestPos, end: tailStart, score: bestScore };
  }
  // Create a loop by crossfading at the detected loop point.
  function makeLoop() {
    if (!length()) return;
    const lp = findLoopPoint();
    if (!lp) { msg(T("noLoopPoint", "Could not find a good loop point. Try a longer, more repetitive sound."), true); return; }
    remember();
    const crossfadeLen = Math.min(Math.floor(rate * 0.05), (lp.end - lp.start) >> 1); // 50ms or half the segment
    // Cut to just the loop segment and crossfade
    chans = chans.map((c) => {
      const loopData = c.subarray(lp.start, lp.end);
      const out = new Float32Array(loopData.length);
      out.set(loopData);
      // Crossfade: fade out at end, fade in at start, blend
      for (let i = 0; i < crossfadeLen; i++) {
        const fadeIn = i / crossfadeLen;
        const fadeOut = 1 - i / crossfadeLen;
        out[i] = loopData[i] * fadeOut + loopData[loopData.length - crossfadeLen + i] * fadeIn;
        out[loopData.length - crossfadeLen + i] = loopData[loopData.length - crossfadeLen + i] * fadeOut + loopData[i] * fadeIn;
      }
      return out;
    });
    parts = []; // Clear transcript after loop processing
    sel = null; head = 0; view.start = 0; fitZoom(); after();
    // Store loop info for export
    loopInfo = { start: 0, end: length(), score: lp.score };
    msg(T("loopDone", `Loop created (correlation: ${(lp.score * 100).toFixed(0)}%)`));
  }
  let loopInfo = null; // {start, end, score} for engine export

  const ops = {
    cut() { if (!need()) return; remember(); cutRange(sel[0], sel[1]); head = sel[0]; sel = null; after(); },
    keep() {
      if (!need()) return;
      remember();
      const [a, b] = sel;
      chans = chans.map((c) => c.slice(a, b));
      parts = parts.flatMap((p) => (p.end <= secs(a) || p.start >= secs(b) ? [] : [{ ...p, start: Math.max(0, p.start - secs(a)), end: p.end - secs(a) }]));
      sel = null; head = 0; view.start = 0; fitZoom(); after();
    },
    silence() { if (!need()) return; remember(); chans.forEach((c) => c.fill(0, sel[0], sel[1])); after(); },
    fadeIn() { if (!need()) return; remember(); const [a, b] = sel; chans.forEach((c) => { for (let i = a; i < b; i++) c[i] *= (i - a) / (b - a); }); after(); },
    fadeOut() { if (!need()) return; remember(); const [a, b] = sel; chans.forEach((c) => { for (let i = a; i < b; i++) c[i] *= (b - i) / (b - a); }); after(); },
    // Audacity's Reverse: the selection played backwards.
    // Audacity's Generate → Silence: a second of quiet at the playhead (the words after it move with the sound).
    gap() {
      remember();
      const n = rate, at = Math.min(head, length());
      chans = chans.map((c) => { const out = new Float32Array(c.length + n); out.set(c.subarray(0, at)); out.set(c.subarray(at), at + n); return out; });
      const sa = at / rate;
      parts = parts.map((p) => (p.start >= sa ? { ...p, start: p.start + 1, end: p.end + 1 } : p));
      sel = [at, at + n];
      after();
    },
    // Audacity's Echo: the selection heard again a quarter second later, each time at 40 % (until it is too quiet to hear).
    echo() {
      if (!need()) return;
      remember();
      const [a, b] = sel, d = Math.round(0.25 * rate);
      chans.forEach((c) => { for (let i = a + d; i < b; i++) c[i] = Math.max(-1, Math.min(1, c[i] + 0.4 * c[i - d])); });
      after();
    },
    reverse() { if (!need()) return; remember(); const [a, b] = sel; chans.forEach((c) => c.subarray(a, b).reverse()); after(); },
    louder() { gain(Math.pow(10, 3 / 20)); },
    quieter() { gain(Math.pow(10, -3 / 20)); },
    normalize() {
      const [a, b] = sel ?? [0, length()];
      let peak = 0;
      chans.forEach((c) => { for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(c[i])); });
      if (peak > 0) gainRange(a, b, Math.pow(10, -1 / 20) / peak);
    },
    // Noise clean-up (Audacity's Noise Reduction, in one step): a short selection is the noise to learn; with none (or
    // a long one), the quietest moments are. The whole sound is cleaned, as the noise runs under all of it.
    clean() {
      if (!length()) return;
      const fromSel = sel && sel[1] - sel[0] < length() * 0.6 && sel[1] - sel[0] > rate * 0.1;
      busy(T("cleaning", "Cleaning the noise…"));
      // After the busy sign is painted; a minute of sound takes about a second.
      setTimeout(() => {
        try {
          remember();
          chans = chans.map((c) => window.KClean.clean(c, fromSel ? window.KClean.profile(c, sel[0], sel[1]) : window.KClean.profile(c)));
          after();
          msg(fromSel ? T("cleanedSel", "The noise is cleaned (learned from your selection)") : T("cleanedAuto", "The noise is cleaned (learned from the quiet moments)"));
        } catch (e) { msg(e.message, true); } finally { busy(""); }
      }, 30);
    },
  };
  function gain(k) { const [a, b] = sel ?? [0, length()]; gainRange(a, b, k); }
  function gainRange(a, b, k) {
    remember();
    // Clipped at full scale, as an editor's gain is (the waveform shows it).
    chans.forEach((c) => { for (let i = a; i < b; i++) c[i] = Math.max(-1, Math.min(1, c[i] * k)); });
    after();
  }

  // ---------- playback ----------
  let src = null;
  let startedAt = 0, startedFrom = 0, endAt = 0;
  let playing = null; // what the player was given ({ tracks, master, limit }), so the lane meters show what is heard
  // The tracks are mixed live in an AudioWorklet (the code is mixer.js's own, loaded from a Blob URL so it needs no
  // fetch inside the plugin page). Until it is ready, or where it is unavailable or refused, play() uses a buffer.
  let worklet = "idle"; // idle | loading | ready | no
  function loadWorklet() {
    if (worklet !== "idle") return;
    if (!ctx.audioWorklet) { worklet = "no"; return; }
    worklet = "loading";
    const url = URL.createObjectURL(new Blob([window.KMixer.workletSource()], { type: "text/javascript" }));
    ctx.audioWorklet.addModule(url).then(() => { worklet = "ready"; }, () => { worklet = "no"; }).finally(() => URL.revokeObjectURL(url));
  }
  function play() {
    if (!length()) return;
    if (src) return stop();
    ctx ??= new AudioContext();
    loadWorklet();
    const n = window.KMixer.mixLength(chans, layers);
    const [a, b] = sel ?? [head >= n - 10 ? 0 : head, n];
    if (worklet === "ready") {
      const node = new AudioWorkletNode(ctx, window.KMixer.WORKLET_NAME, {
        numberOfInputs: 0, outputChannelCount: [chans.length],
        processorOptions: { base: chans, tracks: layers, from: a, to: b, master, limit: limitSet() },
      });
      node.connect(ctx.destination);
      src = { stop() { node.port.postMessage({ stop: true }); } };
      node.port.onmessage = (e) => {
        if (e.data?.level) return liveLevel(e.data.level.peak, e.data.level.grDb);
        node.disconnect(); src = null; $("play").textContent = "▶"; draw(); liveLevel(0, 0, true); showTrackMeters();
      };
    } else {
      const all = mixed();
      const buf = ctx.createBuffer(all.length, all[0].length, rate);
      all.forEach((c, i) => buf.copyToChannel(c, i));
      src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      // No worklet: read the level from an analyser a few times a second (the limiter is already in the buffer).
      const an = ctx.createAnalyser(), tap = new Float32Array(an.fftSize);
      src.connect(an);
      const poll = setInterval(() => { an.getFloatTimeDomainData(tap); liveLevel(window.KMixer.blockLevel([tap]).peak, 0); }, 60);
      src.start(0, secs(a), secs(b - a));
      src.onended = () => { clearInterval(poll); src = null; $("play").textContent = "▶"; draw(); liveLevel(0, 0, true); showTrackMeters(); };
    }
    playing = { tracks: layers.map((t) => ({ ...t })), master, limit: limitSet(), pos: a, db: new Map(), at: Date.now() };
    startedFrom = a; endAt = b; startedAt = ctx.currentTime;
    $("play").textContent = "⏸";
    requestAnimationFrame(follow);
  }
  function stop() { src?.stop(); src = null; showTrackMeters(); }
  function follow() {
    if (!src) return;
    head = Math.min(endAt, startedFrom + Math.round((ctx.currentTime - startedAt) * rate));
    // Keep the playhead on screen.
    const w = wrap.clientWidth;
    if ((head - view.start) / view.perPx > w - 20) view.start = head - (w / 3) * view.perPx;
    draw();
    liveSpectrum();
    liveTrackMeters();
    requestAnimationFrame(follow);
  }

  // ---------- drawing: peaks per pixel, the selection, the playhead ----------
  const wrap = $("wrap");
  const canvas = $("canvas");
  let laneView = "";
  function draw() {
    // The tracks' lanes follow the wave's zoom and scroll (rebuilt only when those change, not on every frame).
    if (layers.length && laneView !== `${view.start}|${view.perPx}`) { laneView = `${view.start}|${view.perPx}`; renderLayers(); }
    const w = wrap.clientWidth, h = wrap.clientHeight, d = devicePixelRatio || 1;
    canvas.width = w * d; canvas.height = h * d;
    const g = canvas.getContext("2d");
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const n = length();
    $("time").textContent = `${fmt(head)} / ${fmt(n)}`;
    $("selInfo").textContent = sel ? `${T("sel", "selection")} ${fmt(sel[0])}–${fmt(sel[1])} (${(secs(sel[1] - sel[0])).toFixed(1)}s)` : "";
    $("undo").disabled = !undoStack.length;
    $("redo").disabled = !redoStack.length;
    if (!n) return;
    view.start = Math.max(0, Math.min(view.start, Math.max(0, n - w * view.perPx)));
    if (sel) {
      const x0 = (sel[0] - view.start) / view.perPx, x1 = (sel[1] - view.start) / view.perPx;
      g.fillStyle = "rgba(143, 162, 255, 0.28)";
      g.fillRect(x0, 0, x1 - x0, h);
    }
    // Each channel in its own band, min and max of the samples under each pixel.
    const band = h / chans.length;
    g.fillStyle = "#7fe0c0";
    chans.forEach((c, ci) => {
      const mid = band * ci + band / 2;
      for (let x = 0; x < w; x++) {
        const a = Math.floor(view.start + x * view.perPx), b = Math.min(n, Math.floor(view.start + (x + 1) * view.perPx));
        if (a >= n) break;
        let lo = 0, hi = 0;
        const step = Math.max(1, Math.floor((b - a) / 64));
        for (let i = a; i < Math.max(a + 1, b); i += step) { const v = c[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
        g.fillRect(x, mid - hi * band * 0.45, 1, Math.max(1, (hi - lo) * band * 0.45));
      }
    });
    // Words under the wave, where they are said.
    g.fillStyle = "rgba(230, 231, 234, 0.75)";
    g.font = "11px system-ui, sans-serif";
    for (const p of parts) {
      const x = (p.start * rate - view.start) / view.perPx;
      if (x > -200 && x < w) g.fillText(p.text.slice(0, 40), x + 2, h - 6);
    }
    const hx = (head - view.start) / view.perPx;
    g.fillStyle = "#ff6b6b";
    g.fillRect(hx, 0, 2, h);
    const win = $("window");
    win.style.left = `${(view.start / n) * 100}%`;
    win.style.width = `${Math.min(100, ((w * view.perPx) / n) * 100)}%`;
  }
  function fitZoom() { view.perPx = Math.max(1, length() / Math.max(100, wrap.clientWidth)); view.start = 0; draw(); }
  function zoomBy(k) {
    const center = sel ? (sel[0] + sel[1]) / 2 : head;
    view.perPx = Math.max(1, Math.min(length() / 100, view.perPx / k));
    view.start = center - (wrap.clientWidth / 2) * view.perPx;
    draw();
  }

  // ---------- selecting: drag on the wave; a tap moves the playhead ----------
  let drag = null;
  const sampleAt = (e) => Math.max(0, Math.min(length(), Math.round(view.start + (e.clientX - wrap.getBoundingClientRect().left) * view.perPx)));
  wrap.addEventListener("pointerdown", (e) => { if (!length()) return; wrap.setPointerCapture(e.pointerId); drag = sampleAt(e); head = drag; sel = null; draw(); });
  wrap.addEventListener("pointermove", (e) => { if (drag === null) return; const s = sampleAt(e); sel = Math.abs(s - drag) > 2 * view.perPx ? [Math.min(s, drag), Math.max(s, drag)] : null; draw(); });
  wrap.addEventListener("pointerup", () => { drag = null; });
  wrap.addEventListener("wheel", (e) => { e.preventDefault(); if (e.ctrlKey || Math.abs(e.deltaY) > Math.abs(e.deltaX)) zoomBy(e.deltaY < 0 ? 1.25 : 0.8); else { view.start += e.deltaX * view.perPx; draw(); } }, { passive: false });
  $("overview").addEventListener("pointerdown", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    view.start = ((e.clientX - r.left) / r.width) * length() - (wrap.clientWidth / 2) * view.perPx;
    draw();
  });

  // ---------- the transcript ----------
  let parts = [];
  function silences() {
    const out = [];
    const edges = [{ end: 0 }, ...parts, { start: secs(length()) }];
    for (let i = 1; i < edges.length; i++) {
      const a = edges[i - 1].end + 0.25, b = edges[i].start - 0.25;
      if (b - a >= 1) out.push([Math.round(a * rate), Math.round(b * rate)]);
    }
    return out;
  }
  function renderTranscript() {
    $("transcript").replaceChildren(...parts.map((p) => {
      const li = document.createElement("li");
      const t = document.createElement("time");
      t.textContent = fmt(p.start * rate).replace(/\.\d$/, "");
      const s = document.createElement("span");
      s.dir = "auto";
      s.textContent = p.text;
      const cut = document.createElement("button");
      cut.textContent = "✂";
      cut.title = T("cutLine", "Cut this line");
      cut.onclick = (e) => { e.stopPropagation(); remember(); cutRange(Math.round(p.start * rate), Math.min(length(), Math.round(p.end * rate))); after(); };
      li.append(t, s, cut);
      li.onclick = () => { sel = [Math.round(p.start * rate), Math.min(length(), Math.round(p.end * rate))]; head = sel[0]; view.start = sel[0] - 40 * view.perPx; draw(); };
      return li;
    }));
    const quiet = silences();
    const b = $("silences");
    b.hidden = !parts.length;
    b.disabled = !quiet.length;
    b.textContent = quiet.length ? (he ? HE.silences(quiet.length) : `Remove ${quiet.length} long silences`) : T("noSilences", "No long silences");
  }
  $("silences").onclick = () => {
    const quiet = silences();
    if (!quiet.length) return;
    remember();
    for (const [a, b] of quiet.reverse()) cutRange(a, b);
    after();
  };
  $("transcribe").onclick = async () => {
    busy(T("transcribing", "Transcribing on your computer… (whisper)"));
    try { parts = await kesher.call("sound.transcript"); renderTranscript(); draw(); } catch (e) { msg(e.message, true); } finally { busy(""); }
  };

  // ---------- WAV out ----------
  function wav(withSmpl) {
    const all = mixed();
    const n = all[0]?.length ?? 0, ch = all.length;
    const smplSize = withSmpl && loopInfo ? 36 : 0;
    const bytes = 44 + n * ch * 2 + smplSize;
    const buf = new ArrayBuffer(bytes), v = new DataView(buf);
    const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    str(0, "RIFF"); v.setUint32(4, bytes - 8, true); str(8, "WAVE"); str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * ch * 2, true);
    let o = 44;
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, all[c][i])); v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
    // smpl chunk for engine loop support (Unity/Unreal/Godot)
    if (smplSize) {
      str(o, "smpl"); o += 4;
      v.setUint32(o, 36, true); o += 4; // chunk size
      v.setUint32(o, 0, true); o += 4; // manufacturer (0 = generic)
      v.setUint32(o, 0, true); o += 4; // product (0 = generic)
      v.setUint32(o, 0, true); o += 4; // sample period (unused)
      v.setUint32(o, 0, true); o += 4; // MIDI unity note (unused)
      v.setUint32(o, 0, true); o += 4; // MIDI pitch fraction (unused)
      v.setUint32(o, 0, true); o += 4; // SMPTE format (unused)
      v.setUint32(o, 0, true); o += 4; // SMPTE offset (unused)
      v.setUint32(o, 1, true); o += 4; // sample loops count (1)
      v.setUint32(o, 0, true); o += 4; // loop id
      v.setUint32(o, 0, true); o += 4; // loop type (0 = forward)
      v.setUint32(o, loopInfo.start, true); o += 4; // loop start (sample index)
      v.setUint32(o, loopInfo.end, true); o += 4; // loop end (sample index)
      v.setUint32(o, 0, true); o += 4; // loop start fraction (0)
      v.setUint32(o, 1, true); o += 4; // loop length (1 = play until end marker)
      v.setUint32(o, rate, true); o += 4; // playback speed (sample rate)
      v.setUint32(o, 0, true); o += 4; // MIDI unity pitch (unused)
      v.setUint32(o, 0, true); o += 4; // fine offset (unused)
      v.setUint32(o, 0, true); o += 4; // sample fraction (unused)
      v.setUint32(o, 0, true); o += 4; // loop start (extra)
      v.setUint32(o, 0, true); o += 4; // loop end (extra)
    }
    return new Blob([buf], { type: "audio/wav" });
  }
  const base = () => name.replace(/\.[^.]+$/, "") + "-edited";
  $("export").onclick = () => { if (!length()) return; const a = document.createElement("a"); a.href = URL.createObjectURL(wav()); a.download = `${base()}.wav`; a.click(); };
  $("toChat").onclick = () => { if (!length()) return; $("chatSummary").textContent = `${base()}.wav · ${fmt(length())}`; $("chatDialog").showModal(); };
  $("chatDialog").addEventListener("close", async () => {
    if ($("chatDialog").returnValue !== "ok") return;
    const blob = wav();
    if (blob.size > 50 * 1024 * 1024) return msg(T("tooBig", "Over 50 MB; export a shorter stretch"), true);
    busy(T("sending", "Sending…"));
    try {
      const data = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(blob); });
      await kesher.call("chat.sendFile", { name: `${base()}.wav`, data, text: $("chatText").value.trim() });
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  });

  // ---------- back to the video it came from (the video editor's sound track) ----------
  let firstLength = 0;
  $("toVideo").onclick = async () => {
    if (!length()) return;
    if (Math.abs(length() - firstLength) > rate * 0.05 && !confirm(T("lengthChanged", "The length changed, so the sound will not match the video exactly. Go on?"))) return;
    busy(T("backing", "Going back to the video…"));
    try {
      const data = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(wav()); });
      await kesher.call("sound.backToVideo", { name: `${base()}.wav`, data });
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  };

  // ---------- record (R): a count-in of four clicks, then the microphone into a new sound ----------
  let recording = null;
  let recordInto = false;
  /** The hand-set extra delay (ms) of the microphone side, kept on this device; the browser cannot tell the input delay by itself. */
  const odExtraMs = () => { try { const v = Number(window.localStorage.getItem("kesher.sound.odExtraMs")); return Number.isFinite(v) ? Math.max(-200, Math.min(500, v)) : 0; } catch { return 0; } };
  /** Whether "record over" counts four clicks first (kept on this device; off unless turned on). */
  let odCount = false;
  try { odCount = window.localStorage.getItem("kesher.sound.odCountIn") === "1"; } catch { /* private mode: off */ }
  let odOwn = false; // the take over the sound becomes a track of its own instead of being mixed in
  try { odOwn = window.localStorage.getItem("kesher.sound.odOwnTrack") === "1"; } catch { /* private mode: off */ }
  /** Turns "the take gets its own track" on or off. */
  function odToggleOwn() {
    odOwn = !odOwn;
    try { window.localStorage.setItem("kesher.sound.odOwnTrack", odOwn ? "1" : "0"); } catch { /* private mode: it stays for this visit only */ }
    msg(odOwn ? T("odOwnOn", "Record over: the take gets its own track") : T("odOwnOff", "Record over: the take is mixed into the sound"));
  }
  /** Turns the count-in before "record over" on or off. */
  function odToggleCount() {
    odCount = !odCount;
    try { window.localStorage.setItem("kesher.sound.odCountIn", odCount ? "1" : "0"); } catch { /* private mode: it stays for this visit only */ }
    msg(odCount ? T("odCountOn", "Record over: four clicks first") : T("odCountOff", "Record over: starts at once"));
  }
  /** Asks for the extra delay and keeps it. */
  function odSetDelay() {
    const a = window.prompt(T("odAsk", "Extra delay for the microphone in milliseconds (0 = none; if your take lands late, raise it; -200 to 500)"), String(odExtraMs()));
    if (a === null) return;
    const v = Number(a);
    if (!Number.isFinite(v)) return msg(T("odBad", "That is not a number"), true);
    try { window.localStorage.setItem("kesher.sound.odExtraMs", String(Math.max(-200, Math.min(500, Math.round(v))))); } catch { /* private mode: it stays for this visit only */ }
    msg(T("odSaved", "Saved"));
  }
  /**
   * Plays three clicks through the speakers while the app records (the same mic.* path as a real take) and keeps the delay
   * found (no headphones for this).
   */
  async function odMeasure() {
    if (recording || asking) return;
    asking = true;
    ctx ??= new AudioContext();
    await ctx.resume();
    msg(T("micAsk", "Press Start recording in the bar above"));
    try { await kesher.call("mic.open"); } catch (e) { asking = false; return msg(micError(e), true); }
    const OD = await import("./overdub.js");
    if (src) stop();
    const sent = [0.4, 0.9, 1.4];
    const clicks = [];
    let end = 0;
    const started = () => {
      msg(T("odListen", "Listening… turn the speakers up and stay quiet"));
      for (const s of sent) {
        const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + s;
        o.frequency.value = 1500; g.gain.setValueAtTime(0.8, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
        o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.04);
        clicks.push(o);
      }
      end = setTimeout(() => void kesher.call("mic.stop").catch(() => {}), 2100);
    };
    let take;
    try { take = await kesher.call("mic.record", {}, started); } catch (e) { return msg(micError(e), true); } finally {
      clearTimeout(end);
      clicks.forEach((o) => o.disconnect());
      asking = false;
    }
    const at = sent.map((s) => Math.round(s * take.sampleRate));
    const ms = OD.measuredExtraMs(new Float32Array(take.samples), at, take.sampleRate, (ctx.baseLatency || 0) + (ctx.outputLatency || 0));
    if (ms === null) return msg(T("odUnheard", "The clicks were not heard. Unplug the headphones, turn the volume up and try again"), true);
    try { window.localStorage.setItem("kesher.sound.odExtraMs", String(ms)); } catch { /* private mode: nothing is kept */ }
    msg(he ? HE.odMeasured(ms) : `Recording delay set to ${ms} ms`);
  }
  let overdubbing = false; // the next take plays the sound while it records, and lands mixed over it (overdub.js)
  /** "Record over the sound" (the Add menu): the sound plays from the playhead while the microphone records, and the take is lined up and mixed in. */
  function overdub() {
    if (recording) return recording.stop();
    if (!length()) return msg(T("odNeed", "Open a sound first: the take is recorded over it"), true);
    overdubbing = true;
    return record();
  }
  let asking = false; // waiting for the app's Start button, or counting in
  // The page is sandboxed and cannot open the microphone: the app records (mic.* of window.kesher), after the user
  // presses Start in the app's own bar, and hands the whole take over when it ends.
  const micError = (e) => (e.message === "Recording cancelled." ? T("recCancelled", "Recording cancelled.") : e.message);
  async function record() {
    if (recording) return recording.stop();
    if (asking) return void kesher.call("mic.stop").catch(() => {});
    // Over a playing sound the sound itself is the guide, so it counts in only when that is turned on.
    const over = overdubbing;
    const into = recordInto;
    overdubbing = false;
    recordInto = false;
    asking = true;
    ctx ??= new AudioContext();
    await ctx.resume();
    msg(T("micAsk", "Press Start recording in the bar above"));
    try { await kesher.call("mic.open"); } catch (e) { asking = false; return msg(micError(e), true); }
    const OD = over ? await import("./overdub.js") : null;
    if (src) stop();
    // Four clicks at the tempo of the instrument dialog, so the notes land on the beat.
    const beat = 60 / Math.max(40, Math.min(220, +$("bpm").value || 100));
    const counting = !over || odCount;
    if (counting) msg(T("countIn", "Counting in…"));
    for (let i = 0; i < (counting ? 4 : 0); i++) {
      const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + i * beat;
      o.frequency.value = i ? 1000 : 1500; g.gain.setValueAtTime(0.3, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.06);
    }
    if (counting) await new Promise((r) => setTimeout(r, 4 * beat * 1000));
    // An overdub: the sound plays from the playhead (or the start) while the take is recorded, and the take ends with it.
    const overAt = OD ? OD.overdubStart(head, length()) : 0;
    let watch = 0;
    const done = () => {
      clearInterval(watch);
      if (src) stop();
      $("rec").classList.remove("on");
      recording = null;
      asking = false;
    };
    const finish = (mono, micRate) => {
      if (!mono.length) return;
      // An overdub: lined up with what was heard (the speakers' and microphone's delay), mixed over the sound where it started.
      if (OD) {
        void resampled(mono, micRate).then((v) => {
          const late = OD.latencySamples(ctx.baseLatency, ctx.outputLatency, rate, odExtraMs());
          const aligned = OD.alignTake(v, late, rate);
          if (!aligned[0].length) return msg(T("odShort", "The take was too short to use"), true);
          if (odOwn) {
            const track = OD.takeTrack(layers, nextLayer++, T("odTake", "Take"), aligned, overAt);
            layers.push(track); after();
            return msg(T("odOwnDone", "Recorded onto its own track (✕ on the track removes it)"));
          }
          putAt(aligned, overAt, true);
          msg(T("odDone", "Recorded over the sound (Ctrl+Z undoes it)"));
        });
        return;
      }
      // Into the open sound at the playhead (Audacity records into the cursor), or a new sound.
      if (length() && into) {
        const at = Math.min(head, length());
        void resampled(mono, micRate).then((v) => { putAt(v, at, false); msg(addedMsg("🎙")); });
        return;
      }
      remember();
      rate = micRate;
      chans = [mono];
      parts = [];
      name = "recording.wav";
      $("name").textContent = name;
      $("empty").hidden = true;
      sel = null; head = 0; firstLength = length();
      fitZoom(); after();
    };
    const started = () => {
      asking = false;
      $("rec").classList.add("on");
      if (OD) {
        head = overAt; sel = null;
        play();
        watch = setInterval(() => { if (!src) recording?.stop(); }, 100);
      }
      msg(over ? T("recOver", "Recording over the sound… use headphones (R or stop)") : T("recording", "Recording… (R or stop)"));
      recording = {
        stop: () => void kesher.call("mic.stop").catch(() => {}),
        dcRemove: dcRemove,
        trimZeroCross: trimZeroCrossing,
        normalizeHeadroom: normalizeHeadroom,
        makeLoop: makeLoop,
      };
    };
    // Resolves when the take ends (the app's Stop, R here, the end of the sound); refused when it was discarded.
    kesher.call("mic.record", {}, started).then(
      (take) => { done(); finish(new Float32Array(take.samples), take.sampleRate); },
      (e) => { done(); msg(micError(e), true); },
    );
  }
  $("rec").onclick = record;

  // ---------- to an instrument (design HumToInstrument) ----------
  const K = window.KInstrument;
  let inst = "violin";
  let found = { notes: [], hits: [], key: null, from: 0, to: 0 };
  /** The notes as they will be played: the switches applied. */
  function shaped() {
    let ns = found.notes;
    if ($("snapKey").checked && found.key) ns = K.toKey(ns, found.key);
    if ($("snapBeat").checked) ns = K.toBeat(ns, 30 / Math.max(40, +$("bpm").value || 100));
    const oct = +$("octave").value;
    return ns.map((n) => ({ ...n, midi: n.midi + oct }));
  }
  function drawRoll() {
    const c = $("roll"), w = c.clientWidth, h = c.clientHeight, d = devicePixelRatio || 1;
    c.width = w * d; c.height = h * d;
    const g = c.getContext("2d");
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const dur = secs(found.to - found.from) || 1;
    if (inst === "drums") {
      const rows = { hat: 0.2, snare: 0.5, kick: 0.8 };
      g.fillStyle = "#f5d36b";
      found.hits.forEach((x) => g.fillRect((x.start / dur) * w, rows[x.kind] * h - 6, 6, 12));
      g.fillStyle = "#9b9fa8"; g.font = "11px system-ui";
      Object.entries(rows).forEach(([k, y]) => g.fillText(k, 4, y * h - 8));
      return;
    }
    const ns = shaped();
    if (!ns.length) return;
    const lo = Math.min(...ns.map((n) => n.midi)) - 2, hi = Math.max(...ns.map((n) => n.midi)) + 2, row = h / (hi - lo + 1);
    g.fillStyle = "#26272b";
    for (let m = lo; m <= hi; m++) if ([1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12)) g.fillRect(0, (hi - m) * row, w, row);
    g.fillStyle = "#8fa2ff";
    ns.forEach((n) => g.fillRect((n.start / dur) * w, (hi - n.midi) * row + 1, Math.max(3, ((n.end - n.start) / dur) * w - 1), Math.max(3, row - 2)));
    g.fillStyle = "#9b9fa8"; g.font = "10px system-ui";
    for (let m = lo; m <= hi; m++) if (m % 12 === 0) g.fillText(K.noteName(m), 2, (hi - m) * row + row - 2);
  }
  function renderGallery() {
    $("gallery").replaceChildren(...K.INSTRUMENTS.map(([id, icon, h, en]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = id === inst ? "on" : "";
      const i = document.createElement("b");
      i.textContent = icon;
      b.append(i, document.createTextNode(he ? h : en));
      b.onclick = () => { inst = id; renderGallery(); showFound(); drawRoll(); };
      return b;
    }));
  }
  function showFound() {
    const names = ["דו", "רה♭", "רה", "מי♭", "מי", "פה", "סול♭", "סול", "לה♭", "לה", "סי♭", "סי"];
    const en = ["C", "D♭", "D", "E♭", "E", "F", "G♭", "G", "A♭", "A", "B♭", "B"];
    if (found.key) $("keyLabel").textContent = he ? HE.keyName(`${names[found.key.root]} ${found.key.minor ? "מינור" : "מז'ור"}`) : `To the key: ${en[found.key.root]} ${found.key.minor ? "minor" : "major"}`;
    $("instFound").textContent = inst === "drums" ? (he ? HE.hitsFound(found.hits.length) : `${found.hits.length} hits found`) : (he ? HE.found(found.notes.length) : `${found.notes.length} notes found`);
  }
  $("toInst").onclick = () => {
    if (!length()) return;
    stop();
    const [a, b] = sel ?? [0, length()];
    // One voice: the channels averaged.
    const mono = new Float32Array(b - a);
    chans.forEach((c) => { for (let i = 0; i < mono.length; i++) mono[i] += c[a + i] / chans.length; });
    const ns = K.notes(mono, rate);
    found = { notes: ns, hits: K.hits(mono, rate), key: ns.length ? K.keyOf(ns) : null, from: a, to: b };
    if (!ns.length && !found.hits.length) return msg(T("none", "No clear notes found. Try humming louder and clearer."), true);
    renderGallery();
    showFound();
    $("instDialog").showModal();
    requestAnimationFrame(drawRoll);
  };
  ["snapKey", "snapBeat", "bpm", "octave"].forEach((id) => ($(id).onchange = drawRoll));
  /** The stretch as the instrument plays it (mono samples). */
  const played = async () => {
    const n = found.to - found.from;
    if (inst === "drums") return K.renderDrums(found.hits, rate, n);
    const melody = shaped();
    const out = await K.render(melody, inst, rate, n);
    // Chords under the melody, a bar (four beats at the tempo) each, in the instrument chosen for them.
    if ($("withChords").checked && found.key) {
      const bar = 240 / Math.max(40, +$("bpm").value || 100);
      const under = await K.render(K.chords(melody, found.key, bar, n / rate), $("chordInst").value, rate, n);
      for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i] + under[i] * 0.7));
    }
    return out;
  };
  let previewSrc = null;
  $("instPreview").onclick = async () => {
    if (previewSrc) { previewSrc.stop(); previewSrc = null; return; }
    busy(T("rendering", "Playing the instrument…"));
    try {
      const out = await played();
      const k = +$("origVol").value / 100;
      const buf = ctx.createBuffer(1, out.length, rate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < out.length; i++) { let o = 0; chans.forEach((c) => (o += c[found.from + i] / chans.length)); d[i] = Math.max(-1, Math.min(1, out[i] + o * k)); }
      previewSrc = ctx.createBufferSource();
      previewSrc.buffer = buf;
      previewSrc.connect(ctx.destination);
      previewSrc.onended = () => (previewSrc = null);
      previewSrc.start();
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  };
  /** Puts the instrument into the sound: instead of the stretch, or mixed over it (with the original's volume). */
  async function apply(mix) {
    previewSrc?.stop(); previewSrc = null;
    busy(T("rendering", "Playing the instrument…"));
    try {
      const out = await played();
      const k = mix ? 1 : +$("origVol").value / 100;
      remember();
      chans.forEach((c) => { for (let i = 0; i < out.length; i++) c[found.from + i] = Math.max(-1, Math.min(1, out[i] + c[found.from + i] * k)); });
      $("instDialog").close();
      after();
    } catch (e) { msg(e.message, true); } finally { busy(""); }
  }
  $("instReplace").onclick = () => apply(false);
  $("instMix").onclick = () => apply(true);

  // ---------- hum to notes: Basic Pitch finds the notes, a synth track plays them (design HumToNotes) ----------
  let humBusy = false;
  let hum = null; // hum-client.js: the model in a worker, made at the first press
  let humFound = null; // { grid, from, bpm }: the notes waiting to be added
  /** Whether a game is running (the model must not load then): a text when it must wait, else "". Fails closed. */
  const gameGuard = async () => {
    const g = await kesher.call("sound.busy").catch(() => null);
    if (!g) return T("humCheck", "Could not check whether a game is running, so the model was not loaded.");
    return g.busy ? T("humBlocked", "A game is running, so the model was not loaded. Try again after the game.") : "";
  };
  $("toNotes").onclick = async () => {
    if (!length() || humBusy) return;
    stop();
    const [a, b] = sel ?? [0, length()];
    const mono = new Float32Array(b - a);
    chans.forEach((c) => { for (let i = 0; i < mono.length; i++) mono[i] += c[a + i] / chans.length; });
    const bpm = Math.max(40, +$("bpm").value || 100);
    humBusy = true;
    busy(T("humLoading", "Finding the notes… (the first time loads the model)"));
    try {
      // Loaded here, at the first press: nothing of the model is read when the page opens.
      const [{ createHum }, pn, syn] = await Promise.all([import("./hum-client.js"), import("./pitch-notes.js"), import("./synth.js")]);
      hum ??= createHum();
      const found = await hum(mono, rate, { guard: gameGuard, onProgress: (p) => { if (p > 0) $("busyText").textContent = he ? HE.humPct(Math.round(p * 100)) : `Finding the notes… ${Math.round(p * 100)}%`; } });
      const grid = pn.toGridNotes(found, bpm, syn.GRID.step);
      const info = pn.summary(grid, syn.noteName);
      if (!info) return msg(T("none", "No clear notes found. Try humming louder and clearer."), true);
      humFound = { grid, from: a, bpm };
      $("notesInfo").textContent = he ? HE.notesFound(info.count, info.low, info.high) : `${info.count} notes, ${info.low} to ${info.high}`;
      $("notesRow").hidden = false;
    } catch (e) {
      const known = { tooLong: "humTooLong", silent: "humSilent", load: "humLoad", output: "humOutput" }[e?.code];
      const en = { tooLong: "The stretch is longer than a minute. Select a shorter one.", silent: "There is no sound in this stretch.", load: "The note model could not be loaded. Reload the page and try again.", output: "The note model gave an unusable answer." }[e?.code];
      msg(e?.code === "blocked" ? e.message : known ? T(known, en) : String(e?.message ?? e), true);
    } finally { humBusy = false; busy(""); }
  };
  $("notesDrop").onclick = () => { humFound = null; $("notesRow").hidden = true; };
  // ---------- piano roll: tap a grid to write notes, the built-in synth plays them (design SoundPianoRoll) ----------
  let roll = null; // { notes, mod } while the panel is open; mod is pianoroll.js, synth.js is `syn`
  let rollSrc = null; // the preview that is playing
  const rollBeatsNow = () => roll.mod.rollBeats(roll.syn.lengthBeats(roll.notes));
  /** Redraws the grid (sharp on a phone's dense screen) and the note count. */
  const rollSel = { list: [], mode: false }; // the selected notes (roll-select.js) and the Select switch (roll-view.js)
  let rollBarRefresh = () => {};
  // The drum step sequencer (step-view.js) is another view of the same notes, offered while the sound is Drums.
  const rollSteps = { on: false, view: null };
  /** Shows the piano grid or the step grid, and the button that switches, by the chosen sound. */
  async function rollView() {
    const drums = $("prWave").value === "drums", on = rollSteps.on && drums;
    $("stepsBtn").hidden = !drums;
    $("stepsBtn").textContent = on ? T("stepsBack", "🎹 Piano roll") : T("stepsBtn", "🥁 Steps");
    $("rollScroll").hidden = $("prSel").hidden = on;
    $("stepBox").hidden = !on;
    if (!on || !roll) return;
    const { mountSteps } = await import("./step-view.js");
    rollSteps.view ??= mountSteps($("stepBox"), { notes: () => roll?.notes ?? [], set: (n) => { if (roll) roll.notes = n; }, changed: () => { rollSel.list = []; rollBarRefresh(); } }, (a, b) => (he ? a : b));
    rollSteps.view.refresh();
  }
  $("stepsBtn").onclick = () => { rollStop(); rollSteps.on = !rollSteps.on; void rollView(); };
  function rollDraw(active = -1, band = null) {
    const { mod } = roll, beats = rollBeatsNow(), { w, h } = mod.rollSize(beats), dpr = window.devicePixelRatio || 1, cv = $("prCanvas");
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.width = `${w}px`; cv.style.height = `${h}px`;
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = window.getComputedStyle(document.documentElement), v = (n, d) => css.getPropertyValue(n).trim() || d;
    mod.drawRoll(g, beats, roll.notes, { ink: v("--muted", "#9b9fa8"), accent: v("--accent", "#8fa2ff"), line: v("--line", "#3a3c42"), dark: "rgba(0,0,0,0.28)" }, active, rollSel.list, band);
    if (rollSteps.on && rollSteps.view) rollSteps.view.refresh();
    $("prInfo").textContent = roll.notes.length ? (he ? HE.prCount(roll.notes.length) : `${roll.notes.length} notes`) : T("prEmpty", "Tap the grid to add a note, tap a note to remove it; drag a note to move it, drag its end to resize");
  }
  function rollStop() { try { rollSrc?.stop(); } catch { /* already stopped */ } rollSrc = null; $("prPlay").textContent = T("prPlay", "▶ Play"); }
  /** Opens the panel, with these notes (a hum result being edited) or an empty grid. */
  async function rollOpen(notes = [], bpm) {
    const [mod, syn, drums] = await Promise.all([import("./pianoroll.js"), import("./synth.js"), import("./drums.js")]);
    roll = { notes: syn.cleanNotes(notes), mod, syn, drums };
    mod.setRollMode($("prWave").value === drums.DRUMS); // the drum kit has its own rows
    rollSel.list = []; rollSel.mode = false;
    void rollView();
    if (bpm) $("prBpm").value = String(Math.round(bpm));
    $("rollBox").hidden = false;
    rollDraw();
    await rollAttach();
    $("rollBox").scrollIntoView({ block: "nearest" });
  }
  const rollOptions = () => ({ bpm: +$("prBpm").value || 100, rate, wave: $("prWave").value });
  $("rollBtn").onclick = () => { if ($("rollBox").hidden) void rollOpen(); else $("prClose").click(); };
  $("prClose").onclick = () => { rollStop(); $("rollBox").hidden = true; roll = null; };
  $("notesEdit").onclick = () => { if (!humFound) return; const { grid, bpm } = humFound; humFound = null; $("notesRow").hidden = true; void rollOpen(grid, bpm); };
  let rollPointer = false; // the roll's pointer handling is attached once, the first time the panel opens
  /** Tap adds or removes a note, a drag moves it, a drag on its right end resizes it (roll-view.js). */
  async function rollAttach() {
    if (rollPointer) return;
    rollPointer = true;
    const { attachRollPointer, mountSelectionBar } = await import("./roll-view.js");
    const h = {
      notes: () => roll?.notes ?? [],
      set: (notes) => { if (roll) roll.notes = notes; },
      beats: () => (roll ? rollBeatsNow() : 8),
      len: () => +$("prLen").value || 0.5,
      draw: (active, band) => { if (roll) rollDraw(active, band); },
      selection: rollSel,
      changed: () => rollBarRefresh(),
    };
    rollBarRefresh = mountSelectionBar($("prSel"), h, (a, b) => (he ? a : b));
    attachRollPointer($("prCanvas"), h);
  }
  $("prQuant").onclick = () => { if (roll) { rollSel.list = []; rollBarRefresh(); roll.notes = roll.syn.quantize(roll.notes, Math.min(+$("prLen").value || 0.5, 1)); rollDraw(); } };
  $("prClear").onclick = () => { if (roll) { rollStop(); rollSel.list = []; rollBarRefresh(); roll.notes = []; rollDraw(); } };
  // MIDI file out (a download) and in: the notes keep their beats (midi.js, pure and tested).
  $("prMidiOut").onclick = async () => {
    if (!roll?.notes.length) return;
    const { notesToMidi } = await import("./midi.js");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([notesToMidi(roll.notes, { bpm: +$("prBpm").value || 100, name: base(), drums: $("prWave").value === "drums" })], { type: "audio/midi" }));
    a.download = `${base()}.mid`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  // Drums use other rows (General MIDI percussion): switching the sound redraws the grid in that range.
  $("prWave").addEventListener("change", () => { if (!roll) return; rollStop(); rollSel.list = []; rollBarRefresh(); roll.mod.setRollMode($("prWave").value === "drums"); if ($("prWave").value === "drums") rollSteps.on = true; void rollView(); rollDraw(); });
  $("prMidiIn").onclick = () => $("prMidiFile").click();
  $("prMidiFile").onchange = async () => {
    const f = $("prMidiFile").files[0];
    $("prMidiFile").value = "";
    if (!f) return;
    const { midiToNotes } = await import("./midi.js");
    const r = midiToNotes(await f.arrayBuffer());
    if (r.error) { msg(he ? `קובץ ה-MIDI לא נקרא (${r.error})` : `Could not read that MIDI file (${r.error})`, true); return; }
    await rollOpen(r.notes, r.bpm);
    if (r.drums || $("prWave").value === "drums") { $("prWave").value = r.drums ? "drums" : "saw"; roll.mod.setRollMode(r.drums); void rollView(); rollDraw(); }
    msg(he ? `נטענו ${r.notes.length} תווים${r.dropped ? `, ${r.dropped} מחוץ לטווח הושמטו` : ""}` : `Loaded ${r.notes.length} notes${r.dropped ? `, ${r.dropped} outside the range left out` : ""}`);
  };
  $("prPlay").onclick = async () => {
    if (rollSrc) return rollStop();
    if (!roll?.notes.length) return msg(T("prEmpty", "Tap the grid to add a note, tap a note to remove it; drag a note to move it, drag its end to resize"), true);
    ctx ??= new AudioContext();
    const out = roll.drums.renderRoll(roll.syn.renderSynth, roll.notes, { ...rollOptions(), rate: ctx.sampleRate });
    const buf = ctx.createBuffer(1, out.samples[0].length, ctx.sampleRate);
    buf.copyToChannel(out.samples[0], 0);
    const src = ctx.createBufferSource();
    src.buffer = buf; src.connect(ctx.destination);
    src.onended = () => { if (rollSrc === src) rollStop(); };
    rollSrc = src;
    $("prPlay").textContent = T("prStop", "■ Stop");
    await ctx.resume();
    src.start();
    rollSteps.view?.follow(ctx, rollOptions().bpm, () => rollSrc === src);
  };
  /** Keeps the notes as a roll item and starts a chat that opens it as the Piano roll surface (roll.html: side panel, full screen on a phone). */
  $("prChat").onclick = async () => {
    if (!roll?.notes.length) return msg(T("prEmpty", "Tap the grid to add a note, tap a note to remove it; drag a note to move it, drag its end to resize"), true);
    const id = `r${Date.now().toString(36)}`;
    try {
      await kesher.call("storage.set", { key: `roll-${id}`, value: { notes: roll.notes, bpm: +$("prBpm").value || 100, wave: $("prWave").value } });
      await kesher.call("newChat", { prompt: `Open my piano roll in the chat with open_in_chat at #/s/sound-editor/roll/${id}, then ask me what to do with it.` });
    } catch (e) { msg(String(e?.message ?? e), true); }
  };
  /** Puts the roll's notes on a synth track at the start of the selection (or the start), like the hum result. */
  $("prAdd").onclick = () => {
    if (!roll?.notes.length) return msg(T("prEmpty", "Tap the grid to add a note, tap a note to remove it; drag a note to move it, drag its end to resize"), true);
    const out = roll.drums.renderRoll(roll.syn.renderSynth, roll.notes, rollOptions());
    layers.push({ id: nextLayer++, name: T("synthName", "Synth"), samples: out.samples, src: out.samples, fx: [], at: sel?.[0] ?? 0, muted: false });
    after();
    msg(he ? HE.addedSound(T("synthName", "Synth")) : "Added: Synth");
  };
  /** Puts the found notes on a track of their own (the built-in synth, synth.js) where the stretch starts; it can be moved, muted and given effects like any track. */
  $("notesAdd").onclick = async () => {
    if (!humFound) return;
    const { renderSynth } = await import("./synth.js");
    const { grid, from, bpm } = humFound;
    const out = renderSynth(grid, { bpm, rate, wave: "triangle" });
    layers.push({ id: nextLayer++, name: T("synthName", "Synth"), samples: out.samples, src: out.samples, fx: [], at: from, muted: false });
    humFound = null;
    $("notesRow").hidden = true;
    after();
    msg(he ? HE.addedSound(T("synthName", "Synth")) : "Added: Synth");
  };

  // ---------- in another voice: the words said again by a cloned or a natural voice ----------
  let said = null; // { text, voice, samples } of the last thing said, so Listen then Replace does not say it twice
  async function say() {
    const text = $("voiceText").value.trim(), voice = $("voicePick").value;
    if (said && said.text === text && said.voice === voice) return said.samples;
    busy(T("speaking", "The voice is speaking… (on your computer)"));
    try {
      const bytes = await kesher.call("sound.say", { voice, text });
      ctx ??= new AudioContext();
      const a = await ctx.decodeAudioData(bytes);
      // At the editor's rate and channels, so it can go straight into the sound.
      const off = new OfflineAudioContext(chans.length || 1, Math.ceil(a.duration * (length() ? rate : a.sampleRate)), length() ? rate : a.sampleRate);
      const src = off.createBufferSource();
      src.buffer = a;
      src.connect(off.destination);
      src.start();
      const r = await off.startRendering();
      said = { text, voice, samples: Array.from({ length: r.numberOfChannels }, (_, i) => r.getChannelData(i)), rate: r.sampleRate };
      return said.samples;
    } finally { busy(""); }
  }
  $("toVoice").onclick = async () => {
    const line = sel && parts.find((p) => Math.abs(p.start * rate - sel[0]) < rate * 0.3);
    if (line) $("voiceText").value = line.text;
    const voices = await kesher.call("sound.voices").catch(() => []);
    $("voicePick").replaceChildren(...voices.map((v) => { const o = document.createElement("option"); o.value = v.id; o.textContent = `${v.name} · ${T(v.kind, v.kind)}`; return o; }));
    $("voiceNone").hidden = voices.length > 0;
    ["voiceListen", "voiceInsert", "voiceReplace"].forEach((id) => ($(id).disabled = !voices.length));
    $("voiceDialog").showModal();
  };
  $("voiceListen").onclick = async () => {
    try {
      const out = await say();
      const buf = ctx.createBuffer(out.length, out[0].length, said.rate);
      out.forEach((c, i) => buf.copyToChannel(c, i));
      const src = ctx.createBufferSource();
      src.buffer = buf; src.connect(ctx.destination); src.start();
    } catch (e) { msg(e.message, true); }
  };
  /** Puts the words into the sound: instead of the selection (or at the playhead), the rest moving to make room. */
  async function putVoice(replace) {
    try {
      const out = await say();
      if (!length()) { rate = said.rate; chans = out.map((c) => c.slice()); }
      else {
        remember();
        const [a, b] = replace && sel ? sel : [head, head];
        chans = chans.map((c, i) => { const v = out[Math.min(i, out.length - 1)]; const n = new Float32Array(c.length - (b - a) + v.length); n.set(c.subarray(0, a)); n.set(v, a); n.set(c.subarray(b), a + v.length); return n; });
        sel = [a, a + out[0].length];
      }
      $("empty").hidden = true;
      $("voiceDialog").close();
      after();
    } catch (e) { msg(e.message, true); }
  }
  $("voiceReplace").onclick = () => putVoice(true);
  $("voiceInsert").onclick = () => putVoice(false);


  // ---------- ＋ Add (RESEARCH_LOG "Adding files and objects to the editors"): a sound from the device, this chat or
  // the bank, recorded here, or a voice from words, put in at the playhead (the rest moves on) or mixed over it ----------
  const TT = (k, en) => (he && HE[k] !== undefined ? HE[k] : en);
  const addedMsg = (n) => (he ? HE.addedSound(n) : `Added: ${n}`);
  /** Samples at the editor's rate and channel count (a sound of another rate or mono / stereo fits in). */
  async function resampled(mono, fromRate) {
    const outRate = length() ? rate : fromRate;
    const off = new OfflineAudioContext(chans.length || 1, Math.max(1, Math.ceil((mono.length / fromRate) * outRate)), outRate);
    const buf = off.createBuffer(1, mono.length, fromRate);
    buf.copyToChannel(mono, 0);
    const src = off.createBufferSource();
    src.buffer = buf; src.connect(off.destination); src.start();
    const r = await off.startRendering();
    return Array.from({ length: r.numberOfChannels }, (_, i) => r.getChannelData(i));
  }
  async function decoded(bytes) {
    ctx ??= new AudioContext();
    const a = await ctx.decodeAudioData(bytes.slice(0));
    const outRate = length() ? rate : a.sampleRate;
    const off = new OfflineAudioContext(chans.length || Math.min(2, a.numberOfChannels), Math.max(1, Math.ceil(a.duration * outRate)), outRate);
    const src = off.createBufferSource();
    src.buffer = a; src.connect(off.destination); src.start();
    const r = await off.startRendering();
    return { samples: Array.from({ length: r.numberOfChannels }, (_, i) => r.getChannelData(i)), rate: r.sampleRate };
  }
  /** Puts samples in at a point: inserted (the rest moves on) or mixed over (the length stays, unless it runs past the end). */
  function putAt(v, at, mix) {
    remember();
    chans = chans.map((c, i) => {
      const x = v[Math.min(i, v.length - 1)];
      if (!mix) { const n = new Float32Array(c.length + x.length); n.set(c.subarray(0, at)); n.set(x, at); n.set(c.subarray(at), at + x.length); return n; }
      const n = new Float32Array(Math.max(c.length, at + x.length));
      n.set(c);
      for (let j = 0; j < x.length; j++) n[at + j] = Math.max(-1, Math.min(1, n[at + j] + x[j]));
      return n;
    });
    sel = [at, at + v[0].length];
    $("empty").hidden = true;
    after();
  }
  async function addBytes(fileName, bytes, anchor) {
    const d = await decoded(bytes);
    if (!length()) {
      remember();
      rate = d.rate; chans = d.samples.map((c) => c.slice()); parts = [];
      name = fileName; $("name").textContent = name; $("empty").hidden = true;
      sel = null; head = 0; firstLength = length();
      fitZoom(); after();
      return;
    }
    const at = Math.min(head, length());
    const am = await import("./add-media.js");
    am.openMenu(anchor, TT("howH", "How should it go in?"), [
      { icon: "⇥", label: TT("insertHere", "Insert at the playhead"), hint: TT("insertHint", "the rest moves on"), run: () => { putAt(d.samples, at, false); msg(addedMsg(fileName)); } },
      { icon: "⇅", label: TT("mixHere", "Mix over, from the playhead"), hint: TT("mixHint", "the length stays"), run: () => { putAt(d.samples, at, true); msg(addedMsg(fileName)); } },
      { icon: "☰", label: TT("trackHere", "On a track of its own"), hint: TT("trackHint", "move it and mute it freely"), run: () => { layers.push({ id: nextLayer++, name: fileName, samples: d.samples, src: d.samples, fx: [], at, muted: false }); after(); msg(addedMsg(fileName)); } },
    ]);
  }
  /**
   * "Open from project" (open-from-project.js): a sound of a found Unity or Unreal project, then "Save to project"
   * writes the edited sound back as WAV.
   */
  async function openProject(anchor) {
    const op = await import("./open-from-project.js");
    op.setHebrew(he);
    try {
      const got = await op.openFromProject(["audio"]);
      if (!got) return;
      busy(T("loading", "Loading the sound…"));
      try { await addBytes(got.name, got.bytes, anchor); } finally { busy(""); }
      op.offerSave(got.asset, "wav", async () => wav().arrayBuffer());
    } catch (e) { msg(e.message || String(e), true); }
  }
  // ---------- project file (project.js): the sound, its tracks with effects and curves, and the master bus in one .ksnd ----------
  /** Downloads the whole project (nothing is sent anywhere; the file lands where the browser saves downloads). */
  async function saveProjectFile() {
    if (!length()) return msg(T("projEmpty", "Nothing to save yet"), true);
    const P = await import("./project.js");
    const bytes = P.packProject({ name, rate, chans, master, limitOn, ceilingDb, releaseMs, busWidth, busChorus, busAuto: busLane.auto, layers });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    a.download = `${name.replace(/\.[^.]+$/, "") || "sound"}.ksnd`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    msg(T("projSaved", "Project saved"));
  }
  /** Opens a .ksnd picked on this device (a phone in remote picks on the phone): replaces the sound, tracks and master bus. */
  async function openProjectFile() {
    const am = await import("./add-media.js");
    const [f] = await am.pickDevice(".ksnd", false);
    if (!f) return;
    busy(T("loading", "Loading the sound…"));
    try {
      const P = await import("./project.js");
      const p = P.unpackProject(new Uint8Array(await f.arrayBuffer()));
      rate = p.rate;
      chans = p.chans;
      name = p.name;
      $("name").textContent = name;
      layers = p.layers.map((l) => ({ ...l, auto: window.KAuto.cleanAuto(l.auto, l.samples[0]?.length ?? 0) }));
      for (const l of layers) if (!l.auto || !Object.keys(l.auto).length) delete l.auto;
      nextLayer = layers.reduce((m, l) => Math.max(m, l.id + 1), 1);
      master = p.master; limitOn = p.limitOn; ceilingDb = p.ceilingDb; releaseMs = p.releaseMs; busWidth = p.busWidth; busChorus = p.busChorus;
      busLane.auto = window.KAuto.cleanBus(p.busAuto, window.KMixer.mixLength(chans, layers));
      $("busVol").value = String(Math.round(master * 100));
      $("busLim").checked = limitOn;
      sel = null; head = 0;
      undoStack.length = redoStack.length = 0;
      $("empty").hidden = true;
      firstLength = length();
      liveMix = null;
      fitZoom();
      after();
      busUpdate();
      msg(T("projOpened", "Project opened"));
    } catch (e) { msg(e.message || String(e), true); } finally { busy(""); }
  }
  async function addFrom(from, anchor) {
    const am = await import("./add-media.js");
    try {
      if (from === "device") {
        const [f] = await am.pickDevice("audio/*,video/*,.mp3,.wav,.m4a,.flac,.ogg,.opus", false);
        if (!f) return;
        busy(T("loading", "Loading the sound…"));
        try { const { bytes } = await am.uploadMedia(f); await addBytes(f.name, bytes, anchor); } finally { busy(""); }
        return;
      }
      const it = await am.pickMedia(from, ["audio", "video"]);
      if (!it) return;
      busy(T("loading", "Loading the sound…"));
      try { const { bytes } = await am.takeMedia(it); await addBytes(it.name, bytes, anchor); } finally { busy(""); }
    } catch (e) { msg(e.message || String(e), true); }
  }
  // ---------- ✦ With AI (FUTURE_FEATURES "Mark it and let the model work"): the selection made again from words, at its
  // place and length, as Premiere's Generative Media tool fills a chosen range with a sound ----------
  $("aiSel").onclick = () => {
    if (!need()) return;
    $("aiInfo").textContent = `${fmt(sel[0])}–${fmt(sel[1])} (${secs(sel[1] - sel[0]).toFixed(1)}s)`;
    $("aiDialog").showModal();
    $("aiText").focus();
  };
  $("aiDialog").addEventListener("close", () => {
    if ($("aiDialog").returnValue !== "ok" || !sel) return;
    const words = $("aiText").value.trim();
    const kind = document.querySelector('[name="aiKind"]:checked').value;
    // Other words: the voice dialog does it (a voice, Listen, then instead of the selection or under it).
    if (kind === "voice") { $("voiceText").value = words; return void $("toVoice").click(); }
    if (!words) return msg(T("aiNoWords", "Write what it should be"), true);
    void musicFor(words, [...sel], $("aiMix").checked, kind === "sfx");
  });
  /**
   * Music for the selection: asked through the chat (which asks first), at least 10 s (the song model's shortest);
   * the editor watches the chat's files, and the new song goes into the selection: cut to its length, faded in and out
   * over half a second, under what is there or instead of it. It waits up to 20 minutes.
   */
  let waitingSong = null;
  // A song the chat makes is kept in the bank (the asset store); a file saved into the chat is in its folder: both.
  const allSounds = async () => (await Promise.all(["chat", "bank"].map((from) => kesher.call("media.list", { from, kind: "audio" }).catch(() => [])))).flat();
  async function musicFor(words, [a, b], mix, sfx = false) {
    // A sound effect is 1–120 s (Stable Audio 3 Small-SFX); a song at least 10 s (ACE-Step).
    const seconds = sfx ? Math.min(120, Math.max(1, Math.ceil(secs(b - a)))) : Math.max(10, Math.ceil(secs(b - a)));
    const before = new Set((await allSounds()).map((x) => x.id));
    try {
      await kesher.call("chat.ask", { text: sfx ? `Make a sound effect for a ${seconds}-second part of my sound: ${words}. Use make_sound with seconds ${seconds}.` : `Make music for a ${seconds}-second part of my sound: ${words}. Use make_music with seconds ${seconds}, no lyrics unless I asked for singing, and cover false.` });
    } catch (e) { return msg(e.message || String(e), true); }
    clearInterval(waitingSong);
    const until = Date.now() + 20 * 60_000;
    msg(T("aiWaiting", "Asked the chat; the sound goes in by itself when it is ready"));
    waitingSong = setInterval(async () => {
      if (Date.now() > until) { clearInterval(waitingSong); return msg(T("aiLate", "The sound did not come in 20 minutes; add it from everything made when it does"), true); }
      const list = await allSounds();
      const fresh = list.find((x) => !before.has(x.id));
      if (!fresh) return;
      clearInterval(waitingSong);
      try {
        const am = await import("./add-media.js");
        const { bytes } = await am.takeMedia(fresh);
        const { samples } = await decoded(bytes);
        const n = Math.min(b - a, samples[0].length), fade = Math.min(Math.round(rate / 2), Math.floor(n / 4));
        const part = samples.map((c) => { const x = c.slice(0, n); for (let i = 0; i < fade; i++) { x[i] *= i / fade; x[n - 1 - i] *= i / fade; } return x; });
        remember();
        chans = chans.map((c, ch) => {
          const x = part[Math.min(ch, part.length - 1)];
          if (!mix) c.fill(0, a, b);
          for (let i = 0; i < n && a + i < c.length; i++) c[a + i] = Math.max(-1, Math.min(1, c[a + i] + x[i]));
          return c;
        });
        sel = [a, a + n];
        after();
        msg(T("aiIn", "The sound is in"));
      } catch (e) { msg(e.message || String(e), true); }
    }, 10_000);
  }
  /** Music from words: the chat makes it with its song model (ACE-Step), and it comes back through "From this chat". */
  async function musicFromWords() {
    const words = window.prompt(TT("musicAsk", "What music? (happy pop with a guitar, 40 seconds…)"));
    if (!words?.trim()) return;
    try {
      await kesher.call("chat.ask", { text: `Make music: ${words.trim()}. Use make_music.` });
      msg(TT("musicSent", "Asked the chat. When the song is ready (a few minutes), add it from \"From everything made\"."));
    } catch (e) { msg(e.message || String(e), true); }
  }
  async function addMenu(anchor) {
    const am = await import("./add-media.js");
    am.setHebrew(he);
    am.openMenu(anchor, TT("addAt", "Goes in at the playhead"), [
      { icon: "💻", label: TT("fromDevice", "From the computer / phone"), hint: TT("dragToo", "drag in too"), run: () => addFrom("device", anchor) },
      { icon: "💬", label: TT("fromChat", "From this chat's files"), run: () => addFrom("chat", anchor) },
      { icon: "🗂", label: TT("fromBank", "From everything made"), run: () => addFrom("bank", anchor) },
      { icon: "🎮", label: TT("fromProject", "From a game project"), hint: "Unity · Unreal", run: () => void openProject(anchor) },
      "-",
      { icon: "⏺", label: TT("recHere", "Record here"), hint: TT("micToo", "from the microphone"), run: () => { recordInto = true; record(); } },
      { icon: "🎚", label: TT("recOverL", "Record over the sound"), hint: TT("recOverHint", "it plays while you record · headphones"), run: () => void overdub() },
      { icon: "🥁", label: odCount ? TT("odCountL1", "Count-in before recording over: on") : TT("odCountL0", "Count-in before recording over: off"), hint: TT("odCountHint", "four clicks at the tempo"), run: () => odToggleCount() },
      { icon: "☰", label: odOwn ? TT("odOwnL1", "Recording over goes to its own track: on") : TT("odOwnL0", "Recording over goes to its own track: off"), hint: TT("odOwnHint", "mute or move the take freely"), run: () => odToggleOwn() },
      { icon: "⏱", label: TT("odDelayL", "Recording delay…"), hint: TT("odDelayHint", "line the take up"), run: () => odSetDelay() },
      { icon: "📏", label: TT("odMeasureL", "Measure the delay"), hint: TT("odMeasureHint", "three clicks, no headphones"), run: () => void odMeasure() },
      { icon: "🗣", label: TT("voiceWords", "A voice from words"), run: () => $("toVoice").click() },
      { icon: "🎵", label: TT("musicWords", "Music from words"), hint: TT("musicWordsHint", "through the chat"), run: () => void musicFromWords() },
      "-",
      { icon: "💾", label: TT("projSave", "Save the project"), hint: TT("projSaveHint", "tracks, curves, master"), run: () => void saveProjectFile() },
      { icon: "📂", label: TT("projOpen", "Open a project"), hint: ".ksnd", run: () => void openProjectFile() },
    ]);
  }
  $("addBtn").onclick = () => addMenu($("addBtn"));
  /** The effect sliders' values (gate and de-esser threshold, limiter ceiling, chorus mix, speed and depth, stereo width); effects.js clamps them, the effects read them on every use. */
  const fxOpts = { gate: { threshold: -45 }, deess: { threshold: -30 }, limiter: { ceiling: -1 }, chorus: { mix: 50, rate: 8, depth: 4 }, widen: { amount: 160 } };
  for (const [k, id, key, unit, per = 1] of [["gate", "gateTh", "threshold", " dB"], ["deess", "deessTh", "threshold", " dB"], ["limiter", "limCeil", "ceiling", " dB"], ["chorus", "choMix", "mix", " %"], ["chorus", "choRate", "rate", " Hz", 10], ["chorus", "choDepth", "depth", " ms"], ["widen", "widAmt", "amount", " %"]]) {
    const el = $(id), out = $(id + "V"), show = () => { out.textContent = `${per === 1 ? el.value : (el.value / per).toFixed(1)}${unit}`; fxOpts[k][key] = Number(el.value); };
    el.oninput = show;
    // Letting go of the slider rebuilds the tracks that use that effect, so the mix follows without another tap.
    el.onchange = async () => {
      show();
      const todo = layers.filter((l) => l.fx?.includes(k));
      if (!todo.length) return;
      const { renderChain } = await import("./effects.js");
      for (const l of todo) l.samples = renderChain(l.src ?? l.samples, l.fx, rate, fxOpts);
      renderLayers();
    };
  }
  const FX_LABELS = [["lowCut", "fxLowCut", "Low cut (rumble)"], ["highCut", "fxHighCut", "High cut (hiss)"], ["bass", "fxBass", "More bass"], ["treble", "fxTreble", "More treble"], ["voice", "fxVoice", "Clearer voice"], ["compress", "fxCompress", "Even out the volume"], ["reverb", "fxReverb", "Room (reverb)"], ["gate", "fxGate", "Noise gate (quiet the hiss)"], ["deess", "fxDeess", "Soften harsh S sounds"], ["limiter", "fxLimiter", "Limiter (no peak over -1 dB)"], ["chorus", "fxChorus", "Chorus (thicker sound)"], ["widen", "fxWiden", "Wider stereo"]];
  /** Menu of effects for one track: a tap switches an effect on or off, then the track's sound is rebuilt from its original. */
  async function trackFxMenu(l, anchor) {
    const [am, { renderChain }] = await Promise.all([import("./add-media.js"), import("./effects.js")]);
    am.setHebrew(he);
    am.openMenu(anchor, TT("trackFx", "Effects for this track"), FX_LABELS.map(([id, key, en]) => ({
      icon: l.fx?.includes(id) ? "✓" : "·",
      label: TT(key, en),
      run: () => {
        l.src ??= l.samples;
        l.fx = l.fx?.includes(id) ? l.fx.filter((x) => x !== id) : [...(l.fx ?? []), id];
        l.samples = renderChain(l.src, l.fx, rate, fxOpts);
        renderLayers();
      },
    })));
  }
  let autoView = null; // automation-view.js, loaded the first time a lane's automation is opened
  /** The tracks' lanes under the wave, in the wave's own scale: drag a bar to move it, mute, merge or remove it. */
  function renderLayers() {
    const box = $("layers");
    if (!box) return;
    box.hidden = !layers.length;
    busUpdate();
    box.replaceChildren(...layers.map((l, k) => {
      const row = document.createElement("div");
      row.className = `layer${l.muted ? " muted" : ""}${l.solo ? " solo" : ""}`;
      const bar = document.createElement("div");
      bar.className = "layer-bar";
      bar.textContent = `☰ ${he ? HE.trackN(k + 2) : `Track ${k + 2}`} · ${l.name}`;
      bar.title = TT("dragT", "Drag: when it starts");
      bar.style.left = `${(l.at - view.start) / view.perPx}px`;
      bar.style.width = `${Math.max(6, l.samples[0].length / view.perPx)}px`;
      bar.onpointerdown = (e) => {
        bar.setPointerCapture(e.pointerId);
        const x0 = e.clientX, a0 = l.at;
        bar.onpointermove = (ev) => { l.at = Math.max(0, Math.round(a0 + (ev.clientX - x0) * view.perPx)); bar.style.left = `${(l.at - view.start) / view.perPx}px`; };
        bar.onpointerup = () => { bar.onpointermove = null; };
      };
      const tools = document.createElement("span");
      tools.className = "layer-tools";
      const wrap = document.createElement("div");
      wrap.className = "layer-wrap";
      const b = (txt, title, fn) => { const x = document.createElement("button"); x.textContent = txt; x.title = title; x.setAttribute("aria-label", title); x.onclick = fn; return x; };
      // Its volume (0–150 %), as Audacity's track gain.
      const vol = document.createElement("input");
      vol.type = "range"; vol.min = "0"; vol.max = "150"; vol.value = String(Math.round((l.gain ?? 1) * 100));
      vol.className = "layer-vol";
      vol.title = `${TT("trackVol", "Volume")} ${vol.value}%`;
      vol.setAttribute("aria-label", TT("trackVol", "Volume"));
      vol.oninput = () => { l.gain = Number(vol.value) / 100; vol.title = `${TT("trackVol", "Volume")} ${vol.value}%`; busUpdate(); };
      vol.onpointerdown = (e) => e.stopPropagation();
      // Its place between left and right (-100 … 100), as a balance knob; double-tap puts it back in the middle.
      const pan = document.createElement("input");
      pan.type = "range"; pan.min = "-100"; pan.max = "100"; pan.value = String(Math.round((l.pan ?? 0) * 100));
      pan.className = "layer-pan";
      const panTitle = () => `${TT("trackPan", "Pan")} ${pan.value}`;
      pan.title = panTitle();
      pan.setAttribute("aria-label", TT("trackPan", "Pan"));
      pan.oninput = () => { l.pan = Number(pan.value) / 100; pan.title = panTitle(); busUpdate(); };
      pan.ondblclick = () => { pan.value = "0"; pan.oninput(); };
      pan.onpointerdown = (e) => e.stopPropagation();
      // Effects on this track only (effects.js, on a copy of its sound; ✓ = on): the menu shows the same names as the Effects list.
      const fxBtn = b("fx", TT("trackFx", "Effects for this track"), () => void trackFxMenu(l, fxBtn));
      fxBtn.classList.toggle("on", !!l.fx?.length);
      // Automation (automation.js, mixer.js): volume and balance drawn as points over time, in a panel under the lane.
      const autoBtn = b("∿", TT("autoT", "Automation: draw volume or pan over time"), () => {
        l.autoOpen = !l.autoOpen;
        if (l.autoOpen && !autoView) void import("./automation-view.js").then((m) => { autoView = m; renderLayers(); });
        renderLayers();
      });
      autoBtn.classList.toggle("on", !!l.autoOpen || !!l.auto);
      autoBtn.setAttribute("aria-pressed", String(!!l.autoOpen));
      tools.append(
        vol,
        pan,
        autoBtn,
        fxBtn,
        Object.assign(b("S", l.solo ? TT("unsolo", "Stop solo") : TT("solo", "Solo"), () => { l.solo = !l.solo; renderLayers(); }), { className: "solo-b" }),
        b(l.muted ? "🔇" : "🔊", l.muted ? TT("unmute", "Unmute") : TT("mute", "Mute"), () => { l.muted = !l.muted; renderLayers(); }),
        b("⤓", TT("mergeT", "Merge into the sound"), () => { putAt(window.KMixer.mixRange(chans.map(() => new Float32Array(l.samples[0].length)), [{ ...l, at: 0, muted: false, solo: false }], 0, l.samples[0].length), Math.min(l.at, length()), true); layers = layers.filter((x) => x !== l); after(); }),
        b("✕", TT("removeT", "Remove the track"), () => { layers = layers.filter((x) => x !== l); after(); }),
      );
      // The track's own level as a thin strip along the lane's foot (filled by busUpdate; red when it passes full scale).
      const lvl = document.createElement("div");
      lvl.className = "layer-meter";
      lvl.setAttribute("role", "meter");
      lvl.setAttribute("aria-label", TT("trackLevel", "Track level"));
      row.append(bar, tools, lvl);
      wrap.append(row);
      if (l.autoOpen && autoView) {
        const panel = document.createElement("div");
        autoView.mountAutomation(panel, { track: () => l, view: () => view, set: (a) => { if (a) l.auto = a; else delete l.auto; }, changed: busUpdate, rate: () => rate, he, L: (a, e) => (he ? a : e) });
        wrap.append(panel);
      }
      return wrap;
    }));
  }
  // ---------- master bus: the mix's volume and its loudest point (mixer.js meterMix), shown under the tracks ----------
  /** A loudness for the readout: one decimal with a real minus sign. */
  const fmtLufs = (x) => `${x < 0 ? "−" : x > 0 ? "+" : ""}${Math.abs(x).toFixed(1)}`;
  /**
   * One tap to a streaming loudness (-14 LUFS for most services, -16 for podcasts): finds the master volume that gets the
   * mix there (loudness.js fitToLufs, which measures the real mix, limiter included). If that would clip it turns the
   * -1 dB limiter on and finds the volume again; if it cannot get there (the volume cap, or the limiter holding it back)
   * it says how close it came.
   */
  function fitLoudness(target) {
    $("busLufs").textContent = T("fitBusy", "Measuring…");
    setTimeout(() => {
      const K = window.KLoudness, M = window.KMixer;
      const at = (m) => { const lm = K.createMeter(rate, chans.length); M.meterMix(chans, layers, m, -1, limitSet(), lm.push); return lm.result().lufs; };
      let r = K.fitToLufs(at, target, master, { maxMaster: 4 }), turnedOn = false;
      if (!limitOn && M.meterMix(chans, layers, r.master, -1, null).over > 0) {
        limitOn = turnedOn = true; $("busLim").checked = true;
        r = K.fitToLufs(at, target, r.master, { maxMaster: 4 });
      }
      master = r.master; liveMix = null; busUpdate();
      const t = fmtLufs(target);
      msg(r.reached || r.lufs === null ? (he ? HE.fitDone(t, turnedOn) : `Set to ${t} LUFS${turnedOn ? " (limiter turned on)" : ""}`) : he ? HE.fitShort(fmtLufs(r.lufs)) : `Closest it can get: ${fmtLufs(r.lufs)} LUFS`, !r.reached && r.lufs !== null);
    }, 20);
  }
  $("busFit14").onclick = () => fitLoudness(-14);
  $("busFit16").onclick = () => fitLoudness(-16);
  /** Shows the bus when there are tracks, and reads the meter a moment after the last change (a long sound takes a moment). */
  function busUpdate() {
    const bus = $("bus");
    if (!bus) return;
    bus.hidden = !layers.length;
    $("busVol").value = String(Math.round(master * 100));
    $("busVal").textContent = `${Math.round(master * 100)}%`;
    $("busLimT").textContent = he ? HE.busLimDb(ceilingDb.toFixed(1)) : `Limiter ${ceilingDb.toFixed(1)} dB`;
    $("busLufs").title = T("lufsHint", "Perceived loudness (LUFS), as streaming services measure it");
    clearTimeout(busTimer);
    if (!layers.length) return;
    $("busMeter").textContent = "…";
    busTimer = setTimeout(() => {
      const lm = window.KLoudness.createMeter(rate, chans.length);
      const m = window.KMixer.meterMix(chans, layers, master, -1, limitSet(), lm.push), clip = m.over > 0;
      busFit = m.fit;
      const lufs = lm.result().lufs;
      $("busLufs").textContent = lufs === null ? "" : he ? HE.loudness(fmtLufs(lufs)) : `${fmtLufs(lufs)} LUFS`;
      $("busFit14").hidden = $("busFit16").hidden = lufs === null;
      showTrackMeters();
      const db = (x) => (x <= -119 ? "−∞" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x).toFixed(1)}`);
      $("busMeter").textContent = he ? HE.busMeter(db(m.peakDb), db(m.rmsDb), clip) : `Peak ${db(m.peakDb)} dB · average ${db(m.rmsDb)} dB${clip ? " · clips" : ""}`;
      $("busMeter").classList.toggle("clip", clip);
      $("busFit").hidden = !clip;
    }, 350);
  }
  /** Paints each lane's level strip from mixer.js meterTracks (read with the bus meter, a moment after the last change). */
  function showTrackMeters() {
    const lanes = $("layers")?.children;
    if (!lanes) return;
    window.KMixer.meterTracks(chans, layers, master, limitSet()).forEach((r, k) => {
      const el = lanes[k]?.querySelector(".layer-meter");
      if (!el) return;
      el.style.width = `${Math.round(r.fill * 100)}%`;
      el.classList.toggle("hot", r.hot);
      el.dataset.db = r.active ? `${r.peakDb <= -119 ? "−∞" : r.peakDb.toFixed(1)} dB` : "";
      el.title = r.active ? `${TT("trackLevel", "Track level")}: ${el.dataset.db}` : "";
      el.setAttribute("aria-valuenow", String(Math.round(r.peakDb)));
    });
  }
  /** While playing: each lane's strip follows the stretch just heard (mixer.js trackLevelsAt), falling like the bus meter. */
  function liveTrackMeters() {
    const K = window.KMixer, lanes = $("layers")?.children, p = playing, now = Date.now();
    if (!lanes || !p || !layers.length || now - p.at < 50) return;
    const from = Math.max(p.pos, head - Math.round(rate / 5)), dt = (now - p.at) / 1000;
    if (head <= from) return;
    const peaks = K.trackLevelsAt(chans, p.tracks, from, head, p.master, p.limit);
    p.pos = head; p.at = now;
    p.tracks.forEach((t, i) => {
      const db = K.meterFall(p.db.get(t.id) ?? -120, K.toDb(peaks[i]), dt);
      p.db.set(t.id, db);
      const el = lanes[layers.findIndex((l) => l.id === t.id)]?.querySelector(".layer-meter");
      if (!el) return;
      el.style.width = `${Math.round(K.meterFill(db) * 100)}%`;
      el.classList.toggle("hot", peaks[i] > 1);
      el.setAttribute("aria-valuenow", String(Math.round(Math.max(-60, db))));
    });
  }
  // The live meter under play: the bar rises with the peak and falls at 20 dB a second (mixer.js meterFall).
  let liveDb = -120, liveAt = 0;
  /** Shows the level just played (`peak`, linear) and how far the limiter turned the mix down (`grDb`, 0 or below); `reset` empties the bar. */
  function liveLevel(peak, grDb, reset) {
    const K = window.KMixer, now = Date.now(), el = $("busLive");
    liveDb = reset ? -120 : K.meterFall(liveDb, K.toDb(peak), (now - liveAt) / 1000);
    liveAt = now;
    $("busLiveBar").style.width = `${Math.round(K.meterFill(liveDb) * 100)}%`;
    el.classList.toggle("hot", peak > 1);
    el.setAttribute("aria-valuenow", String(Math.round(Math.max(-60, liveDb))));
    const gr = $("busGr");
    gr.hidden = reset || !limitOn || grDb > -0.1;
    if (!gr.hidden) gr.textContent = he ? HE.busGr(Math.abs(grDb).toFixed(1)) : `Limiter −${Math.abs(grDb).toFixed(1)} dB`;
  }
  $("busAuto").title = TT("busAutoT", "Master effects (ceiling, release, width, chorus) and automation of the whole mix");
  let busPanel = null; // bus-panel.js, loaded the first time the "∿" button on the Mix row is pressed
  $("busAuto").onclick = () => {
    const host = $("busPanel"), open = host.hidden;
    host.hidden = !open;
    $("busAuto").setAttribute("aria-pressed", String(open));
    if (!open || busPanel) return;
    void Promise.all([import("./bus-panel.js"), import("./automation-view.js")]).then(([bp, av]) => {
      busPanel = bp.mountBusPanel(host, {
        get: () => ({ ceilingDb, releaseMs, width: busWidth, chorus: busChorus }),
        set: (p) => {
          if (p.ceilingDb !== undefined) { ceilingDb = p.ceilingDb; limitOn = true; $("busLim").checked = true; }
          if (p.releaseMs !== undefined) { releaseMs = p.releaseMs; limitOn = true; $("busLim").checked = true; }
          if (p.width !== undefined) busWidth = p.width;
          if (p.chorus !== undefined) busChorus = p.chorus;
          liveMix = null; busUpdate();
        },
        lane: busLane, setAuto: (a) => { busLane.auto = a; }, length: () => window.KMixer.mixLength(chans, layers),
        view: () => view, rate: () => rate, changed: () => { liveMix = null; busUpdate(); }, mountAutomation: av.mountAutomation, he, L: (a, e) => (he ? a : e),
      });
    });
  };
  $("busLim").onchange = () => { limitOn = $("busLim").checked; liveMix = null; busUpdate(); };
  $("busVol").oninput = () => { master = +$("busVol").value / 100; liveMix = null; busUpdate(); };
  $("busFit").onclick = () => { master = Math.max(0, Math.min(1.5, busFit)); liveMix = null; busUpdate(); };
  // Open… / Ctrl+O replace the sound with the file; a drop on an empty editor opens it, on a sound adds it at the playhead.
  let openFile = null; // open-file.js, once loaded
  void import("./open-file.js").then((of) => { openFile = of; of.setHebrew(he); of.wireOpen({
    editor: "sound-editor",
    kinds: ["audio"],
    target: $("wrap"),
    openBtn: $("openBtn"),
    recentBtn: $("recentBtn"),
    saveBtn: $("saveAsBtn"),
    hasWork: () => length() > 0,
    dropHint: () => T("openHint", "WAV, MP3, OGG, FLAC or M4A"),
    say: (text, error) => msg(text, error),
    onOpen: async (files, ctx) => {
      busy(T("loading", "Loading the sound…"));
      try { await loadSound(files[0].name, await ctx.read(files[0])); } finally { busy(""); }
    },
    onDrop: async (files, ctx) => {
      busy(T("loading", "Loading the sound…"));
      try { await addBytes(files[0].name, await ctx.read(files[0]), $("addBtn")); } finally { busy(""); }
    },
    onSave: async () => { if (length()) await of.saveAs(wav(), `${base()}.wav`); },
  }); });

  // ---------- open ----------
  let busyCount = 0;
  function busy(text) { busyCount = Math.max(0, busyCount + (text ? 1 : -1)); $("busy").hidden = busyCount <= 0; if (text) $("busyText").textContent = text; }
  let msgTimer;
  function msg(text, error) { const m = $("msg"); m.textContent = text; m.className = `status show${error ? " error" : ""}`; clearTimeout(msgTimer); msgTimer = setTimeout(() => (m.className = "status"), error ? 6000 : 3500); }
  /**
   * Puts a sound's bytes in the editor in place of what is there (the editor's own start, and Open).
   *
   * @param fileName - Its name.
   * @param bytes - The file's bytes (any format the browser decodes).
   */
  async function loadSound(fileName, bytes) {
    ctx ??= new AudioContext();
    let audio;
    try { audio = await ctx.decodeAudioData(bytes.slice(0)); } catch { throw new Error(T("cantDecode", "This sound could not be read (is the file damaged?)")); }
    name = fileName;
    $("name").textContent = fileName;
    rate = audio.sampleRate;
    chans = Array.from({ length: Math.min(2, audio.numberOfChannels) }, (_, i) => audio.getChannelData(i).slice());
    sel = null;
    undoStack.length = redoStack.length = 0;
    $("empty").hidden = true;
    firstLength = length();
    fitZoom();
    after();
  }
  async function open() {
    busy(T("loading", "Loading the sound…"));
    try {
      const input = await kesher.call("editor.input");
      if (!input?.bytes) { $("empty").textContent = T("emptyRec", "Open a sound from a chat, or press ● Record and hum or whistle."); return; }
      await loadSound(input.name, input.bytes);
      if (input.returnVideo) { $("toVideo").hidden = false; $("toChat").classList.remove("primary"); msg(T("fromVideo", "The video's sound. When you are done: \"Back to the video\".")); }
      fitZoom();
    } catch (e) { msg(e.message || "The sound could not be read.", true); } finally { busy(""); }
  }

  // ---------- buttons and keys ----------
  /**
   * The selection played k times as fast: with "keep the pitch", Audacity's Change Tempo (tempo.js); without, its Change
   * Speed (higher and shorter, like a faster tape: its samples read at k steps). The words after it move with the sound.
   *
   * @param k - 0.5 to 2.
   */
  async function changeSpeed(k) {
    if (!need()) return;
    remember();
    const [a, b] = sel;
    // "Keep the pitch" (on unless unticked): the voice stays itself, only faster or slower (tempo.js, WSOLA).
    const kept = $("keepPitch").checked ? (await import("./tempo.js")).stretch(chans.map((c) => c.subarray(a, b)), k, rate) : null;
    const n = kept ? kept[0].length : Math.max(1, Math.round((b - a) / k));
    chans = chans.map((c, ch) => {
      if (kept) { const out = new Float32Array(c.length - (b - a) + n); out.set(c.subarray(0, a)); out.set(kept[ch], a); out.set(c.subarray(b), a + n); return out; }
      const out = new Float32Array(c.length - (b - a) + n);
      out.set(c.subarray(0, a));
      for (let i = 0; i < n; i++) {
        const x = a + i * k, j = Math.floor(x), f = x - j;
        out[a + i] = c[Math.min(j, b - 1)] * (1 - f) + c[Math.min(j + 1, b - 1)] * f;
      }
      out.set(c.subarray(b), a + n);
      return out;
    });
    const sa = secs(a), sb = secs(b), d = secs(b - a) - secs(n);
    parts = parts.flatMap((p) => (p.end <= sa ? [p] : p.start >= sb ? [{ ...p, start: p.start - d, end: p.end - d }] : [{ ...p, start: sa + (Math.max(p.start, sa) - sa) / k, end: sa + (Math.min(p.end, sb) - sa) / k }]));
    sel = [a, a + n];
    after();
  }
  /** An effect from effects.js (equaliser, compressor, room) on the selection, one undo step; the menu returns to "Choose…". */
  async function changeEffect(name) {
    if (!name || !need()) return;
    const { applyEffect } = await import("./effects.js");
    remember();
    applyEffect(name, chans, sel[0], sel[1], rate, fxOpts);
    after();
  }
  /** Draws spectrum bars (dB, 0 = loudest) and the 100 / 1k / 10k marks on the dialog's canvas. */
  function drawSpectrum(r) {
    const cv = $("spectrumCanvas"), g = cv.getContext("2d"), w = cv.width, h = cv.height, s = window.getComputedStyle(document.body);
    g.clearRect(0, 0, w, h);
    const bw = w / r.db.length;
    g.fillStyle = s.getPropertyValue("--accent").trim() || "#4a9eff";
    r.db.forEach((v, i) => { const bh = Math.max(1, ((v + 100) / 100) * (h - 14)); g.fillRect(i * bw + 1, h - 14 - bh, Math.max(1, bw - 2), bh); });
    g.fillStyle = s.getPropertyValue("--muted").trim() || "#999"; g.font = "10px sans-serif";
    [100, 1000, 10000].forEach((f) => { const i = r.freqs.findIndex((x) => x >= f); if (i >= 0) g.fillText(f >= 1000 ? f / 1000 + "k" : String(f), Math.min(w - 22, i * bw), h - 3); });
  }
  let liveBars = null, liveMix = null, spectrumMod = null;
  /** While the spectrum dialog is open and the sound plays, redraws it from the window at the playhead (called every frame by follow()). */
  function liveSpectrum() {
    const dlg = $("spectrumDialog");
    if (!spectrumMod || !dlg.open || !src) return;
    liveMix ??= window.KMixer.mixTracks(chans, layers, master)[0];
    const r = spectrumMod.frameSpectrum(liveMix, head, rate, 48);
    if (!r) return;
    liveBars = spectrumMod.smoothBars(liveBars, r.db);
    drawSpectrum({ db: liveBars, freqs: r.freqs });
    $("spectrumInfo").textContent = T("spectrumLive", "Live, while it plays") + " · " + T("spectrumDb", "0 dB = loudest; log frequency axis");
  }
  /** Draws the spectrum (spectrum.js) of the selection, or of the whole sound, as bars in a dialog; the first channel is read. While playing it goes on live. */
  async function showSpectrum() {
    if (!length()) { msg(T("needSound", "Open a sound first"), true); return; }
    spectrumMod ??= await import("./spectrum.js");
    const [a, b] = sel || [0, length()];
    const r = spectrumMod.spectrum(chans[0], a, b, rate, 48);
    if (!r) return;
    liveBars = null; liveMix = null;
    $("spectrumDialog").showModal();
    drawSpectrum(r);
    showLoudness(a, b);
    $("spectrumInfo").textContent = (sel ? T("spectrumSel", "The selection") : T("spectrumAll", "The whole sound")) + " · " + T("spectrumDb", "0 dB = loudest; log frequency axis");
  }
  /** The stretch's loudness (LUFS) and true peak under the spectrum: the readout of a sound that has no tracks, and so no Mix row. */
  function showLoudness(a, b) {
    const el = $("spectrumLoud"), part = chans.map((c) => c.subarray(a, b));
    el.textContent = T("fitBusy", "Measuring…");
    // A frame later, so the dialog is on screen before a long sound is read.
    setTimeout(() => {
      const K = window.KLoudness, lufs = K.measure(part, rate), tp = K.truePeak(part);
      const loud = lufs === null ? T("loudNone", "Too short or quiet to measure loudness") : he ? HE.loudness(fmtLufs(lufs)) : `${fmtLufs(lufs)} LUFS`;
      el.textContent = tp === null ? loud : `${loud} · ${he ? HE.truePeak(fmtLufs(tp)) : `true peak ${fmtLufs(tp)} dBTP`}`;
    }, 30);
  }
  $("spectrumPlay").onclick = () => { liveBars = null; play(); };
  $("spectrumBtn").onclick = () => void showSpectrum();
  $("fx").onchange = () => { const n = $("fx").value; $("fx").value = ""; void changeEffect(n); };
  $("speed").onchange = () => { const k = Number($("speed").value); $("speed").value = "1"; if (k !== 1) void changeSpeed(k); };
  Object.keys(ops).forEach((k) => ($(k).onclick = ops[k]));
  $("undo").onclick = undo; $("redo").onclick = redo; $("play").onclick = play;
  $("normalizeHeadroom").onclick = ops.normalizeHeadroom;
  $("dcRemove").onclick = ops.dcRemove;
  $("trimZeroCross").onclick = ops.trimZeroCross;
  $("makeLoop").onclick = ops.makeLoop;
  $("zoomIn").onclick = () => zoomBy(1.5); $("zoomOut").onclick = () => zoomBy(1 / 1.5);
  document.querySelectorAll(".phonebar [data-do]").forEach((b) => (b.onclick = () => (b.dataset.do === "play" ? play() : b.dataset.do === "add" ? addMenu(b) : b.dataset.do === "words" ? $("app").classList.toggle("sheet") : b.dataset.do === "inst" ? $("toInst").click() : ops[b.dataset.do]())));
  const KEYS = [["Space", "kPlay", "Play / pause (the selection, if any)"], ["Delete", "kCut", "Delete the selection"], ["Ctrl+A", "kAll", "Select all"], ["Esc", "kEsc", "Let go of the selection"], ["Ctrl+Z / Ctrl+Y", "kUndo", "Undo / redo"], ["+ / −", "kZoom", "Zoom"], ["← / →", "kMove", "The playhead a second back / on"], ["Home / End", "kHomeEnd", "The start / the end"], ["R", "rec", "Record"]];
  function showKeys() {
    $("keysTable").replaceChildren(...KEYS.map(([k, key, en]) => { const tr = document.createElement("tr"); const a = document.createElement("td"); const kbd = document.createElement("kbd"); kbd.textContent = k; a.append(kbd); const b = document.createElement("td"); b.textContent = T(key, en); tr.append(a, b); return tr; }));
    $("keysDialog").showModal();
  }
  $("keysBtn").onclick = showKeys;
  addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, textarea, dialog")) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if ((e.ctrlKey || e.metaKey) && k === "y") { e.preventDefault(); return redo(); }
    if ((e.ctrlKey || e.metaKey) && k === "a") { e.preventDefault(); sel = length() ? [0, length()] : null; return draw(); }
    if (e.ctrlKey || e.metaKey) return;
    const map = { " ": play, delete: ops.cut, backspace: ops.cut, escape: () => { sel = null; draw(); }, "+": () => zoomBy(1.5), "=": () => zoomBy(1.5), "-": () => zoomBy(1 / 1.5), arrowleft: () => { head = Math.max(0, head - rate); draw(); }, arrowright: () => { head = Math.min(length(), head + rate); draw(); }, home: () => { head = 0; draw(); }, end: () => { head = length(); draw(); }, "?": showKeys, r: record };
    if (map[k]) { e.preventDefault(); map[k](); }
  });
  new ResizeObserver(() => draw()).observe(wrap);
  kesher.call("info").then((i) => {
    he = i.locale === "he";
    openFile?.setHebrew(he);
    if (he) { document.documentElement.dir = "rtl"; $("busLive").setAttribute("aria-label", HE.liveLevel); $("gateTh").setAttribute("aria-label", HE.gateAria); $("deessTh").setAttribute("aria-label", HE.deessAria); $("limCeil").setAttribute("aria-label", HE.limCeilAria); $("choMix").setAttribute("aria-label", HE.choMixAria); $("choRate").setAttribute("aria-label", HE.choRateAria); $("choDepth").setAttribute("aria-label", HE.choDepthAria); $("widAmt").setAttribute("aria-label", HE.widAmtAria); document.querySelectorAll("[data-t]").forEach((el) => (el.textContent = T(el.dataset.t, el.textContent))); $("fxBox").title = T("fxHint", "Equaliser, compressor and room on the selection"); $("toNotes").title = T("toNotesHint", "Hum or whistle to notes on a synth track (an AI model on this device, loaded when you first press it)"); $("spectrumBtn").title = T("spectrumHint", "How loud each pitch is in the selection (or the whole sound)"); $("speedBox").title = T("speedHint", "Faster or slower; without \"keep pitch\" also higher or lower"); }
    draw();
  }).catch(() => undefined);
  open();
})();
