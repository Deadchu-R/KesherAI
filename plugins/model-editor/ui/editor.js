// KesherAI's 3D editor, stage 1 (docs/RESEARCH_LOG.md → "The 3D editor's screen"): the chat's model in three.js, its
// parts as a list, each part's material, measurements, light setups, versions, and a GLB back to the chat. A plugin page
// with no build step (three.js is vendored in ui/vendor/three/); it talks to KesherAI only through window.kesher.
/* global window, document, Image, addEventListener, requestAnimationFrame, setTimeout, clearTimeout, ResizeObserver, FileReader, Blob, URL, setInterval, atob, confirm, TextDecoder, File, MediaRecorder, performance, setInterval, clearInterval , ImageData */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { FBXLoader } from "three/addons/loaders/FBXLoader.js";
import { OBJLoader } from "three/addons/loaders/OBJLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { SimplifyModifier } from "three/addons/modifiers/SimplifyModifier.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { brushBox, classifyActor, levelFrame, unrealToThree } from "./unreal-frame.js";
import { openMenu, pickDevice, pickMedia, setHebrew, takeMedia, uploadMedia } from "./add-media.js";
import { kindOfName, saveAs, setHebrew as setOpenHebrew, wireOpen } from "./open-file.js";
import { applyImportOptions, guessUnit, importModel, NEEDS_OPTIONS } from "./import-model.js";
import { dataUrlBlob } from "./data-url.js";
import { localGltfLoader } from "./local-gltf.js";
import * as matGraph from "./material-graph.js";
import { axisFlags, lockFromKey, tapAxis } from "./axis-lock.js";
import { BooleanError, booleanMeshes, loadBoolean } from "./boolean-op.js";
import { addSkinToGlb, boneBranch, bonePoses, cleanBones, mirrorBones, poseSkin, removeBoneKeepChildren, setBoneParent, skinSummary, skinWeights } from "./skin.js";
import { cleanMode, cleanPickMode, isAtOrigin, nearestVertex, originFromWords, originPoint, recentre, tapMarks } from "./origin.js";
import { LONG_PRESS_MS, CURSOR_KEY, cleanCursor, cursorFromJson, cursorToJson, longPress, placeAt, resetCursor, selectionCenter, snapToVertex } from "./cursor3d.js";
import { relaxUV, seamsByAngle, unwrapBySeams } from "./uv-unwrap.js";
import { SEAMS_EXTRA, packSeams, tapSeamPath, unpackSeams } from "./seam-store.js";
import { AXES as UV_AXES, MODES as UV_MODES, UvError, checkerPixels, packUV, projectUV, uvFromWords, uvStats } from "./uv-project.js";
import { drawUv } from "./uv-view.js";
import { CollisionError, collisionFromWords, collisionName, collisionShape, shapeMesh } from "./collision.js";
import { LodError, decimate, lodFromWords } from "./lod.js";
import { SolidifyError, solidify } from "./solidify.js";
import { CleanError, analyze as analyzeMesh, cleanMesh, fillHoles, flipWinding, removeLoose, meshSize, opFromWords as cleanFromWords, orientNormals, recalcNormals } from "./mesh-clean.js";
import { canParent, depthOf, dropParent, dropZone, parentOptions, reexpressKeys } from "./rig.js";
import { advance, animationChatMessages, autoKey, curveGraph, easePath, eulerToQuat, clipDuration, neighbourKey, parseAnimationReply, removeKey, restoreKeys, sampleKeys, setEase, setKey, timeLabel } from "./animation.js";
import { SubdivideError, maxLevels, creasePairs, weld, subdivide } from "./subdivide.js";
import { blend, stamp } from "./soft-brush.js";
import { BevelError, CONTOURS, bevel, bevelFromWords, contourAt, edgeKey, cleanBevelPlan, edgeAt, edgeLines, sharpEdges, toggleEdge, widthFor } from "./bevel.js";
import { AXES, LIMITS, addModifier, modifierChatMessages, moveModifier, parseModifierReply, planStack, removeModifier, restoreStack, subdivStep, toggleModifier, updateModifier } from "./modifier-stack.js";

const $ = (id) => document.getElementById(id);
const kesher = window.kesher;
const HE = {
  boneChild: "+ עצם בת", boneMirror: "⇋ שיקוף עצמות", boneMirrored: (n) => `נוספו ${n} עצמות מושקפות`, boneMirrorNone: "אין מה לשקף: העצמות על הציר או כבר משוקפות", boneParentL: "עצם אב", boneGrabL: "הגרירה מזיזה", boneNoParent: "ללא אב", boneGrabWhole: "כל העצם", boneGrabHead: "ראש העצם", boneGrabTail: "קצה העצם", boneLoop: "אי אפשר: העצם היא אב של עצמה", boneNeedBone: "בחר עצם קודם",
  editIn: "✎ ערוך ב…", editInT: "פותח את העורך השני; \"חזרה ל…\" שם מחזירה אותך", editTex: "ערוך טקסטורה בעורך התמונות", editTexHint: "החלק שנבחר, וחוזר לחומר שלו",
  matB: "◇ גרף חומר", graphS: "גרף", addB: "＋ הוסף", addS: "הוסף", addAt: "נכנס למרכז התצוגה, נבחר", fromDevice: "מהמחשב / מהטלפון", fromChat: "מהקבצים של הצ׳אט", fromBank: "מבנק היצירות", fromProject: "מפרויקט משחק", dragToo: "גם גרירה", aCube: "קובייה", aSphere: "כדור", aCylinder: "גליל", aCone: "חרוט", aPlane: "מישור", aTorus: "טבעת", aLight: "אור", aCamera: "מצלמה", aRef: "תמונת רפרנס", aRefHint: "מאחורי המודל, לא נשמרת", aWords: "מודל ממילים, צורה בלבד", aWordsHint: "Hunyuan3D 2, מהיר יותר", aWordsColour: "מודל ממילים, עם צבעים", aWordsColourHint: "TRELLIS.2, במחשב שלך", aFromPic: "מודל מתמונה, עם צבעים", aFromPicHint: "חפץ אחד בתמונה", wordsPainting: "בונה וצובע את המודל… (כמה דקות, במחשב שלך)", added: (n) => `נוסף: ${n}`, notModel: "אפשר להוסיף כאן מודל (GLB, GLTF, FBX, OBJ) או תמונה", wordsDrawing: "מצייר את החפץ… (דקה-שתיים)", wordsModelling: "הופך את התמונה למודל… (כמה דקות, במחשב שלך)", wordsDownload: "מודל התלת-ממד עוד לא במחשב הזה. להוריד אותו עכשיו?", wordsPicKept: "התמונה בקבצי הצ׳אט; אפשר ליצור ממנה מודל אחר כך", wordsDownloading: "מודל התלת-ממד יורד (בעיגול ההורדות); נסה שוב כשיסתיים. התמונה בקבצי הצ׳אט.", needChat: "פתח את עורך התלת-ממד מצ׳אט כדי ליצור כאן מודל", wordsAsk: "מה לבנות? (למשל: כיסא עץ עתיק)", wordsSent: "ביקשתי מהצ׳אט. כשהמודל מוכן (כמה דקות), הוסף אותו מ״מהקבצים של הצ׳אט״.", scene: "סצנה",
  export: "ייצוא GLB", toChat: "שלח לצ'אט", empty: "פתח מודל מצ'אט: \"עריכה בעורך התלת ממד\" בתצוגה שלו.", partsH: "חלקים", noPart: "בחר חלק",
  levelNoModels: "ברמה הזו יש רק אורות והגדרות — אין דגמים", frameAllB: "מסגר הכול (A)",
  color: "צבע", rough: "חספוס", metal: "מתכתיות", hide: "הסתר", show: "הצג", frameBtn: "מסגר (F)", isoBtn: "בודד (/)", kShot: "תמונה של התצוגה", follow: "לעקוב אחרי", unfollow: "להפסיק לעקוב", paintAsk: "איך הוא צריך להיראות? (עץ אלון ישן עם פליז, קטיפה אדומה שחוקה…)", painting: "צובע אותו מארבעה צדדים… (כמה דקות, במחשב שלך)", paintDownload: "לצביעה צריך את Stable Diffusion 1.5 ו-ControlNet עומק, שעוד לא במחשב הזה. להוריד אותם עכשיו?", painted: "העותק הצבוע לצד המקור (אפשר להסתיר כל אחד ב-👁)", noRecord: "הדפדפן הזה לא יכול להקליט את התצוגה", turning: "מקליט סיבוב סביב המודל…", turnH: "סרטון סיבוב, לצ׳אט", sec: "שנ׳", turnView: "בגודל התצוגה", turnSaved: "סרטון הסיבוב נשמר בקבצי הצ׳אט (ובבנק)", shotSaved: "התמונה נשמרה בקבצי הצ׳אט (ובבנק)", kIso: "רק החלק הנבחר (שוב: הכל)", soon: "בקרוב: לסמן חלק ו\"מה לעשות כאן?\" עם מודלי התלת ממד.",
  keep: "＋ שמור גרסה", lStudio: "סטודיו", lSun: "שמש", lEvening: "ערב", paintS: "חומר", frameS: "מסגור", undoS: "ביטול", keepS: "גרסה",
  toChatH: "שליחה לצ'אט", toChatMsg: "הודעה איתו (לא חובה)", cancel: "ביטול", send: "שלח", keysH: "קיצורים (כמו ב-Blender)", close: "סגור",
  loading: "טוען את המודל…", sending: "שולח…", tris: "משולשים", parts: "חלקים", size: "גודל", version: "גרסה", unnamed: "חלק",
  sceneH: "מבנה הסצנה", cMove: "מיקום", cRotate: "סיבוב°", cScale: "גודל", dup: "שכפל", del: "מחק", vFront: "חזית", vRight: "ימין", vTop: "עליון", vPersp: "פרספקטיבה",
  kMove: "הזזה / סיבוב / שינוי גודל", kAxis: "נעילה לציר (אחרי מקש הכלי)", kDup: "שכפול", kDel: "מחיקה", kViews: "חזית / ימין / עליון", kShade: "תיל / מוצק / חומר", kSnap: "הצמדה", kEsc: "ביטול בחירה",
  texH: "טקסטורה", toUnity: "שמור ל-Unity", standInUnity: "תחליף של סצנת Unity: מזיזים, ואז \"שמור ל-Unity\"; Unity מכניס את זה כשהסצנה פתוחה", unityQueued: "מחכה ל-Unity", unityHow: "Unity מכניס את זה כשהסצנה פתוחה (Ctrl+Z אחד)", toGodot: "שמור לסצנה", standIn: "תחליף של סצנת Godot: מזיזים, ואז \"שמור לסצנה\" (כש-Godot סגור)", noMoves: "עוד לא זז כלום", savingScene: "שומר לסצנה…", clash: "אלה זזו גם ב-Godot:", keepMine: "לשמור את ההזזות שלך?", sceneSaved: "נשמר לסצנה", notFound: "לא נמצאו", quadT: "ארבעה מבטים (Alt+W)", blender: "פתח ב-Blender", fromBlender: "⟲ להביא מ-Blender", toBlender: "פותח ב-Blender…", noBlender: "Blender לא מותקן במחשב (blender.org, חינם).", inBlender: "נפתח ב-Blender. שמור שם (Ctrl+S) והוא חוזר לכאן.", fromBlenderDone: "המודל חזר מ-Blender", taskPh: "מה לעשות עם החלק? (עץ אלון ישן, אדום מבריק, פצל אותו…)", taskThinking: "מבין מה לעשות…", tColour: "המראה", tTexture: "טקסטורה", tHide: "הוסתר", tDup: "עותק", tSplit: "פיצול", tDone: "בוצע", tNone: "לא ברור מה לעשות; נסה צבע, חומר או \"פצל אותו\"", stop: "עצור", paint: "🖌 ציור על המודל", paintColorL: "צבע המכחול", paintSizeL: "גודל", paintSoftL: "רכות", paintHint: "צייר על המודל; גרירה מחוץ לו מסובבת את המבט", madeUv: "לחלק הזה לא היו UV: נוצרו (הטלת קופסה)", texKindL: "סוג הטקסטורה", kMap: "צבע", kRough: "חספוס", kNormal: "נורמל (בליטות)", texDerive: "◐ ליצור מטקסטורת הצבע", noColorTex: "אין לחלק טקסטורת צבע ליצור ממנה", derived: "נוצר מטקסטורת הצבע", noTex: "אין טקסטורה", texEdit: "✎ עריכה בעורך התמונות", texNew: "＋ טקסטורה חדשה", texRemove: "✕", texSent: "פותח את הטקסטורה בעורך התמונות…", texBack: "הטקסטורה חזרה מעורך התמונות", needMesh: "בחר חלק עם צורה", noUv: "לחלק הזה אין UV, אז אין קווים מנחים",
  originL: "📍 ציר החלק אל…", oCenter: "מרכז", oBottom: "תחתית (על הרצפה)", oTop: "חלק עליון", oMass: "ממוצע הפינות", oWorld: "אפס העולם", oVertex: "פינה שאקיש עליה…", oFace: "מרכז משטח שאקיש עליו…", originTap: "הקישו על החלק במקום שבו יהיה הציר", originTapMiss: "הקישו על החלק הנבחר (או בחרו שוב באפשרות)",
  originNeed: "בחרו חלק", originSkin: "בחלק יש עצמות, אי אפשר להזיז את הציר", originKeys: "לחלק יש מפתחות אנימציה; מחקו אותם לפני הזזת הציר", originBad: "אי אפשר להזיז את הציר של החלק הזה",
  originSame: "הציר כבר שם", originDone: "הציר הועבר; החלק נשאר במקומו", tOrigin: "ציר הועבר",
  colL: "צורת התנגשות", colAuto: "אוטומטי (הפשוטה שמתאימה)", colBox: "קופסה", colSphere: "כדור", colCapsule: "קפסולה", colHull: "מעטפת קמורה", colEngL: "שמות למנוע", colGeneric: "כללי", colBtn: "🧱 הוספת התנגשות", colNeed: "בחרו חלק", colAlready: "זה כבר חלק התנגשות", colSkin: "בחלק יש עצמות; לא מוסיפים לו התנגשות", colBad: "אי אפשר להוסיף התנגשות לחלק הזה", colFlat: "החלק שטוח, אין לו נפח למעטפת קמורה; נסו קופסה", colBig: "יותר מדי קודקודים להתנגשות", colDone: (n, k) => `נוסף ${n} (${k})`, tCol: "נוספה התנגשות",
  solidL: "עובי הקיר", solid1: "עובי 1% מהחלק", solid2: "עובי 2%", solid5: "עובי 5%", solid10: "עובי 10%", solidOut: "החוצה", solidBtn: "🧱 עובי", solidNeed: "בחרו חלק", solidSkin: "בחלק יש עצמות; הוסיפו עובי לפני שמוסיפים עצמות", solidGroups: "בחלק יש כמה חומרים; פצלו אותו לפי חומר קודם", solidBad: "אי אפשר להוסיף עובי לחלק הזה", solidBig: "יותר מדי משולשים כאן; השתמשו בצ'אט", solidBusy: "מוסיף עובי…", solidDone: (x, y) => `נוסף עובי: ${x} ← ${y} משולשים`,
  lodL: "הפחתת משולשים", lod75: "75% מהמשולשים", lod50: "50% (חצי)", lod25: "25% (רבע)", lod10: "10% (עשירית)", lodBtn: "📉 הפחתה", lodBusy: "מפחית משולשים…", lodNeed: "בחרו חלק", lodSkin: "בחלק יש עצמות; הפחיתו משולשים לפני שמוסיפים עצמות", lodGroups: "לחלק כמה חומרים; פצלו אותו לפי חומר קודם", lodBad: "אי אפשר להפחית את החלק הזה", lodBig: "יותר מדי משולשים להפחתה", lodSame: "אין מה להפחית: החלק כבר קל", lodDone: (a, b) => `הופחת: ${a} ← ${b} משולשים`, tLod: "הופחתו משולשים",
  cleanL: "ניקוי רשת", cleanMerge: "איחוד קודקודים כפולים וניקוי", cleanRecalc: "חישוב נורמלים מחדש (החוצה)", cleanFlip: "היפוך נורמלים", cleanFill: "סגירת חורים (מכסה)", cleanLoose: "הסרת חלקים מנותקים קטנים", fillNone: "אין חור לסגור (או שהחורים ארוכים מדי)", fillDone: (h, t) => `נסגרו ${h} חורים ב-${t} משולשים`, looseNone: "אין חלקים מנותקים קטנים", looseDone: (n, t) => `הוסרו ${n} חלקים מנותקים (${t} משולשים)`, cleanBtn: "🧹 ניקוי", cleanDistL: "מרחק איחוד (% מהחלק)", cleanNeed: "בחרו חלק", cleanSkin: "בחלק יש עצמות; נקו אותו לפני שמוסיפים עצמות", cleanGroups: "לחלק כמה חומרים; פצלו אותו לפי חומר קודם", cleanBad: "אי אפשר לנקות את החלק הזה", cleanBig: "יותר מדי משולשים לניקוי", cleanNone: "אין מה לנקות: החלק כבר נקי", cleanDone: (m, d) => `נוקה: ${m} קודקודים אוחדו, ${d} משולשים ריקים הוסרו`, cleanRecalcDone: (n) => `${n} משולשים הופנו לכיוון אחיד`, cleanFlipDone: (n) => `${n} משולשים הופכו`, cleanInfo: (d, z, f) => `${d} כפולים · ${z} ריקים · ${f} הפוכים`, tClean: "נוקה",
  seamMark: "✂ סימון תפר", seamUnmark: "ביטול סימון", seamAuto: "תפרים לפי זווית", seamClear: "ניקוי תפרים", unwrapGo: "🧩 פריסה לפי תפרים", seamPathBtn: "🧵 נתיב תפר (שתי הקשות)", seamPathStart: "הקישו על נקודת ההתחלה בחלק", seamPathEnd: "עכשיו הקישו על נקודת הסיום", seamPathSame: "הקישו על נקודה אחרת", seamPathNone: "אין נתיב קצוות בין שתי הנקודות", seamPathDone: (n) => `נוספו ${n} קצוות לתפר`, relaxL: "סבבים", relaxGo: "〰 הרפיית UV",
  unwrapMat: "בחלק כמה חומרים; פרסו אותו לפני פיצול החומרים",
  seamHint: "הקישו על קצוות החלק (כפתור \"בחירת קצוות\"), ואז \"סימון תפר\"", seamNeed: "בחרו חלק עם צורה", seamNone: "אין קצוות נבחרים לסימון", seamCount: (n) => `${n} תפרים מסומנים (באדום)`, seamNo: "אין תפרים בחלק",
  unwrapDone: (i, s, c) => `נפרס ל-${i} איים${c ? ` (נפתחו ${c} קצוות מעצמם)` : ""} · מתיחה ${s} (1 = בלי)`, unwrapBad: "אי אפשר לפרוס את החלק הזה",
  relaxDone: (a, b) => `UV הורפו · מתיחה ${a} ← ${b}`, relaxSame: "הפריסה כבר אחידה", relaxNone: "לחלק אין UV להרפות; פרסו אותו קודם", tUnwrap: "נפרס לפי תפרים", tRelax: "UV הורפו",
  uvModeL: "סוג ההקרנה", uvAxisL: "ציר", uvBox: "קובייה (תיבה)", uvPlanar: "מישורית", uvCyl: "גלילית", uvAuto: "ציר אוטומטי", uvTileL: "אריח (יחידות, 0 = התאמה)", uvGo: "🗺 הקרנת UV", uvShow: "פריסת UV", uvChecker: "▦ משבצות", uvPack: "▤ סידור האיים", uvPackNone: "לחלק אין UV לסדר; הקרינו אותם קודם", uvPackDone: (n, pct) => `סודרו ${n} איי UV בתוך התמונה · ${pct}% מכוסה`, uvNeed: "בחרו חלק עם צורה", uvSkin: "בחלק יש עצמות; הקרינו UV לפני העצמות", uvMorph: "בחלק יש צורות מורף; אי אפשר להקרין UV", uvBad: "אי אפשר להקרין UV לחלק הזה", uvBig: "יותר מדי משולשים להקרנה", uvDone: (m, t, mir) => `הוקרנו UV (${m}) · ${t} משולשים${mir ? ` · ${mir} הפוכים (נורמלי במישורית)` : ""}`, uvNone: "לחלק אין UV. הקרינו אותם כדי לראות פריסה.", uvStat: (t, mir, out) => `${t} משולשים${mir ? ` · ${mir} הפוכים (באדום)` : ""}${out ? ` · ${out} מחוץ לתמונה (אריחים)` : ""}`, uvMade: "לחלק לא היו UV: נוצרו (הקרנת קובייה)", tUv: "UV הוקרנו",
  subd1: "החלקה ×1 (פי 4 משולשים)", subd2: "החלקה ×2 (פי 16)", subd3: "החלקה ×3 (פי 64)", subdLevelsL: "רמות החלקה", subdBtn: "◠ חלוקה והחלקה", subdDone: (n) => `החלק: ${n} משולשים`, subdNeed: "בחרו חלק", subdSkin: "לחלק יש עצמות; אי אפשר להחליק אותו", subdBig: "יותר מדי משולשים; בחרו רמה נמוכה יותר", subdBad: "אי אפשר להחליק את החלק הזה",
  bevelEdges: "◢ בחירת קצוות", bevelContourL: "קו מתאר", creaseBtn: "◆ קמט", uncreaseBtn: "◇ הסרת קמט", creased: "סומנו: הקצוות האלה יישארו חדים בהחלקה", uncreased: "הקמט הוסר", creaseMods: "כבו את מתקן ההחלקה, סמנו קמט, והדליקו אותו שוב", bevelContourA: "עקומת קו המתאר: גוררים את הנקודות", ctRound: "עגול", ctFlat: "ישר", ctCove: "שקוע", ctBead: "חרוז", ctStep: "מדרגה", ctCustom: "עקומה משלי", bevelSharp: "כל החדים", bevelClear: "נקה", bevelBtn: "◢ שיפוע לקצוות", bevelWidthL: "רוחב (% מהחלק)", bevelSegL: "מקטעים", bevelInfo: (n) => `${n} קצוות נבחרו`, bevelHint: "הקש על קצה של החלק כדי לבחור או לבטל; 'כל החדים' בוחר לפי הזווית.", bevelNeed: "בחרו חלק וקצוות", bevelNone: "בחרו קודם קצוות (הקשה על קצה, או 'כל החדים')", bevelOpen: "אי אפשר לשפע קצה פתוח", bevelSkin: "לחלק יש עצמות; אי אפשר לשפע אותו", bevelBig: "יותר מדי משולשים; בחרו פחות קצוות או פחות מקטעים", bevelBad: "אי אפשר לשפע את החלק הזה", bevelDone: (n, t) => `שופעו ${n} קצוות · ${t} משולשים`, bevelNarrow: "הרוחב הוקטן כדי שלא יקפל את המשולשים", tBevel: "שיפוע לקצוות",
  boolWith: "🧊 בוליאני עם…", bUnion: "איחוד", bSubtract: "חיסור", bIntersect: "חיתוך", boolBusy: "מחשב איחוד/חיסור/חיתוך…", boolDone: "הפעולה הושלמה", boolNeed: "בחרו חלק, ואז חלק שני לפעולה", boolNoLib: "ספריית הבוליאני לא נטענה, אפשר לנסות שוב", boolOpen: "אחד החלקים אינו גוף סגור (בלי חורים)", boolEmpty: "התוצאה ריקה: החלקים לא נוגעים", boolBig: "לחלק יש יותר מדי משולשים",
  splitH: "✂ חלוקה לחלקים…", sLoose: "לפי חלקים נפרדים", sMaterial: "לפי חומר", sAi: "לפי משמעות (AI)…", splitDone: (n) => `חולק ל-${n} חלקים`, splitNone: "החלק הזה הוא כבר חתיכה אחת",
  piece: "חתיכה",
  inGodot: "בסצנה הפתוחה ב-Godot (Ctrl+Z אחד; שומרים שם)", movedThere: "זזו גם ב-Godot, נשארו כמו שם",
  searchPh: "🔍 חיפוש…", lock: "נעל", unlock: "שחרר", aModel: "מודל", aPicture: "תמונה", aScript: "סקריפט", aScene: "סצנה", aPlaced: "הוצב",
  toUnreal: "שמור לרמה", standInUnreal: "תחליף של רמת Unreal: מזיזים, ואז \"שמור לרמה\"", standInUnrealKept: "הרמה כפי שנקראה לאחרונה (Unreal סגור): מזיזים, ואז \"שמור לרמה\"",
  readOnly: "ממשק וילדים של פריפאב: עורכים ב-Unity", readOnlyTile: "טיילמאפים: עורכים ב-Unity", inactiveB: "◌ כבויים", inactiveT: "הצג אובייקטים שכבויים ב-Unity", uiLayerB: "▣ ממשק", uiLayerT: "הצג או הסתר את שכבת הממשק (Canvas)",
  unrealMoved: "זז ב-Unreal", unrealSaved: "נשמר", unrealClash: "זזו גם ב-Unreal, נשארו כמו שם",
  pickFaces: "🎯 בחירה בלחיצה", angle: "זווית", separate: "הפרד", pickHint: "לחץ על המודל: הבחירה מתפשטת עד פינה חדה. Shift מוסיף.", picked: (n) => `נבחרו ${n} משולשים`, separated: "הבחירה הפכה לחלק משלה",
  texPromptPh: "✨ טקסטורה ממילים: עץ אלון ישן, קטיפה אדומה…", texAi: "✨", texMaking: "מודל התמונות מצייר טקסטורה… (במחשב)", texDone: "הטקסטורה החדשה על החלק", needWords: "כתוב איזו טקסטורה",
  partsInstalling: "מנוע החלקים עוד יורד; נסה שוב כשיסיים.", partsWorking: "מחלק לפי משמעות במחשב… (P3-SAM, יכול לקחת דקה)", partsReady: "מנוע החלקים מוכן: בחר חלק ו'לפי משמעות (AI)' שוב.", partsFailed: "ההתקנה של מנוע החלקים נעצרה", partsInstalling2: "מוריד את מנוע החלקים…",
  parentL: "הורה", boneAdd: "🦴 הוסף עצם", boneSkin: "שיוך משקלים לחלק", boneClear: "נקה עצמות", boneNone: "בחר חלק והוסף עצם קודם", boneMax: "זה המספר המרבי של עצמות במבנה אחד", boneAdded: (n) => `יש ${n} עצמות`, boneNameL: "שם העצם", boneRadiusL: "רדיוס", boneDelL: "מחק עצם", boneDupName: "יש כבר עצם בשם הזה", boneListL: "העצמות", boneKeyOf: "מפתחות העצם", boneTurnL: "סיבוב (מעלות)", boneMoveL: "הזזה", boneTurnX: "סיבוב X", boneTurnY: "סיבוב Y", boneTurnZ: "סיבוב Z", boneMoveX: "הזזה X", boneMoveY: "הזזה Y", boneMoveZ: "הזזה Z", boneTall: "הצורה גדולה לתצוגה חיה; האנימציה תישמר בקובץ", boneCleared: "העצמות נמחקו", boneNoMesh: "בחר חלק עם צורה (מש)", boneBig: "הצורה גדולה מדי לשיוך כאן", boneDone: (v, u, b, f) => `שויכו ${v} קודקודים · ${u} מתוך ${b} עצמות בשימוש${f ? ` · ${f} הוצמדו לעצם הקרובה` : ""}`, dragParent: "גרור על חלק כדי לשים את זה תחתיו", parentNone: "— ללא (רמה עליונה) —", parentKeys: "המפתחות שלו הועברו להורה החדש, התנועה נראית אותו דבר.", animBtn: "🎞 אנימציה", animKey: "◆ הגדר מפתח", animKeyAgain: "◆ עדכן מפתח", animDel: "מחק מפתח", animDurL: "אורך (שנ׳)", animAuto: "מפתוח אוטומטי", animLoop: "לולאה", animPromptPh: "✨ תאר: להסתובב 360° בשתי שניות…", animBusy: "המודל מאנמט…", animNone: "המודל לא החזיר מפתחות. נסה לנסח אחרת.", animH: "אנימציה", animPrev: "מפתח קודם", animNext: "מפתח הבא", animPlay: "ניגון", animScrub: "זמן", animEase: "מעבר", eLinear: "ישר", eEase: "חלק", eInOut: "האצה והאטה", eStep: "צעד", chRx: "סיבוב X", chRy: "סיבוב Y", chRz: "סיבוב Z", chSx: "גודל X", chSy: "גודל Y", chSz: "גודל Z", animChL: "ערוץ להצגה", animCurveL: "עקומת האנימציה", eLinearL: "ישר", eEaseL: "האצה והאטה", eInL: "האצה", eOutL: "האטה", eHoldL: "צעד", eIn: "האצה", eOut: "האטה", eHold: "החזקה",
  modsH: "מודיפיירים", modPromptPh: "✨ תאר: מראה על x ואז 4 עותקים…", modBusy: "המודל משנה את המודיפיירים…", modNone: "המודל לא החזיר מודיפיירים. נסה לנסח אחרת.", addMod: "＋ הוספה…", mMirror: "מראה", mArray: "מערך", mSmooth: "הצללה חלקה", mScale: "גודל", mSubdiv: "חלוקה והחלקה", mSolid: "עובי דופן", levels: "רמות", axisBar: "נעילת ציר", axisFree: "ציר חופשי", axis: "ציר", count: "כמות", gap: "רווח", on: "פעיל", up: "למעלה", down: "למטה", remove: "הסר",
  kF: "מסגור החלק הנבחר", kHome: "כל המודל", kH: "הסתרת החלק", kAltH: "הצגת הכל", kW: "תיל (wireframe)", kUndo: "ביטול", tooBig: "המודל גדול מ-50MB",
  stopFollow: "הפסק", following: "עוקב אחרי", guestMark: "(אורח)", guestWait: "מחכה שהבעלים יפתח את הסצנה הזאת… תצטרף לבד כשהוא בפנים.", guestFull: "יש כבר שישה אורחים בסצנה. נסה שוב עוד מעט.", lockedBy: "נעול על ידי {name}: אי אפשר לבחור אותו.", guestOnly: "אורחים רק מסתכלים ועוקבים: שום דבר לא זז מכאן.",
  dragChip: "{name} מזיז", dragHeld: "{name} מזיז את זה עכשיו: אפשר להזיז כשישחרר.",
};
let he = false;
const T = (k, en) => (he && HE[k]) || en;

// ---------- the scene ----------
const host = $("view");
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
host.prepend(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
camera.position.set(2, 1.5, 2.5);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
const grid = new THREE.GridHelper(10, 20, 0x444455, 0x2a2a33);
scene.add(grid);
const lights = new THREE.Group();
scene.add(lights);
/** Light setups: studio (soft, three lights), sun (one hard light and sky), evening (warm and low). */
function setLight(kind) {
  lights.clear();
  if (kind === "sun") {
    lights.add(new THREE.HemisphereLight(0xbfd8ff, 0x3a3020, 0.9));
    const d = new THREE.DirectionalLight(0xffffff, 2.6); d.position.set(4, 8, 3); lights.add(d);
  } else if (kind === "evening") {
    lights.add(new THREE.HemisphereLight(0x6070a0, 0x201010, 0.5));
    const d = new THREE.DirectionalLight(0xffa060, 2.2); d.position.set(-6, 2, 2); lights.add(d);
  } else {
    lights.add(new THREE.AmbientLight(0xffffff, 0.5));
    for (const [x, y, z, k] of [[3, 4, 3, 1.8], [-4, 2, 1, 0.8], [0, 3, -4, 1.0]]) { const d = new THREE.DirectionalLight(0xffffff, k); d.position.set(x, y, z); lights.add(d); }
  }
}
setLight("studio");

let model = null;
let isolated = null; // Isolate's memory: every object's visibility before it, or null (see isolate())
let meshes = []; // [{ mesh, name }]: every mesh, for picking and materials
let nodes = []; // [{ obj, depth }]: the scene tree as shown (Blender's Outliner)
const folded = new Set();
let chosen = null; // the chosen Object3D
let name = "model";
const undoStack = [];
const versions = [];

function resize() {
  const w = host.clientWidth, h = host.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = quad ? w / Math.max(1, h) : w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(host);
// ---------- four views (3ds Max's and Maya's default layout): Top, Front, Left and the perspective ----------
// The three flat views look at the same point as the perspective one and frame what is there; turning and picking
// stay in each view; a double-click on a view makes it the only one (Max's Alt+W), and the button brings the four back.
let quad = false;
const flat = { top: new THREE.OrthographicCamera(), front: new THREE.OrthographicCamera(), left: new THREE.OrthographicCamera() };
const QUADS = [["top", 0, 1], ["front", 1, 1], ["left", 0, 0], ["persp", 1, 0]]; // name, column, row (from the bottom)
function aimFlat() {
  const t = controls.target;
  const box = model ? new THREE.Box3().setFromObject(model) : null;
  const span = (box ? box.getSize(new THREE.Vector3()).length() : 2) * 0.65 || 1;
  const w = host.clientWidth / 2, h = host.clientHeight / 2, a = w / Math.max(1, h);
  for (const [k, cam] of Object.entries(flat)) {
    Object.assign(cam, { left: -span * a, right: span * a, top: span, bottom: -span, near: -span * 20, far: span * 20 });
    cam.position.copy(t).add(new THREE.Vector3(...{ top: [0, 1, 0], front: [0, 0, 1], left: [-1, 0, 0] }[k]).multiplyScalar(span * 4));
    if (k === "top") cam.up.set(0, 0, -1); else cam.up.set(0, 1, 0);
    cam.lookAt(t);
    cam.updateProjectionMatrix();
  }
}
/** Which view a point on the canvas is in, its camera, and the point in that view (−1…1). */
function viewAt(e) {
  const r = renderer.domElement.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  if (!quad) return { name: "persp", cam: camera, ndc: new THREE.Vector2(x * 2 - 1, -y * 2 + 1) };
  const col = x < 0.5 ? 0 : 1, row = y < 0.5 ? 1 : 0;
  const q = QUADS.find(([, c, rr]) => c === col && rr === row);
  const lx = (x - col * 0.5) * 2, ly = (y - (1 - row) * 0.5) * 2;
  return { name: q[0], cam: q[0] === "persp" ? camera : flat[q[0]], ndc: new THREE.Vector2(lx * 2 - 1, -ly * 2 + 1) };
}
/** A ray from a pointer event, through whichever view it is in. */
function rayAt(e) {
  const v = viewAt(e);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(v.ndc, v.cam);
  return ray;
}
function setQuad(on) {
  quad = on;
  $("quad").classList.toggle("on", quad);
  // The gizmo is drawn and dragged in the perspective view only; it hides while four views show (move by numbers).
  gizmo.enabled = !quad;
  gizmo.getHelper().visible = !quad && !!gizmo.object;
  syncBoneGizmo();
  resize();
}
// The UV checker view (see swapChecker below): declared before the first frame is drawn.
let checkerOn = false, checkerMat = null;
(function loop() {
  controls.update();
  matGraph.tick(performance.now() / 1000);
  if (cursorObj) cursorObj.scale.setScalar(Math.max(camera.position.distanceTo(cursorObj.position), 0.05) * 0.04); // the same size on screen, near or far
  const giveBack = swapChecker();
  if (!quad) renderer.render(scene, camera);
  else {
    aimFlat();
    gizmo.getHelper().visible = false;
    const w = host.clientWidth / 2, h = host.clientHeight / 2;
    renderer.setScissorTest(true);
    for (const [k, col, row] of QUADS) {
      renderer.setViewport(col * w, row * h, w, h);
      renderer.setScissor(col * w, row * h, w, h);
      renderer.render(scene, k === "persp" ? camera : flat[k]);
    }
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, host.clientWidth, host.clientHeight);
  }
  giveBack();
  requestAnimationFrame(loop);
})();

// ---------- open ----------
/**
 * The box around what is visible and drawn: hidden objects, invisible stand-in holders and anything under a scale of 0
 * (Unity's collapsed objects) are left out; when nothing is left, the whole object's box.
 */
function contentBox(obj) {
  const box = new THREE.Box3();
  obj.updateWorldMatrix(true, true);
  const walk = (o) => {
    if (!o.visible || o.scale.x === 0 || o.scale.y === 0 || o.scale.z === 0) return;
    if ((o.isMesh || o.isLine) && o.geometry && !(Array.isArray(o.material) ? false : o.material?.visible === false)) {
      // An instanced mesh (a Tilemap's cells): the box of all its instances.
      if (o.isInstancedMesh) { if (!o.boundingBox) o.computeBoundingBox(); box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)); }
      else { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld)); }
    }
    o.children.forEach(walk);
  };
  walk(obj);
  return box.isEmpty() ? new THREE.Box3().setFromObject(obj) : box;
}
function frame(obj, given) {
  const box = given ?? contentBox(obj);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3()).length() || 1, center = box.getCenter(new THREE.Vector3());
  controls.target.copy(center);
  // 2D: straight on, from far with a narrow lens, so it reads as flat (as the engines' 2D views).
  // The 2D grid sits under the scene (Godot's origin is a corner, not the middle), the 3D one at the origin.
  grid.position.set(flat2d ? Math.round(center.x) : 0, flat2d ? Math.round(center.y) : 0, flat2d ? -0.01 : 0);
  // 2D: the box fits the view (its width or its height, whichever is tighter), as an orthographic camera fits it.
  const s3 = box.getSize(new THREE.Vector3()), tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const dist = Math.max(s3.y / 2 / tan, s3.x / 2 / (tan * (camera.aspect || 1)), 0.05) * 1.1 + s3.z / 2;
  if (flat2d) camera.position.copy(center).add(new THREE.Vector3(0, 0, dist));
  else camera.position.copy(center).add(new THREE.Vector3(0.6, 0.45, 0.8).multiplyScalar(size * 1.2));
  camera.near = size / 200; camera.far = Math.max(size * 50, flat2d ? dist * 4 : 0); camera.updateProjectionMatrix();
}
// ---------- 2D and 3D (the engines' 2D view: flat, straight on, pan and zoom only) ----------
let flat2d = false;
function set2D(on) {
  flat2d = on;
  camera.fov = on ? 8 : 45;
  camera.up.set(0, 1, 0);
  controls.enableRotate = !on;
  // One finger / the left button pans in 2D (nothing to turn); the wheel and two fingers zoom.
  controls.mouseButtons.LEFT = on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.touches.ONE = on ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  grid.rotation.x = on ? Math.PI / 2 : 0;
  gizmo.showZ = !on;
  $("dim2").classList.toggle("on", on);
  $("dim3").classList.toggle("on", !on);
  if (model) frame(model);
  camera.updateProjectionMatrix();
}
/** Puts a GLB in the scene in place of the model there (from the chat, or back from Blender). */
async function load(bytes, fileName = "") {
  // FBX and OBJ too ("Open from project": a Unity model or an Unreal mesh exported as FBX), at their own size.
  const gltf = /\.fbx$/i.test(fileName) ? { scene: new FBXLoader().parse(bytes, "") }
    : /\.obj$/i.test(fileName) ? { scene: new OBJLoader().parse(new TextDecoder().decode(bytes)) }
    : await new Promise((resolve, reject) => localGltfLoader({ GLTFLoader, TextureLoader: THREE.TextureLoader }).parse(bytes, "", resolve, reject));
  setModel(gltf.scene);
}
/** Puts an object in the scene in place of the model there. */
/** Puts the seams a loaded file holds back on its parts (checked against each part's corners); anything else under the old names is dropped. */
function adoptSeams(root) {
  root.traverse((o) => {
    if (!o.isMesh) { delete o.userData[SEAMS_EXTRA]; return; }
    const raw = o.userData[SEAMS_EXTRA], pos = o.geometry?.getAttribute("position");
    delete o.userData[SEAMS_EXTRA]; delete o.userData.seams;
    const keys = raw && pos ? unpackSeams(raw, pos.count, o.geometry.index ? o.geometry.index.count : 0) : [];
    if (keys.length) setSeams(o, new Set(keys));
  });
}
/** Before the export: writes each part's seams under their own name in the file's extras (out of the working field). Returns what to undo. */
function markSeams() {
  const marked = [];
  model.traverse((o) => {
    if (!o.isMesh || !o.userData.seams) return;
    const keys = seamsOf(o), pos = o.geometry.getAttribute("position"), packed = keys.size ? packSeams(keys, pos.count, o.geometry.index ? o.geometry.index.count : 0) : undefined;
    marked.push([o, o.userData.seams]);
    delete o.userData.seams;
    if (packed) o.userData[SEAMS_EXTRA] = packed;
  });
  return marked;
}
/** After the export: puts the working seams back and takes the file's copy off. */
function unmarkSeams(marked) { for (const [o, s] of marked) { delete o.userData[SEAMS_EXTRA]; o.userData.seams = s; } }
function setModel(root) {
  if (model) { choose(null); model.removeFromParent(); }
  model = root; isolated = null; $("isolate").classList.remove("on");
  adoptSeams(root);
  setCursor(cursorFromJson(root.userData)); // the 3D cursor saved in the file
  setBones(adoptBones(root), -1); // the bones this editor saved in the file come back as bones (not as extra parts)
  projectAsset = null;
  scene.add(model);
  // Each mesh gets its own material, so changing one part does not change others that shared it.
  meshes = [];
  model.traverse((o) => { if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone(); });
  rebuild();
  // The floor under the model, scaled to it.
  const box = new THREE.Box3().setFromObject(model);
  const s = box.getSize(new THREE.Vector3());
  grid.scale.setScalar(Math.max(s.x, s.z, 0.1) / 3);
  grid.position.y = box.min.y;
  $("empty").hidden = true;
}
// ---------- together (Unity Studio's real-time collaboration): who else has this scene open ----------
// Everyone with the same engine scene open on this KesherAI (this computer, the phone, other paired devices) sees each
// other's colour, camera (a cone with the name) and selection (outlined in their colour); a chip at the top follows
// that person's view. Moves still go back to the engine as before; this shows who is where.
const tab = Math.random().toString(36).slice(2, 12);
let together = null; // the beat's timer while a stand-in is open
let following = null; // the id of the person whose view this one follows
// A guest of a shared project ("read" or "edit", from editor.input): look and follow, and with "edit" select; never move
// or save. The host lets such a page reach only the scene, its models and the room (plugins.tsx guestCall).
let guestRole = null;
const others = new Map(); // id → { member, marker, boxes }
/** An object's id in its engine (Godot's node path, Unity's and Unreal's ids). */
const idOf = (o) => o?.userData.godot?.path ?? o?.userData.unity?.id ?? o?.userData.unreal?.id;
/** The object with this id in the scene. */
function byId(id) {
  let found = null;
  model?.traverse((o) => { if (!found && idOf(o) === id) found = o; });
  return found;
}
/** A person's camera: a cone in their colour pointing where they look, with their name above it. */
function cameraMarker(member) {
  const g = new THREE.Group();
  g.userData.generated = true;
  const cone = new THREE.Mesh(new THREE.ConeGeometry(0.5, 1, 4), new THREE.MeshBasicMaterial({ color: member.colour, wireframe: true }));
  cone.rotation.x = Math.PI / 2;
  g.add(cone);
  const c = document.createElement("canvas");
  c.width = 256; c.height = 64;
  const x = c.getContext("2d");
  x.fillStyle = member.colour; x.font = "bold 34px Heebo, Arial, sans-serif"; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(member.name, 128, 32);
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  label.scale.set(2, 0.5, 1);
  label.position.y = 0.9;
  g.add(label);
  scene.add(g);
  return g;
}
/** A person's name as shown: guests marked "(guest)". */
const nameOf = (member) => (member.guest ? `${member.name} ${T("guestMark", "(guest)")}` : member.name);
/** The chips at the top: one per person, in their colour (a guest ringed dashed); a click follows their view (again: stops). */
function drawPeople() {
  const box = $("people");
  box.hidden = !others.size;
  box.replaceChildren(...[...others.values()].map(({ member }) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `person${following === member.id ? " on" : ""}${member.guest ? " guest" : ""}`;
    b.style.background = member.colour;
    b.textContent = [...member.name][0] ?? "?";
    b.title = following === member.id ? T("unfollow", "Stop following") : `${T("follow", "Follow")}: ${nameOf(member)}`;
    b.setAttribute("aria-label", b.title);
    b.onclick = () => { following = following === member.id ? null : member.id; drawPeople(); };
    return b;
  }));
  // "Following X · Stop", in their colour.
  const f = following && others.get(following)?.member;
  $("followBar").hidden = !f;
  if (f) {
    $("followBar").style.setProperty("--follow", f.colour);
    $("followName").textContent = `${T("following", "Following")} ${nameOf(f)}`;
  }
}
$("followStop").onclick = () => { following = null; drawPeople(); };
// ---------- live co-editing (COLLAB_PLAN.md GE-10): last writer wins per property, a soft lock while dragging ----------
// A drag here grabs the object on the main PC, streams its position/rotation/scale, and lets go at the end. An object
// someone else drags shows a chip with their name and the gizmo leaves it alone; each beat brings the others' writes.
let lastRev = 0; // the highest edit revision applied here
let drags = []; // the drag locks in the room now: [{ object, holder, colour }]
let myDrag = null; // { id, part, start: [p, r, s], clashed, sent } while this tab drags an object of the scene
const dragChips = new Map(); // object id → its chip sprite
/** The engine id of a part or its nearest parent that has one. */
function engineIdOf(o) {
  for (let p = o; p; p = p.parent) if (idOf(p)) return idOf(p);
  return undefined;
}
/** The drag lock someone else holds on this object id, or undefined (this tab's own drag never counts). */
const heldByOther = (id) => (id && id !== myDrag?.id ? drags.find((d) => d.object === id) : undefined);
/** A name chip over an object, in the holder's colour (a sprite like the camera labels). */
function chipSprite(text, colour) {
  const c = document.createElement("canvas");
  c.width = 384; c.height = 72;
  const x = c.getContext("2d");
  x.fillStyle = colour; x.beginPath(); x.roundRect(4, 4, 376, 64, 32); x.fill();
  x.fillStyle = "#111"; x.font = "bold 32px Heebo, Arial, sans-serif"; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(text.slice(0, 22), 192, 38);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  s.userData.generated = true;
  s.renderOrder = 999;
  return s;
}
/** Redraws the chips on objects others drag, and keeps the gizmo off the chosen object while it is held. */
function drawDragChips() {
  for (const s of dragChips.values()) { s.removeFromParent(); s.material.map.dispose(); s.material.dispose(); }
  dragChips.clear();
  const size = model ? new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()).length() || 1 : 1;
  for (const d of drags) {
    const obj = heldByOther(d.object) && byId(d.object);
    if (!obj) continue;
    const box = new THREE.Box3().setFromObject(obj);
    const s = chipSprite(T("dragChip", "{name} is moving it").replace("{name}", d.holder), d.colour);
    s.position.set((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2);
    s.scale.set(size * 0.16, size * 0.03, 1);
    scene.add(s);
    dragChips.set(d.object, s);
  }
  // The same rule as syncBoneGizmo: off in the four views, in bone mode, and on an object someone else drags.
  if (!myDrag) gizmo.enabled = !quad && !(boneAt >= 0 && !guestRole) && !heldByOther(engineIdOf(chosen));
}
/** Applies the others' accepted writes (position, rotation, scale) to the scene's objects; not the one dragged here. */
function applyEdits(edits) {
  for (const e of edits ?? []) {
    lastRev = Math.max(lastRev, e.rev ?? 0);
    if (e.object === myDrag?.id || !["position", "rotation", "scale"].includes(e.property) || !Array.isArray(e.value) || e.value.length !== 3) continue;
    const obj = byId(e.object);
    if (!obj) continue;
    if (e.property === "rotation") obj.rotation.set(e.value[0], e.value[1], e.value[2]);
    else obj[e.property].fromArray(e.value);
  }
}
/** The transform writes of a part, as `room.edit` takes them. */
const opsOf = (id, o) => [
  { object: id, property: "position", value: o.position.toArray() },
  { object: id, property: "rotation", value: [o.rotation.x, o.rotation.y, o.rotation.z] },
  { object: id, property: "scale", value: o.scale.toArray() },
];
/** Sends the dragged part's transform (at most every 150 ms, and once more at the end with `release`). */
async function sendDrag(end = false) {
  const d = myDrag;
  if (!d || d.clashed || (!end && Date.now() - d.sent < 150)) return;
  d.sent = Date.now();
  try {
    const r = await kesher.call("room.edit", { tab, ops: opsOf(d.id, d.part), drag: !end, ...(end ? { release: [d.id] } : {}) });
    if (r?.drags) drags = r.drags;
    if (r?.clashes?.length) {
      // Someone grabbed it first: this drag does not count; the part goes back when the drag ends.
      d.clashed = true;
      msg(T("dragHeld", "{name} is moving this now: you can move it when they let go.").replace("{name}", String(r.clashes[0].heldBy ?? "").slice(0, 60)));
    }
  } catch { /* the next beat brings the state */ }
}
/** The gizmo began a drag: grab the object on the main PC (only a part with its own engine id is shared). */
function coDragStart() {
  if (!together || guestRole || !chosen || !idOf(chosen)) return;
  myDrag = { id: idOf(chosen), part: chosen, start: [chosen.position.clone(), chosen.rotation.clone(), chosen.scale.clone()], clashed: false, sent: 0 };
  void kesher.call("room.edit", { tab, grab: myDrag.id }).catch((e) => {
    if (!myDrag) return;
    myDrag.clashed = true;
    msg(T("dragHeld", "{name} is moving this now: you can move it when they let go.").replace("{name}", String(e?.message ?? "").replace(/ is moving it\.$/, "").slice(0, 60)));
  });
}
/** The drag ended: send the last transform and let go, or put the part back when someone else held it. */
function coDragEnd() {
  const d = myDrag;
  if (!d) return;
  if (d.clashed) {
    d.part.position.copy(d.start[0]); d.part.rotation.copy(d.start[1]); d.part.scale.copy(d.start[2]);
    void kesher.call("room.edit", { tab, release: [d.id] }).catch(() => undefined);
  } else void sendDrag(true);
  myDrag = null;
}
async function beat() {
  if (document.hidden || !model) return;
  const chosenId = idOf(chosen) ?? (() => { for (let o = chosen; o; o = o.parent) if (idOf(o)) return idOf(o); return undefined; })();
  let r;
  try {
    r = await kesher.call("room.beat", { tab, camera: { p: camera.position.toArray(), t: controls.target.toArray(), fov: camera.fov }, selection: chosenId && guestRole !== "read" ? [chosenId] : [], since: lastRev });
  } catch { return; }
  // Live co-editing: the others' writes since the last revision, and who drags what (the chips).
  applyEdits(r?.edits);
  if (typeof r?.rev === "number") lastRev = Math.max(lastRev, r.rev);
  drags = Array.isArray(r?.drags) ? r.drags : [];
  drawDragChips();
  // The owner's PC refused the selection: someone else holds a lock on it. Let go of it and say who.
  if (guestRole && r?.refused?.length && chosen) {
    msg(T("lockedBy", "Locked by {name}: you cannot select it.").replace("{name}", String(r.refused[0].heldBy ?? "").slice(0, 60)));
    choose(null);
  }
  // A guest: waiting for the owner, or the scene is full (the room is empty for them meanwhile).
  if (guestRole) {
    $("guestNote").hidden = !(r?.waiting || r?.full);
    $("guestNote").textContent = r?.full ? T("guestFull", "There are six guests in this scene already. Try again soon.") : T("guestWait", "Waiting for the owner to open this scene… you join by yourself when they are in.");
  }
  const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()).length() || 1;
  const here = new Set();
  for (const m of r?.others ?? []) {
    here.add(m.id);
    let o = others.get(m.id);
    if (!o) { o = { member: m, marker: cameraMarker(m), boxes: [] }; others.set(m.id, o); }
    o.member = m;
    o.marker.visible = !!m.camera && following !== m.id;
    if (m.camera) {
      o.marker.position.fromArray(m.camera.p);
      o.marker.lookAt(new THREE.Vector3().fromArray(m.camera.t));
      o.marker.scale.setScalar(size * 0.04);
    }
    o.boxes.forEach((b) => b.removeFromParent());
    o.boxes = m.selection.map(byId).filter(Boolean).map((obj) => { const h = new THREE.BoxHelper(obj, m.colour); h.userData.generated = true; scene.add(h); return h; });
    if (following === m.id && m.camera) {
      camera.position.fromArray(m.camera.p);
      controls.target.fromArray(m.camera.t);
      if (Math.abs(camera.fov - m.camera.fov) > 0.5) { camera.fov = m.camera.fov; camera.updateProjectionMatrix(); }
    }
  }
  for (const [id, o] of others) if (!here.has(id)) { o.marker.removeFromParent(); o.boxes.forEach((b) => b.removeFromParent()); others.delete(id); if (following === id) following = null; }
  drawPeople();
}
/** Starts showing who else is here (called when a scene stand-in opens). */
function startTogether() {
  if (guestRole) msg(T("guestOnly", "Guests look and follow only: nothing moves from here."));
  clearInterval(together);
  together = setInterval(() => void beat(), 1000);
  void beat();
}
// Turning the view by hand stops following.
controls.addEventListener("start", () => { if (following) { following = null; drawPeople(); } });
addEventListener("pagehide", () => { if (together) void kesher.call("room.leave", { tab }).catch(() => undefined); });
// A guest whose tab is hidden leaves the room at once (no stale camera for the others; saves the phone's battery and
// data) and comes back with the next beat when it shows again.
document.addEventListener("visibilitychange", () => {
  if (!guestRole || !together) return;
  if (document.hidden) void kesher.call("room.leave", { tab }).catch(() => undefined);
  else void beat();
});
/** Guest mode: the tools that change, save or send anything go away (editor.css "body.guest"); the view stays. The
 *  guest page's own bar says "Guest" and the role. */
function enterGuest(role) {
  guestRole = role === "edit" ? "edit" : "read";
  document.body.classList.add("guest");
  $("editIn").hidden = true; // a guest cannot hand the shared model to another editor
}

// ---------- a Godot scene without Godot (SceneStandIn board): a stand-in of its nodes, moved here, saved back ----------
/** Godot writes a Transform3D's basis row by row, then the origin. */
const fromGodot = (b, o) => new THREE.Matrix4().set(b[0], b[1], b[2], o[0], b[3], b[4], b[5], o[1], b[6], b[7], b[8], o[2], 0, 0, 0, 1);
const toGodot = (m) => { const e = m.elements; return [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10], e[12], e[13], e[14]]; };
const PX = 64; // 2D: pixels per unit, so a 2D scene sits flat at a sensible size
/** Each node as something to see and move: a box (a light as a small sun, a camera as a cone), in Godot's tree. */
function loadStandIn(nodes) {
  if (model) { choose(null); model.removeFromParent(); }
  const root = new THREE.Group();
  root.name = nodes[0]?.name || "Scene";
  root.userData.godot = { path: "." };
  const byPath = new Map([[".", root]]);
  const mat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, transparent: true, opacity: 0.85 });
  for (const n of nodes.slice(1)) {
    const parent = byPath.get(n.path.includes("/") ? n.path.slice(0, n.path.lastIndexOf("/")) : ".") ?? root;
    const t = n.type ?? (n.instance ? "instance" : "");
    // The real shape where the scene says it: Godot's own meshes at their sizes; a model file is loaded below; a node
    // with nothing to show (a group, a marker) is a small grey cube, so it can still be found and moved.
    const real = shapeGeo(n.shape);
    const geo = real ?? (/Light/.test(t) ? new THREE.SphereGeometry(0.12, 12, 8) : /Camera/.test(t) ? new THREE.ConeGeometry(0.15, 0.3, 12).rotateX(-Math.PI / 2) : n.model || n.scene || /MeshInstance/.test(t) ? new THREE.BoxGeometry(0.5, 0.5, 0.5) : new THREE.BoxGeometry(0.15, 0.15, 0.15));
    const o = new THREE.Mesh(geo, mat(real ? 0xc8ccd6 : /Light/.test(t) ? 0xffd25a : /Camera/.test(t) ? 0x6aa8ff : n.instance ? 0xb48cff : 0x8a8e99));
    o.name = n.name;
    if (n.transform) {
      fromGodot(n.transform.basis, n.transform.origin).decompose(o.position, o.quaternion, o.scale);
      o.userData.godot = { path: n.path, from: [...n.transform.basis, ...n.transform.origin] };
    } else if (n.position2d || /2D$|^Sprite|^Node2D|^Control/.test(t)) {
      const p2 = n.position2d ?? [0, 0];
      o.position.set(p2[0] / PX, -p2[1] / PX, 0);
      if (n.rotation2d) o.rotation.z = -n.rotation2d;
      if (n.scale2d) o.scale.set(n.scale2d[0], n.scale2d[1], 1);
      o.userData.godot = { path: n.path, from: p2, is2d: true, rot: n.rotation2d ?? 0, scl: n.scale2d ?? [1, 1] };
    } else o.userData.godot = { path: n.path };
    // Nodes of a scene placed in this one: shown for the shape, never saved (they belong to that other file).
    if (n.inner) o.userData.godot = { path: n.path, inner: true };
    // The outliner: its kind, and what is attached to it (Godot's Inspector: the node's type, its mesh or model, its
    // picture, its collision shape, its script, the scene it places).
    o.userData.icon = iconOf(t);
    o.userData.attached = [
      t && [iconOf(t), t, n.shape ? n.shape.kind : ""],
      n.model && ["🔷", n.model.split("/").pop(), T("aModel", "model")],
      n.texture && ["🖼", n.texture.split("/").pop(), T("aPicture", "picture")],
      n.collision && ["🧱", n.collision, ""],
      n.script && ["📜", n.script.split("/").pop(), T("aScript", "script")],
      n.scene && ["🎬", n.scene.split("/").pop(), T("aScene", "scene")],
    ].filter(Boolean);
    parent.add(o);
    byPath.set(n.path, o);
    if (n.model) void showModel(o, n.model);
    if (n.texture) void showSprite(o, n.texture, PX);
  }
  is2dScene = !nodes.some((n) => n.transform) && nodes.some((n) => n.position2d || /2D$/.test(n.type ?? ""));
  model = root; isolated = null; $("isolate").classList.remove("on");
  projectAsset = null;
  scene.add(model);
  meshes = [];
  rebuild();
  $("empty").hidden = true;
  // No chat here: the scene is where it goes back to.
  $("toGodot").hidden = false;
  $("toChat").hidden = true;
  msg(T("standIn", "A stand-in of the Godot scene: move things, then \"Save to the scene\" (with Godot closed)"));
}
/** An icon for a node / GameObject / actor by its kind, as the engines' outliners show one. */
function iconOf(kind = "") {
  return /Light/i.test(kind) ? "💡" : /Camera/i.test(kind) ? "🎥" : /Sprite|Texture/i.test(kind) ? "🖼" : /Collision|Collider|Shape/i.test(kind) ? "🧱" : /Audio|Sound/i.test(kind) ? "🔊" : /Player|Character/i.test(kind) ? "🧍" : /Anim/i.test(kind) ? "🎞" : /Script|MonoBehaviour|\.cs$|\.gd$/i.test(kind) ? "📜" : /TileMap|Tilemap|Grid/i.test(kind) ? "🗺" : /Blueprint/i.test(kind) ? "📘" : /Mesh|Model|instance/i.test(kind) ? "🔷" : /Rigid|Body/i.test(kind) ? "⚙" : /Canvas|Control|UI/i.test(kind) ? "🔲" : "▫";
}
let is2dScene = false;
/** A 2D sprite's picture, drawn on a flat plane at its size in pixels (centred, as Godot and Unity draw it). */
async function showSprite(o, path, pixelsPerUnit) {
  try {
    const bytes = await kesher.call("standin.asset", { path });
    const url = URL.createObjectURL(new Blob([bytes], { type: /\.svg$/i.test(path) ? "image/svg+xml" : "image/png" }));
    const tex = await new THREE.TextureLoader().loadAsync(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter; // pixel art stays sharp
    const w = tex.image.width / pixelsPerUnit, h = tex.image.height / pixelsPerUnit;
    const sprite = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide }));
    sprite.userData.generated = true;
    o.material = new THREE.MeshBasicMaterial({ visible: false });
    o.add(sprite);
  } catch (e) {
    msg(`${path}: ${e.message}`, true);
  }
}
/** Godot's built-in meshes as three.js shapes, at the same sizes (Godot's capsule height includes its two caps). */
function shapeGeo(s) {
  if (!s) return null;
  const [x = 1, y = 1, z = 1] = s.size ?? [];
  switch (s.kind) {
    case "box": return new THREE.BoxGeometry(x, y, z);
    case "sphere": return new THREE.SphereGeometry(s.radius, 24, 12).scale(1, (s.height ?? 2 * s.radius) / (2 * s.radius), 1);
    case "cylinder": return new THREE.CylinderGeometry(s.topRadius, s.bottomRadius, s.height, 24);
    case "capsule": return new THREE.CapsuleGeometry(s.radius, Math.max(0, s.height - 2 * s.radius), 6, 16);
    case "plane": return new THREE.PlaneGeometry(x, y).rotateX(-Math.PI / 2);
    case "prism": { const g = new THREE.CylinderGeometry(0, 0.5, 1, 3, 1).rotateY(Math.PI / 6); g.scale(x, y, z); return g; }
    case "torus": return new THREE.TorusGeometry((s.innerRadius + s.outerRadius) / 2, (s.outerRadius - s.innerRadius) / 2, 12, 32).rotateX(Math.PI / 2);
    default: return null;
  }
}
// The models the scene uses, loaded once each (a tree placed 40 times is read once) and kept light: a heavy one is
// simplified to about 50 000 triangles, which is enough to see where things are.
const MAX_TRIS = 50000;
const modelCache = new Map();
async function loadModel(path) {
  if (!modelCache.has(path)) {
    modelCache.set(path, (async () => {
      const bytes = await kesher.call("standin.asset", { path });
      // glTF / GLB (Godot, Unity with glTFast), FBX and OBJ (Unity's usual models).
      const shape = /\.fbx$/i.test(path) ? new FBXLoader().parse(bytes, "")
        : /\.obj$/i.test(path) ? new OBJLoader().parse(new TextDecoder().decode(bytes))
        : (await new Promise((resolve, reject) => localGltfLoader({ GLTFLoader, TextureLoader: THREE.TextureLoader }).parse(bytes, "", resolve, reject))).scene;
      const all = [];
      shape.traverse((m) => { if (m.isMesh) all.push(m); });
      const total = all.reduce((a, m) => a + tris(m), 0);
      if (total > MAX_TRIS) {
        const keep = MAX_TRIS / total;
        for (const m of all) {
          const g = m.geometry.index ? m.geometry : mergeVertices(m.geometry);
          const remove = Math.floor(g.attributes.position.count * (1 - keep));
          if (remove > 0) m.geometry = new SimplifyModifier().modify(g, remove);
        }
      }
      // One quiet material, so the scene reads as shapes and stays quick (no textures to load).
      const look = new THREE.MeshStandardMaterial({ color: 0xc8ccd6, roughness: 0.8 });
      for (const m of all) {
        m.material = look;
        if (!m.geometry.attributes.normal) m.geometry.computeVertexNormals();
      }
      // An FBX in centimetres (most exporters): Unity shows it in metres, so does the stand-in.
      const size = new THREE.Box3().setFromObject(shape).getSize(new THREE.Vector3());
      if (/\.fbx$/i.test(path) && Math.max(size.x, size.y, size.z) > 30) shape.scale.multiplyScalar(0.01);
      return shape;
    })());
  }
  return modelCache.get(path);
}
async function showModel(o, path, turn = false) {
  try {
    const shape = (await loadModel(path)).clone(true);
    // Unity turns a model to its left-handed space (x mirrored) and the stand-in turns the scene back (z mirrored):
    // together, half a turn about the up axis.
    if (turn) shape.rotation.y = Math.PI;
    shape.traverse((c) => (c.userData.generated = true));
    shape.userData.generated = true;
    // The box was only standing in: the node keeps its place and takes the model's look.
    o.material = new THREE.MeshBasicMaterial({ visible: false });
    o.add(shape);
    stats();
  } catch (e) {
    msg(`${path}: ${e.message}`, true);
  }
}
/** The nodes that moved, as Godot wants them, with what they were (to see whether they moved in Godot too). */
function godotChanges() {
  const out = [];
  model?.traverse((o) => {
    const g = o.userData.godot;
    if (!g || g.path === "." || g.inner) return;
    o.updateMatrix();
    if (g.is2d) {
      const p = [Math.round(o.position.x * PX * 1000) / 1000, Math.round(-o.position.y * PX * 1000) / 1000];
      // Turned or resized in 2D too: Godot's rotation (radians, clockwise on screen) and scale.
      const rot = Math.round(-o.rotation.z * 1e6) / 1e6, scl = [Math.round(o.scale.x * 1e6) / 1e6, Math.round(o.scale.y * 1e6) / 1e6];
      const moved = Math.abs(p[0] - g.from[0]) > 1e-3 || Math.abs(p[1] - g.from[1]) > 1e-3;
      const turned = Math.abs(rot - g.rot) > 1e-5, resized = scl.some((x, i) => Math.abs(x - g.scl[i]) > 1e-5);
      if (moved || turned || resized) out.push({ path: g.path, from: g.from, position2d: p, ...(turned ? { rotation2d: rot } : {}), ...(resized ? { scale2d: scl } : {}) });
      return;
    }
    const now = toGodot(o.matrix).map((x) => Math.round(x * 1e6) / 1e6);
    const was = g.from ?? [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
    if (now.some((x, i) => Math.abs(x - was[i]) > 1e-4)) out.push({ path: g.path, ...(g.from ? { from: g.from } : {}), transform: { basis: now.slice(0, 9), origin: now.slice(9) } });
  });
  return out;
}
$("toGodot").onclick = async () => {
  restoreRest();
  const changes = godotChanges();
  if (!changes.length) return msg(T("noMoves", "Nothing moved yet"));
  busy(T("savingScene", "Saving into the scene…"));
  try {
    let r = await kesher.call("godot.saveScene", { changes });
    if (r.code === "conflict" && confirm(`${T("clash", "These moved in Godot too:")} ${r.conflicts.join(", ")}. ${T("keepMine", "Keep your moves?")}`)) r = await kesher.call("godot.saveScene", { changes, keep: "mine" });
    if (r.ok) {
      // What is in the file now is the new "before".
      model.traverse((o) => { const g = o.userData.godot; if (!g || g.path === ".") return; if (g.is2d) { g.from = [o.position.x * PX, -o.position.y * PX]; g.rot = -o.rotation.z; g.scl = [o.scale.x, o.scale.y]; } else g.from = toGodot(o.matrix); });
      // Godot open: the moves went into its open scene (one Ctrl+Z there), and she saves them there.
      const where = r.inEditor ? T("inGodot", "In Godot's open scene (one Ctrl+Z; save it there)") : T("sceneSaved", "Saved into the scene");
      msg(`${where}: ${r.written}${r.missing?.length ? ` · ${T("notFound", "not found")}: ${r.missing.join(", ")}` : ""}${r.conflicts?.length ? ` · ${T("movedThere", "moved in Godot too, left as there")}: ${r.conflicts.join(", ")}` : ""}`, !!r.conflicts?.length);
    } else msg(r.error, true);
  } catch (e) { msg(e.message, true); } finally { busy(""); }
};
// ---------- a Unity scene without Unity: the same stand-in, Unity's left-handed space turned to ours and back ----------
// Unity: x right, y up, z forward (left-handed); here z points back: z and the quaternion's x and y change sign.
const fromUnity = (p, q) => ({ p: new THREE.Vector3(p[0], p[1], -p[2]), q: new THREE.Quaternion(-q[0], -q[1], q[2], q[3]) });
const toUnity = (o) => ({ position: [o.position.x, o.position.y, -o.position.z], rotation: [-o.quaternion.x, -o.quaternion.y, o.quaternion.z, o.quaternion.w], scale: [o.scale.x, o.scale.y, o.scale.z] });
// Off in Unity (m_IsActive 0): hidden unless "Inactive" is on (Unity's Scene view hides them too).
let showInactive = false;
/** The Unity stand-in's objects that are off in Unity, shown or hidden. */
function applyInactive() {
  model?.traverse((o) => { if (o.userData.inactive) o.visible = showInactive && !(o.userData.uiRoot && !showUi); });
  $("inactive").classList.toggle("on", showInactive);
  $("inactive").setAttribute("aria-pressed", String(showInactive));
  renderParts();
}
$("inactive").onclick = () => { showInactive = !showInactive; applyInactive(); };
// The UI layer (the scene's canvases) is on by default and can be hidden to see the game itself.
let showUi = true;
function applyUiLayer() {
  model?.traverse((o) => { if (o.userData.uiRoot) o.visible = showUi && !(o.userData.inactive && !showInactive); });
  $("uiLayer").classList.toggle("on", showUi);
  $("uiLayer").setAttribute("aria-pressed", String(showUi));
}
$("uiLayer").onclick = () => { showUi = !showUi; applyUiLayer(); };
/** Textures by picture, shared by every sprite and tile cut from it. */
const unityTextures = new Map();
function unityTexture(path) {
  if (!unityTextures.has(path)) {
    unityTextures.set(path, kesher.call("standin.asset", { path }).then(async (bytes) => {
      const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      try {
        const tex = await new THREE.TextureLoader().loadAsync(url);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.magFilter = THREE.NearestFilter; // pixel art stays sharp
        return tex;
      } finally { URL.revokeObjectURL(url); }
    }));
  }
  return unityTextures.get(path);
}
/** A flat quad for one sprite of a picture: its rect's size in units around its pivot, its UVs on that rect. */
function spriteGeo(tex, s, size) {
  const W = tex.image.width, H = tex.image.height;
  const [x, y, w, h] = s.rect ?? [0, 0, W, H];
  const ppu = s.ppu || 100;
  const [sw, sh] = size ?? [w / ppu, h / ppu];
  const [px, py] = s.pivot ?? [0.5, 0.5];
  const g = new THREE.PlaneGeometry(sw, sh).translate((0.5 - px) * sw, (0.5 - py) * sh, 0);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (x + uv.getX(i) * w) / W, (y + uv.getY(i) * h) / H);
  return g;
}
/**
 * A SpriteRenderer: its sprite cut from the picture by the .meta's rect (a sheet's sprite), at its pixels per unit and
 * pivot (a sliced / tiled one at its drawn size), tinted, flipped, drawn in its sorting order.
 */
async function showUnitySprite(o, path, s) {
  try {
    const tex = await unityTexture(path);
    const m = new THREE.Mesh(spriteGeo(tex, s, s.size), new THREE.MeshBasicMaterial({ map: tex, color: unityColor(s.color), opacity: s.color?.[3] ?? 1, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    m.scale.set(s.flip?.[0] ? -1 : 1, s.flip?.[1] ? -1 : 1, 1);
    m.renderOrder = o.userData.sortRank ?? 1;
    m.userData.generated = true;
    o.material = new THREE.MeshBasicMaterial({ visible: false });
    o.add(m);
  } catch (e) {
    msg(`${path}: ${e.message}`, true);
  }
}
/** A Tilemap's cells: one instanced quad per sprite, each cell at its grid place (anchor in the cell), tinted. Read only. */
async function showTilemap(o, t) {
  o.material = new THREE.MeshBasicMaterial({ visible: false });
  const cells = new Map();
  for (let i = 0; i < t.tiles.length; i += 4) { const k = t.tiles[i + 2]; if (!cells.has(k)) cells.set(k, []); cells.get(k).push(i); }
  for (const [k, list] of cells) {
    const s = t.sprites[k];
    if (!s?.path) continue;
    try {
      const tex = await unityTexture(s.path);
      const im = new THREE.InstancedMesh(spriteGeo(tex, s), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide }), list.length);
      const at = new THREE.Matrix4();
      list.forEach((i, n) => {
        at.makeTranslation((t.tiles[i] + t.anchor[0]) * t.cell[0], (t.tiles[i + 1] + t.anchor[1]) * t.cell[1], 0);
        im.setMatrixAt(n, at);
        im.setColorAt(n, unityColor(t.colors[t.tiles[i + 3]] ?? [1, 1, 1]));
      });
      im.computeBoundingBox();
      im.computeBoundingSphere();
      im.renderOrder = o.userData.sortRank ?? 1;
      im.userData.generated = true;
      o.add(im);
    } catch (e) {
      msg(`${s.path}: ${e.message}`, true);
    }
  }
  stats();
}
/** A SpriteShape: its spline's outline (the filled shape is made by Unity). */
function shapeLine(sh) {
  const pts = sh.points.map(([x, y]) => new THREE.Vector3(x, y, 0));
  const line = new (sh.closed ? THREE.LineLoop : THREE.Line)(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x7ee08a }));
  line.userData.generated = true;
  return line;
}
/** Unity's colours are sRGB (0–1). */
const unityColor = ([r, g, b] = [1, 1, 1]) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
/**
 * A uGUI object (RectTransform): a flat rect of its size around its pivot, drawn in the Hierarchy's order over the
 * scene (as a Screen Space canvas draws). An Image shows its colour and sprite; a text is drawn on a canvas texture.
 */
function uiNode(u) {
  const [w, h] = u.ui.size, [px, py] = u.ui.pivot;
  const geo = new THREE.PlaneGeometry(Math.max(Math.abs(w), 1e-3), Math.max(Math.abs(h), 1e-3)).translate((0.5 - px) * w, (0.5 - py) * h, 0);
  const o = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: unityColor(u.ui.color), transparent: true, opacity: u.ui.color?.[3] ?? 1, side: THREE.DoubleSide, depthTest: false, depthWrite: false, visible: !!u.ui.color && !u.ui.image }));
  // UI draws over the 2D world (sprites and tilemaps take 1 … 99 999).
  o.renderOrder = 100000 + u.ui.order * 2;
  o.userData.uiOrder = o.renderOrder;
  if (u.ui.image) void showUiImage(o, u.ui.image);
  if (u.ui.text?.value.trim()) o.add(uiText(u.ui.text, w, h, px, py, o.renderOrder + 1));
  if (u.ui.canvas) o.userData.uiRoot = true;
  return o;
}
/** An Image's sprite (its whole picture; a 9-sliced one is stretched), tinted by its colour. */
async function showUiImage(o, path) {
  try {
    const bytes = await kesher.call("standin.asset", { path });
    const url = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
    const tex = await new THREE.TextureLoader().loadAsync(url);
    URL.revokeObjectURL(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    o.material.map = tex;
    o.material.visible = true;
    o.material.needsUpdate = true;
  } catch (e) {
    msg(`${path}: ${e.message}`, true);
  }
}
/**
 * A TextMeshPro / Text label: its words wrapped in its rect's width at its font size (in the rect's own units, so a
 * 36 label in a 400 × 80 rect is 36 of 80 high, whatever the world's scale) and colour. Auto size takes the biggest size
 * between its minimum and maximum that fits the rect. Text taller than its rect overflows it as TMP does (from the top,
 * the middle or the bottom, by its alignment). Drawn on a canvas texture sharp for its size (at most 2048 px a side).
 */
function uiText(t, w, h, px, py, order) {
  const W = Math.max(Math.abs(w), 1e-3), H = Math.max(Math.abs(h), 1e-3);
  const k = Math.max(1e-3, Math.min(4, 2048 / Math.max(W, H), Math.sqrt(2e6 / (W * H))));
  const meas = document.createElement("canvas").getContext("2d");
  meas.direction = /[֐-׿؀-ۿ]/.test(t.value) ? "rtl" : "ltr";
  const lay = (size) => {
    meas.font = `${size * k}px system-ui, "Segoe UI", Arial, sans-serif`;
    const lines = [];
    for (const para of t.value.split("\n")) {
      let line = "";
      if (t.wrap === false) { lines.push(para); continue; }
      for (const word of para.split(/(\s+)/)) {
        const next = line + word;
        if (line.trim() && meas.measureText(next).width > W * k) { lines.push(line.trimEnd()); line = word.trimStart(); } else line = next;
      }
      lines.push(line);
    }
    return lines;
  };
  const fits = (size, lines) => lines.length * size * 1.2 <= H && lines.every((l) => meas.measureText(l).width <= W * k);
  let size = t.size, lines = lay(size);
  if (t.auto) {
    const lo = Math.max(t.min ?? 1e-3, 1e-3);
    size = Math.max(t.max ?? t.size, lo);
    lines = lay(size);
    while (size > lo && !fits(size, lines)) lines = lay((size = Math.max(lo, size * 0.92)));
  }
  const lh = size * 1.2, total = lines.length * lh, tall = Math.max(H, total);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.min(2048, Math.round(W * k))); c.height = Math.max(1, Math.min(2048, Math.round(tall * k)));
  const ctx = c.getContext("2d");
  ctx.direction = meas.direction;
  ctx.font = `${size * k}px system-ui, "Segoe UI", Arial, sans-serif`;
  // The text block's top inside the canvas: the canvas is as tall as the taller of the rect and the text.
  const top = t.valign === "top" ? 0 : t.valign === "bottom" ? tall - total : (tall - total) / 2;
  ctx.fillStyle = `rgba(${t.color.slice(0, 3).map((v) => Math.round(v * 255)).join(",")},${t.color[3] ?? 1})`;
  ctx.textBaseline = "middle";
  ctx.textAlign = t.align;
  const x = t.align === "center" ? c.width / 2 : t.align === "right" ? c.width : 0;
  lines.forEach((l, i) => ctx.fillText(l, x, (top + lh * (i + 0.5)) * k));
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  // The plane's edge meets the rect's on the side the text hangs from.
  const rectTop = (1 - py) * H, rectBottom = -py * H;
  const midY = t.valign === "top" ? rectTop - tall / 2 : t.valign === "bottom" ? rectBottom + tall / 2 : (rectTop + rectBottom) / 2;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(W, tall).translate((0.5 - px) * W, midY, 0), new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthTest: false, depthWrite: false }));
  m.renderOrder = order;
  m.userData.uiOrder = order;
  m.userData.generated = true;
  return m;
}
function loadUnityStandIn(objects, view, canvas) {
  if (model) { choose(null); model.removeFromParent(); }
  const root = new THREE.Group();
  root.name = "Scene";
  const byId = new Map();
  const mat = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, transparent: true, opacity: 0.85 });
  // Unity's built-in meshes at their sizes (a cylinder and a capsule are 2 high, a plane 10 × 10, a quad faces you).
  const sorted = [];
  const builtin = { cube: () => new THREE.BoxGeometry(1, 1, 1), sphere: () => new THREE.SphereGeometry(0.5, 24, 12), cylinder: () => new THREE.CylinderGeometry(0.5, 0.5, 2, 24), capsule: () => new THREE.CapsuleGeometry(0.5, 1, 6, 16), plane: () => new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2), quad: () => new THREE.PlaneGeometry(1, 1) };
  for (const u of objects) {
    let o;
    if (u.ui) o = uiNode(u);
    else {
      const real = u.look?.builtin && builtin[u.look.builtin]?.();
      const geo = real ?? (u.model ? new THREE.BoxGeometry(0.5, 0.5, 0.5) : new THREE.BoxGeometry(0.15, 0.15, 0.15));
      o = new THREE.Mesh(geo, real ? new THREE.MeshStandardMaterial({ color: 0xc8ccd6, roughness: 0.8, side: u.look.builtin === "quad" || u.look.builtin === "plane" ? THREE.DoubleSide : THREE.FrontSide }) : mat(u.prefab ? 0xb48cff : /light/i.test(u.name) ? 0xffd25a : /camera/i.test(u.name) ? 0x6aa8ff : 0x8a8e99));
    }
    o.name = u.name;
    const { p, q } = fromUnity(u.position, u.rotation);
    o.position.copy(p); o.quaternion.copy(q); o.scale.set(...u.scale);
    o.userData.unity = { id: u.id, name: u.name, from: { position: u.position, rotation: u.rotation, scale: u.scale } };
    // UI (laid out by anchors) and a placed prefab's inner objects are not moved from here (their moves would be wrong).
    if (u.readOnly) o.userData.readOnly = u.readOnly;
    if (u.active === false) { o.userData.inactive = true; o.visible = showInactive; }
    byId.set(u.id, o);
    if (u.model) void showModel(o, u.model, true);
    if (u.sprite && u.spriteInfo) void showUnitySprite(o, u.sprite, u.spriteInfo);
    else if (u.sprite) void showSprite(o, u.sprite, 100);
    if (u.tilemap) void showTilemap(o, u.tilemap);
    if (u.shape) o.add(shapeLine(u.shape));
    if (u.spriteInfo || u.tilemap) sorted.push({ o, sort: u.tilemap?.sort ?? u.spriteInfo.sort, z: u.position[2] });
    // The outliner: Unity's Inspector, its components in order (a script by its file's name).
    o.userData.icon = iconOf(u.components?.find((c) => c !== "Transform" && c !== "MeshFilter" && c !== "MeshRenderer") ?? (u.model || u.look ? "Mesh" : ""));
    o.userData.attached = [["↔", u.ui ? "RectTransform" : "Transform", u.ui ? u.ui.size.map((v) => Math.round(v)).join(" × ") : ""], ...(u.components ?? []).map((c) => [iconOf(c), c, c === "MeshFilter" && u.look?.builtin ? u.look.builtin : ""]), ...(u.model ? [["🔷", u.model.split("/").pop(), u.prefab ? T("aPlaced", "placed") : ""]] : []), ...(u.ui?.text?.value ? [["🔤", u.ui.text.value.slice(0, 60), ""]] : [])];
  }
  // Parents after all are made (the file need not list a parent first).
  for (const u of objects) (byId.get(u.parent) ?? root).add(byId.get(u.id));
  // 2D draw order: sorting layer, then order in layer, then farther (Unity's larger z) first; not by depth.
  sorted.sort((a, b) => a.sort[0] - b.sort[0] || a.sort[1] - b.sort[1] || b.z - a.z).forEach((s, i) => (s.o.userData.sortRank = 1 + i));
  // A 2D scene: sprites or UI, and no 3D meshes or models (the server says; older servers: the same rule here).
  is2dScene = view ? view === "2d" : objects.some((u) => u.ui || u.components?.includes("SpriteRenderer")) && !objects.some((u) => u.model || u.components?.includes("MeshFilter"));
  // A Screen Space canvas is its own panel at its pixel scale, fitted over the game's box (not in world units).
  if (canvas) {
    for (const u of objects) {
      const o = byId.get(u.id);
      if (u.ui?.canvas !== "screen" || o.parent !== root) continue;
      o.position.set(canvas.center[0], canvas.center[1], 0);
      o.scale.setScalar(canvas.scale);
    }
  }
  $("uiLayer").hidden = !objects.some((u) => u.ui?.canvas);
  showUi = true;
  $("uiLayer").classList.toggle("on", true);
  $("uiLayer").setAttribute("aria-pressed", "true");
  $("uiLayer").title = T("uiLayerT", "Show or hide the UI layer (canvases)");
  $("inactive").hidden = !objects.some((u) => u.active === false);
  $("inactive").classList.toggle("on", showInactive);
  $("inactive").title = T("inactiveT", "Show the objects that are off in Unity");
  model = root; isolated = null; $("isolate").classList.remove("on");
  projectAsset = null;
  scene.add(model);
  meshes = [];
  rebuild();
  $("empty").hidden = true;
  $("toGodot").hidden = false;
  $("toGodot").textContent = T("toUnity", "Save for Unity");
  $("toChat").hidden = true;
  $("toGodot").onclick = saveUnity;
  msg(T("standInUnity", "A stand-in of the Unity scene: move things, then \"Save for Unity\"; Unity takes them in when the scene is open"));
}
/** The box the server found around what is visible (Unity's space), in ours: the first view frames it. */
function unityBounds(b) {
  if (!b?.min || !b?.max) return null;
  return new THREE.Box3(new THREE.Vector3(b.min[0], b.min[1], -b.max[2]), new THREE.Vector3(b.max[0], b.max[1], -b.min[2]));
}
// ---------- an Unreal level without Unreal ----------
// Unreal: centimetres, Z up, left-handed; three.js: metres, Y up, right-handed. Swapping Y and Z does both turns, and
// is its own inverse (the same mapping goes back).
const fromUnreal = (p, q, s) => { const t = unrealToThree(p, q, s); return { p: new THREE.Vector3(...t.p), q: new THREE.Quaternion(...t.q), s: new THREE.Vector3(...t.s) }; };
function toUnreal(o) {
  const p = o.position, q = o.quaternion, s = o.scale;
  return { position: [p.x * 100, p.z * 100, p.y * 100], rotation: [-q.x, -q.z, -q.y, q.w], scale: [s.x, s.z, s.y] };
}
const unrealMeshes = new Map();
/** A static mesh's shape (its lightest LOD, from the Bridge plugin), once per mesh; too heavy: its bounds as a box. */
function unrealMesh(path) {
  if (!unrealMeshes.has(path)) {
    unrealMeshes.set(path, kesher.call("standin.asset", { path }).then((r) => {
      if (r.corners) {
        const bin = atob(r.corners);
        const f = new Float32Array(bin.length / 4);
        const v = new DataView(new Uint8Array([...bin].map((c) => c.charCodeAt(0))).buffer);
        for (let i = 0; i < f.length; i++) f[i] = v.getFloat32(i * 4, true);
        // Each corner to three.js, and each triangle's winding turned (the swap mirrors).
        const out = new Float32Array(f.length);
        for (let t = 0; t < f.length; t += 9) {
          for (const [k, from] of [[0, 0], [1, 2], [2, 1]]) {
            out[t + k * 3] = f[t + from * 3] * 0.01;
            out[t + k * 3 + 1] = f[t + from * 3 + 2] * 0.01;
            out[t + k * 3 + 2] = f[t + from * 3 + 1] * 0.01;
          }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(out, 3));
        g.computeVertexNormals();
        return g;
      }
      const [a, b] = [fromUnreal(r.min, [0, 0, 0, 1], [1, 1, 1]).p, fromUnreal(r.max, [0, 0, 0, 1], [1, 1, 1]).p];
      const size = b.clone().sub(a);
      return new THREE.BoxGeometry(Math.abs(size.x), Math.abs(size.y), Math.abs(size.z)).translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    }));
  }
  return unrealMeshes.get(path);
}
const iconTextures = new Map();
/** A small picture of an emoji for the lights, PlayerStart and cameras (drawn on top, so it shows through walls). */
function iconSprite(emoji) {
  if (!iconTextures.has(emoji)) {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    g.font = "48px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(emoji, 32, 36);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    iconTextures.set(emoji, tex);
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: iconTextures.get(emoji), depthTest: false, transparent: true }));
  sprite.userData.generated = true;
  sprite.renderOrder = 10;
  return sprite;
}
function loadUnrealStandIn(u) {
  if (model) { choose(null); model.removeFromParent(); }
  const root = new THREE.Group();
  root.name = "Level";
  const byId = new Map();
  const kinds = new Map(), icons = [], localBoxes = new Map(), loading = [];
  // Both sides: a mesh's winding is not always what the mirror makes of it, and a shape seen from inside still reads.
  const look = new THREE.MeshStandardMaterial({ color: 0xc8ccd6, roughness: 0.8, side: THREE.DoubleSide });
  for (const a of u.actors) {
    const marker = /Light/.test(a.class) ? 0xffd25a : /Camera|PlayerStart/.test(a.class) ? 0x6aa8ff : 0x8a8e99;
    const o = new THREE.Mesh(a.mesh ? new THREE.BoxGeometry(0.5, 0.5, 0.5) : new THREE.BoxGeometry(0.15, 0.15, 0.15), a.mesh ? new THREE.MeshBasicMaterial({ visible: false }) : new THREE.MeshStandardMaterial({ color: marker }));
    o.name = a.name || a.id;
    const kind = classifyActor(a);
    kinds.set(a.id, kind);
    // A BSP brush: the bridge sends no geometry, so its bounds are drawn as a translucent box (and it can be chosen).
    if (kind === "brush") {
      const b = brushBox(a);
      o.geometry = new THREE.BoxGeometry(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]).translate((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
      o.material = new THREE.MeshStandardMaterial({ color: 0x6aa8ff, transparent: true, opacity: 0.25, depthWrite: false, side: THREE.DoubleSide });
    }
    if (kind === "light" || kind === "marker" || kind === "other") {
      const icon = iconSprite(kind === "light" ? "💡" : /Camera/.test(a.class) ? "🎥" : kind === "marker" ? "🎯" : "◆");
      o.add(icon); icons.push({ o, icon });
    }
    const t = fromUnreal(a.position, a.rotation, a.scale);
    o.position.copy(t.p); o.quaternion.copy(t.q); o.scale.copy(t.s);
    o.userData.unreal = { id: a.id, from: { position: a.position, rotation: a.rotation }, scale: a.scale };
    // The outliner: Unreal's Details, its components (and its Blueprint).
    o.userData.icon = iconOf(a.components?.find((c) => c.startsWith("Blueprint:")) ? "Blueprint" : a.class);
    o.userData.attached = (a.components ?? []).map((c) => (c.startsWith("Blueprint:") ? ["📘", c.slice(10), "Blueprint"] : [iconOf(c), c, c === "StaticMeshComponent" && a.mesh ? a.mesh.split("/").pop().split(".")[0] : ""]));
    byId.set(a.id, o);
    if (a.mesh) {
      loading.push(unrealMesh(a.mesh).then((g) => {
        const m = new THREE.Mesh(g, look);
        m.userData.generated = true;
        if (a.meshAt) { const at = fromUnreal(a.meshAt.position, a.meshAt.rotation, a.meshAt.scale); m.position.copy(at.p); m.quaternion.copy(at.q); m.scale.copy(at.s); }
        o.add(m);
        g.computeBoundingBox();
        localBoxes.set(a.id, { min: g.boundingBox.min.toArray(), max: g.boundingBox.max.toArray() });
        stats();
      }, (e) => msg(`${a.mesh}: ${e.message}`, true)));
    }
  }
  // The Outliner's folders (not saved: only a way to find things), then each actor under its parent or its folder.
  const folders = new Map();
  const folder = (path) => {
    if (!path) return root;
    if (!folders.has(path)) {
      const g = new THREE.Group();
      g.name = path.split("/").pop();
      g.userData.icon = "📁";
      folders.set(path, g);
      folder(path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "").add(g);
    }
    return folders.get(path);
  };
  for (const a of u.actors) (byId.get(a.parent) ?? folder(a.folder)).add(byId.get(a.id));
  is2dScene = u.actors.some((a) => /^Paper/.test(a.class)) && !u.actors.some((a) => a.mesh && !/^Paper/.test(a.class));
  model = root; isolated = null; $("isolate").classList.remove("on");
  projectAsset = null;
  scene.add(model);
  rebuild();
  $("empty").hidden = true;
  $("toGodot").hidden = false;
  $("toGodot").textContent = T("toUnreal", "Save to the level");
  $("toChat").hidden = true;
  $("toGodot").onclick = saveUnreal;
  // The first view frames what is visible (models and brushes; not the sky, lights or settings), once now (what is
  // known: brushes, icons) and again when the shapes have come in, unless something is chosen by then. Frame all (A)
  // and the Frame button without a choice go back to this box.
  const refit = () => {
    const f = levelFrame(u.actors, (a) => localBoxes.get(a.id) ?? null);
    const box = f.box ? new THREE.Box3(new THREE.Vector3(...f.box.min), new THREE.Vector3(...f.box.max)) : null;
    model.userData.frameBox = box;
    // Icons and the chosen-by-click boxes of lights and markers: a small part of the level's size, never a speck.
    const size = box ? Math.max(0.3, box.getSize(new THREE.Vector3()).length() * 0.02) : 0.5;
    for (const { o, icon } of icons) {
      const k = (Math.abs(o.scale.x) + Math.abs(o.scale.y) + Math.abs(o.scale.z)) / 3 || 1;
      icon.scale.setScalar(size / k);
      o.geometry.dispose();
      o.geometry = new THREE.BoxGeometry(size / k, size / k, size / k);
      o.material.visible = false;
    }
    return { f, box };
  };
  const first = refit();
  if (first.box) frame(model, first.box);
  // A level of lights and settings: said on the screen, not left as an empty view.
  const note = $("empty");
  note.classList.toggle("note", !first.f.visual);
  note.hidden = first.f.visual;
  if (!first.f.visual) note.textContent = T("levelNoModels", "This level has only lights/settings — no models");
  void Promise.allSettled(loading).then(() => {
    if (model !== root || chosen) return;
    const again = refit();
    if (again.box) frame(model, again.box);
  });
  msg(u.cached ? T("standInUnrealKept", "The level as last read (Unreal is closed): move things, then \"Save to the level\"") : T("standInUnreal", "A stand-in of the Unreal level: move things, then \"Save to the level\""));
}
async function saveUnreal() {
  restoreRest();
  const moves = [];
  model?.traverse((o) => {
    const u = o.userData.unreal;
    if (!u) return;
    const to = toUnreal(o);
    const moved = to.position.some((x, i) => Math.abs(x - u.from.position[i]) > 0.05) || new THREE.Quaternion(...to.rotation).angleTo(new THREE.Quaternion(...u.from.rotation)) > 2e-3 || to.scale.some((x, i) => Math.abs(x - u.scale[i]) > 1e-4);
    if (moved) moves.push({ id: u.id, from: u.from, to });
  });
  if (!moves.length) return msg(T("noMoves", "Nothing moved yet"));
  busy(T("savingScene", "Saving into the scene…"));
  try {
    const r = await kesher.call("unreal.saveLevel", { moves });
    model.traverse((o) => { if (o.userData.unreal) { const t = toUnreal(o); o.userData.unreal.from = { position: t.position, rotation: t.rotation }; o.userData.unreal.scale = t.scale; } });
    msg(`${T("unrealMoved", "Moved in Unreal")}: ${r.moved}${r.saved ? ` · ${T("unrealSaved", "saved")}` : ""}${r.clashes?.length ? ` · ${T("unrealClash", "moved in Unreal too, left as they are")}: ${r.clashes.join(", ")}` : ""}`, !!r.clashes?.length);
  } catch (e) { msg(e.message, true); } finally { busy(""); }
}
async function saveUnity() {
  restoreRest();
  const moves = [];
  model?.traverse((o) => {
    const u = o.userData.unity;
    // UI and a prefab's inner objects are never queued (their YAML is not a plain Transform move).
    if (!u || o.userData.readOnly) return;
    const to = toUnity(o);
    const moved = to.position.some((x, i) => Math.abs(x - u.from.position[i]) > 1e-4) || to.scale.some((x, i) => Math.abs(x - u.from.scale[i]) > 1e-4) || new THREE.Quaternion(...to.rotation).angleTo(new THREE.Quaternion(...u.from.rotation)) > 2e-3;
    if (moved) moves.push({ id: u.id, name: u.name, from: u.from, to });
  });
  if (!moves.length) return msg(T("noMoves", "Nothing moved yet"));
  busy(T("savingScene", "Saving into the scene…"));
  try {
    const r = await kesher.call("unity.saveScene", { moves });
    model.traverse((o) => { if (o.userData.unity) o.userData.unity.from = toUnity(o); });
    msg(`${T("unityQueued", "Waiting for Unity")}: ${r.queued} · ${T("unityHow", "Unity takes them in when the scene is open (one Ctrl+Z)")}`);
  } catch (e) { msg(e.message, true); } finally { busy(""); }
}
async function open() {
  busy(T("loading", "Loading the model…"));
  try {
    const input = await kesher.call("editor.input");
    if (input?.guest) enterGuest(input.guest.role);
    if (input?.unity) {
      name = input.name; $("name").textContent = name;
      loadUnityStandIn(input.unity.objects, input.unity.view, input.unity.canvas);
      set2D(is2dScene);
      // The first view frames what is visible (the server's box: inactive and scale-0 objects left out).
      const box = unityBounds(input.unity.bounds);
      if (box) frame(model, box);
      $("dims").hidden = false; stats(); startTogether(); return;
    }
    if (input?.unreal) { name = input.name; $("name").textContent = name; loadUnrealStandIn(input.unreal); set2D(is2dScene); $("dims").hidden = false; stats(); startTogether(); return; }
    if (input?.godot) { name = input.name; $("name").textContent = name; loadStandIn(input.godot.nodes); set2D(is2dScene); $("dims").hidden = false; stats(); startTogether(); return; }
    if (!input?.bytes) return;
    name = input.name;
    $("name").textContent = name;
    await load(input.bytes);
    // Back from the image editor: the new texture into the slot it was made for.
    const back = /^(\d+):(map|roughnessMap|normalMap)$/.exec(input.back?.data ? input.back.slot : "");
    if (back) {
      const mesh = meshes.filter((p) => !isGenerated(p.mesh))[Number(back[1])]?.mesh;
      $("texKind").value = back[2];
      if (mesh) { await setTexture(mesh, input.back.data, back[2]); msg(T("texBack", "The texture came back from the image editor")); setTimeout(() => choose(mesh), 0); }
    }
    frame(model);
    stats();
  } catch (e) { msg(e.message || "The model could not be read.", true); } finally { busy(""); }
}

// ---------- the scene tree and the chosen object ----------
const matOf = (m) => (Array.isArray(m.material) ? m.material[0] : m.material);
const label = (o) => o.name || (o.isMesh ? T("unnamed", "Part") : "·");
/** The meshes and the tree again, after a change of structure (duplicate, delete, undo). */
function rebuild() {
  meshes = [];
  model?.traverse((o) => { if (o.isMesh) meshes.push({ mesh: o, name: label(o) }); });
  matGraph.restoreGraphs(model); // graphs kept in a GLB's materials, and on duplicated parts
  // A click on a piece a modifier made chooses the object it belongs to.
  renderParts();
}
function tris(obj) { let n = 0; obj.traverse((o) => { if (o.isMesh) { const g = o.geometry; n += (g.index ? g.index.count : g.attributes.position.count) / 3; } }); return Math.round(n); }
const isGenerated = (o) => { for (let x = o; x; x = x.parent) if (x.userData.generated) return true; return false; };
function stats() { $("stats").textContent = model ? `${meshes.filter((p) => !isGenerated(p.mesh)).length} ${T("parts", "parts")} · ${tris(model).toLocaleString()} ${T("tris", "triangles")}` : ""; }
/** Groups that hold a single mesh and nothing else are shown as that mesh (files often wrap each mesh in a node). */
const shown = (o) => (o.children.length === 1 && !o.isMesh && o.children[0].isMesh && !o.children[0].children.length && !o.children[0].userData.generated ? o.children[0] : o);
function renderParts() {
  nodes = [];
  // The outliner's search: what matches, with the way down to it (as the engines' Hierarchy search shows it).
  const q = ($("partSearch")?.value ?? "").trim().toLowerCase();
  const hit = (o) => !q || label(o).toLowerCase().includes(q) || (o.userData.attached ?? []).some((a) => String(a[1]).toLowerCase().includes(q)) || o.children.some((c) => !c.userData.generated && hit(shown(c)));
  const walk = (o, depth) => { for (const c of o.children) { if (c.userData.generated) continue; const s2 = shown(c); if (!hit(s2)) continue; nodes.push({ obj: s2, depth }); if (!folded.has(s2.uuid) || q) walk(s2, depth + 1); } };
  if (model) walk(model, 0);
  $("partList").replaceChildren(...nodes.map(({ obj, depth }) => {
    const li = document.createElement("li");
    li.className = `${obj === chosen ? "on" : ""}${obj.visible ? "" : " off"}`;
    li.style.paddingInlineStart = `${6 + depth * 14}px`;
    const tw = document.createElement("span");
    tw.className = "tw";
    const kids = obj.children.filter((c) => !c.userData.generated).length;
    tw.textContent = kids ? (folded.has(obj.uuid) ? "▸" : "▾") : "";
    tw.onclick = (e) => { e.stopPropagation(); if (folded.has(obj.uuid)) folded.delete(obj.uuid); else folded.add(obj.uuid); renderParts(); };
    const eye = document.createElement("button");
    eye.textContent = obj.visible ? "👁" : "◌";
    eye.title = obj.visible ? T("hide", "Hide") : T("show", "Show");
    eye.onclick = (e) => { e.stopPropagation(); remember(); obj.visible = !obj.visible; renderParts(); };
    const n = document.createElement("span");
    n.dir = "auto";
    n.className = "nm";
    n.textContent = `${kids && !obj.isMesh ? `${label(obj)} (${kids})` : label(obj)}${obj.userData.mods?.some((m) => m.on) ? " ⚙" : ""}`;
    const ic = document.createElement("span");
    ic.className = "ic";
    ic.textContent = obj.userData.icon ?? "";
    // The lock (Unity's and Unreal's): a locked object is not chosen by a click in the view, nor moved.
    const lock = document.createElement("button");
    lock.textContent = obj.userData.locked ? "🔒" : "🔓";
    lock.title = obj.userData.locked ? T("unlock", "Unlock") : T("lock", "Lock");
    lock.onclick = (e) => { e.stopPropagation(); obj.userData.locked = !obj.userData.locked; if (obj.userData.locked && chosen === obj) gizmo.detach(); renderParts(); };
    // UI and a prefab's inner objects: a fixed lock (they are edited in Unity).
    const ro = document.createElement("span");
    ro.className = "ro";
    ro.textContent = "🔒";
    ro.title = obj.userData.readOnly === "tilemap" ? T("readOnlyTile", "Tilemaps: edit in Unity") : T("readOnly", "UI and prefab children: edit in Unity");
    ro.setAttribute("aria-label", ro.title);
    li.dataset.id = obj.uuid;
    // The drag handle (a finger works too): drop on a row's middle to put the part under it, on an edge to put it beside it.
    const grab = obj !== model && !obj.userData.locked && !obj.userData.readOnly && !guestRole ? dragHandle(obj) : null;
    li.append(...(grab ? [grab] : []), tw, ic, n, eye, ...(obj.userData.readOnly ? [ro] : obj.userData.icon !== undefined ? [lock] : []));
    li.onclick = () => choose(obj);
    // A double-click frames it (Blender's and Unity's outliner).
    li.ondblclick = () => { choose(obj); frame(obj); };
    if (obj !== chosen || !obj.userData.attached?.length) return [li];
    // What is attached to the chosen one, under it (the Inspector's components, read only here).
    const att = document.createElement("li");
    att.className = "attached";
    att.style.marginInlineStart = `${20 + depth * 14}px`;
    att.replaceChildren(...obj.userData.attached.map(([i, a, d]) => { const r = document.createElement("div"); r.dir = "ltr"; r.textContent = `${i} ${a}${d ? ` · ${d}` : ""}`; return r; }));
    return [li, att];
  }).flat());
}
/** The "⠿" handle of a list row: pointer events (not HTML5 drag, which touch screens lack) mark the row under the finger and drop through setPartParent. */
function dragHandle(obj) {
  const h = document.createElement("span");
  h.className = "dg";
  h.textContent = "⠿";
  h.title = T("dragParent", "Drag onto a part to put this one under it");
  h.setAttribute("aria-label", h.title);
  const mark = (row, zone) => {
    for (const x of $("partList").querySelectorAll(".drop-into,.drop-beside")) x.classList.remove("drop-into", "drop-beside");
    if (row && zone) row.classList.add(`drop-${zone}`);
  };
  /** The row under (x, y) and the drop it would make: [parent id | null, row, zone], or null when it is not allowed. */
  const aim = (x, y) => {
    const el = document.elementFromPoint(x, y), row = el?.closest?.("#partList li[data-id]");
    const list = $("partList").getBoundingClientRect();
    if (!row) return y > list.top && y < list.bottom ? [dropParent(rigLinks(), obj.uuid, null, "into"), null, null] : null;
    const r = row.getBoundingClientRect(), zone = dropZone((y - r.top) / Math.max(1, r.height));
    return [dropParent(rigLinks(), obj.uuid, row.dataset.id, zone), row, zone];
  };
  h.onpointerdown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    h.setPointerCapture(e.pointerId);
    h.onpointermove = (ev) => { const a = aim(ev.clientX, ev.clientY); mark(a && a[0] !== undefined ? a[1] : null, a?.[2]); };
    h.onpointerup = (ev) => {
      h.onpointermove = h.onpointerup = h.onpointercancel = null;
      mark(null, null);
      const a = aim(ev.clientX, ev.clientY);
      if (!a || a[0] === undefined) return;
      let to = null;
      if (a[0]) model.traverse((o) => { if (o.uuid === a[0]) to = o; });
      setPartParent(obj, to);
    };
    h.onpointercancel = () => { h.onpointermove = h.onpointerup = h.onpointercancel = null; mark(null, null); };
  };
  h.onclick = (e) => e.stopPropagation();
  return h;
}
let glow = null;
function choose(obj) {
  const before = chosen;
  chosen = obj ?? null;
  if (boneAt >= 0 && chosen && chosen !== before) { boneAt = -1; boneUpdate(); } // choosing a part leaves bone mode (the bone gizmo gives way to the part's)
  $("taskbar").hidden = !chosen;
  glow?.removeFromParent(); glow = null;
  gizmo.detach();
  renderParts();
  $("partName").textContent = chosen ? label(chosen) : T("noPart", "Choose a part");
  if (!chosen) { document.querySelectorAll("[data-ch]").forEach((inp) => (inp.value = "")); $("size").textContent = ""; renderMods(); showTime(); showParent(); showUv(); cleanInfo(); if (matGraph.isOpen()) matGraph.setTarget(null); return; }
  // The chosen object is outlined by a box (Blender's orange outline, simply) and gets the gizmo.
  glow = new THREE.BoxHelper(chosen, 0xffa040);
  scene.add(glow);
  if (!chosen.userData.locked && !chosen.userData.readOnly && !guestRole) gizmo.attach(chosen);
  syncBoneGizmo(); // also keeps the gizmo off an object someone else drags (live co-editing)
  const held = heldByOther(engineIdOf(chosen));
  if (held) msg(T("dragHeld", "{name} is moving this now: you can move it when they let go.").replace("{name}", held.holder)); // in bone mode the bone's gizmo shows, not the part's
  if (chosen.userData.readOnly) msg(chosen.userData.readOnly === "tilemap" ? T("readOnlyTile", "Tilemaps: edit in Unity") : T("readOnly", "UI and prefab children: edit in Unity"));
  const mesh = chosen.isMesh ? chosen : chosen.getObjectByProperty("isMesh", true);
  const m = mesh && matOf(mesh);
  if (m?.color) $("color").value = `#${m.color.getHexString()}`;
  $("rough").value = Math.round((m?.roughness ?? 0.5) * 100);
  $("metal").value = Math.round((m?.metalness ?? 0) * 100);
  showChannels();
  renderMods();
  showTexture();
  showUv();
  cleanInfo();
  showTime();
  showParent();
  if (matGraph.isOpen()) matGraph.setTarget(mesh);
  $("hidePart").textContent = chosen.visible ? T("hide", "Hide") : T("show", "Show");
}
/** The Channel Box: the chosen object's position, rotation (degrees) and scale, and its size. */
function showChannels() {
  document.querySelectorAll("[data-ch]").forEach((inp) => {
    if (document.activeElement === inp || !chosen) return;
    const [k, a] = inp.dataset.ch.split(".");
    const v = chosen[k][a];
    inp.value = k === "rotation" ? THREE.MathUtils.radToDeg(v).toFixed(1) : (+v.toFixed(4)).toString();
  });
  if (!chosen) return;
  const s2 = new THREE.Box3().setFromObject(chosen).getSize(new THREE.Vector3());
  $("size").textContent = `${T("size", "Size")}: ${[s2.x, s2.y, s2.z].map((v) => v.toFixed(3)).join(" × ")} · ${tris(chosen).toLocaleString()} ${T("tris", "triangles")}`;
  glow?.update();
}
document.querySelectorAll("[data-ch]").forEach((inp) => {
  inp.onchange = () => {
    if (!chosen || chosen.userData.readOnly) return showChannels();
    const v = Number(inp.value);
    if (!Number.isFinite(v)) return showChannels();
    remember();
    const typed = autoKeying() ? autoKeyStart(chosen) : null;
    if (!typed) adoptPose(chosen);
    const [k, a] = inp.dataset.ch.split(".");
    chosen[k][a] = k === "rotation" ? THREE.MathUtils.degToRad(v) : v;
    if (typed) autoKeyDone(chosen, typed.before);
    showChannels();
  };
});

// ---------- the gizmo: move / rotate / scale, with axis lock and snapping ----------
const gizmo = new TransformControls(camera, renderer.domElement);
scene.add(gizmo.getHelper());
gizmo.addEventListener("dragging-changed", (e) => {
  controls.enabled = !e.value;
  if (e.value) {
    remember();
    // Auto-key: the part keeps its rest pose and the drag becomes a key; otherwise the dragged pose is the new rest pose.
    dragKey = chosen && autoKeying() ? autoKeyStart(chosen) : null;
    if (chosen && !dragKey) adoptPose(chosen);
    coDragStart();
  } else {
    coDragEnd();
    if (dragKey && chosen === dragKey.part) autoKeyDone(chosen, dragKey.before);
    dragKey = null;
    showChannels();
  }
});
/** The auto-key gesture in progress (the part and its pose when the drag began), or null. */
let dragKey = null;
gizmo.addEventListener("objectChange", () => { showChannels(); void sendDrag(); });
function setMode(mode) {
  gizmo.setMode(mode);
  lockAxis(null);
  document.querySelectorAll("#modes [data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode));
}
document.querySelectorAll("#modes [data-mode]").forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
let snapping = false;
function toggleSnap() {
  snapping = !snapping;
  $("snap").classList.toggle("on", snapping);
  const size = model ? new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()).length() : 1;
  // A tenth of the model's size as the step (rounded to 1, 2 or 5 of a power of ten), 15° and 10% steps.
  const raw = size / 20, p = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 5, 10].map((k) => k * p).find((x) => x >= raw);
  gizmo.setTranslationSnap(snapping ? step : null);
  gizmo.setRotationSnap(snapping ? THREE.MathUtils.degToRad(15) : null);
  gizmo.setScaleSnap(snapping ? 0.1 : null);
}
$("snap").onclick = toggleSnap;
/** Only one axis on the gizmo (Blender's G then X, as in all three tools); null frees them. The phone's X / Y / Z buttons follow it. */
let axisLock = null;
function lockAxis(a) {
  axisLock = a;
  const f = axisFlags(a);
  gizmo.showX = f.x; gizmo.showY = f.y; gizmo.showZ = f.z;
  document.querySelectorAll("#axisBar [data-axis]").forEach((b) => { const on = b.dataset.axis === a; b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
}
document.querySelectorAll("#axisBar [data-axis]").forEach((b) => (b.onclick = () => lockAxis(tapAxis(axisLock, b.dataset.axis))));

// A click in the view chooses the part under it (a drag turns the view instead).
let down = null;
renderer.domElement.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
renderer.domElement.addEventListener("pointerup", (e) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || !model || gizmo.dragging || gizmo.axis || boneGizmo.dragging || boneGizmo.axis) return;
  const bone = pickBone(e);
  if (bone >= 0) { boneAt = bone; boneUpdate(); showTime(); return; } // a bone drawn in the view is chosen by a tap on it
  const ray = rayAt(e);
  const hits = ray.intersectObjects(meshes.filter((p) => p.mesh.visible && (!(picking || edging || seaming || originArm) || !isGenerated(p.mesh))).map((p) => p.mesh), false);
  // UI draws over the scene in its own order: the topmost drawn UI rect under the pointer wins.
  const ui = hits.filter((h) => h.object.userData.uiOrder !== undefined && h.object.material?.visible !== false);
  const hit = picking || edging || seaming || originArm || !ui.length ? hits[0] : ui.reduce((a, b) => (b.object.userData.uiOrder > a.object.userData.uiOrder ? b : a));
  if (originArm) { // the origin menu asked for a tap: a corner or a face of the chosen part
    if (originArm === "cursorVertex") { // the 3D cursor to a tapped corner (any part)
      originArm = null;
      if (hit && hit.faceIndex !== undefined) { placeCursorAt(e, true); } else msg(T("originTapMiss", "Tap the chosen part (or choose the option again)"), true);
      return;
    }
    if (hit && hit.faceIndex !== undefined && hit.object === meshOfChosen()) { const m = originArm; originArm = null; showOriginMarks(); originChosen(m, hit); } else msg(T("originTapMiss", "Tap the chosen part (or choose the option again)"), true);
    return;
  }
  if (seaming) { if (hit && hit.faceIndex !== undefined) tapSeamAt(hit.object, hit); return; }
  if (edging) { if (hit && hit.faceIndex !== undefined) pickEdgeAt(hit.object, hit); return; }
  if (picking) { if (hit && hit.faceIndex !== undefined) pickAt(hit.object, hit.faceIndex, e.shiftKey); else { picked = null; showPicked(); } return; }
  let o = hit?.object ?? null;
  while (o && o.parent && (o.userData.generated || o.parent.userData.generated)) o = o.parent;
  if (o?.name === "⚙ modifiers") o = o.parent;
  // A locked object (the outliner's lock) is passed through: what is behind it can be chosen.
  for (let x = o; x; x = x.parent) if (x.userData.locked) return;
  choose(o);
});

// ---------- views (3ds Max's ViewCube faces, Blender's numpad) and shading (Maya's 4 / 5 / 6) ----------
function view(kind) {
  const target = chosen ?? model;
  if (!target) return;
  const box = new THREE.Box3().setFromObject(target);
  const size = box.getSize(new THREE.Vector3()).length() || 1, c = box.getCenter(new THREE.Vector3());
  const dir = { front: [0, 0, 1], right: [1, 0, 0], top: [0, 1, 0.0001], persp: [0.6, 0.45, 0.8] }[kind];
  controls.target.copy(c);
  camera.position.copy(c).add(new THREE.Vector3(...dir).normalize().multiplyScalar(size * 1.4));
}
document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => view(b.dataset.view)));
$("quad").onclick = () => setQuad(!quad);
$("dim2").onclick = () => set2D(true);
$("dim3").onclick = () => set2D(false);
$("partSearch").oninput = () => renderParts();
// Escape clears the search (as the engines' Hierarchy search does).
$("partSearch").addEventListener("keydown", (e) => { if (e.key === "Escape" && $("partSearch").value) { e.stopPropagation(); $("partSearch").value = ""; renderParts(); } });
// A double-click on one of the four views: that view alone (Max's Alt+W).
renderer.domElement.addEventListener("dblclick", (e) => {
  if (!quad) return;
  const v = viewAt(e).name;
  setQuad(false);
  view(v === "left" ? "right" : v);
  if (v === "left") camera.position.x = 2 * controls.target.x - camera.position.x;
});
const solidMat = new THREE.MeshStandardMaterial({ color: 0xb8bcc8, roughness: 0.6, metalness: 0 });
function shade(kind) {
  scene.overrideMaterial = kind === "solid" ? solidMat : null;
  meshes.forEach(({ mesh }) => [].concat(mesh.material).forEach((m) => (m.wireframe = kind === "wire")));
  solidMat.wireframe = false;
  document.querySelectorAll("[data-shade]").forEach((b) => b.classList.toggle("on", b.dataset.shade === kind));
  $("wire").classList.toggle("on", kind === "wire");
}
document.querySelectorAll("[data-shade]").forEach((b) => (b.onclick = () => shade(b.dataset.shade)));

// ---------- modifiers: generated from the object, never changing it (3ds Max's stack, Blender's modifiers) ----------
/** What each modifier adds or changes, in the stack's order; the results live in a child group named "⚙ modifiers". */
const MOD_NAMES = { mirror: ["mMirror", "Mirror"], array: ["mArray", "Array"], smooth: ["mSmooth", "Smooth shading"], scale: ["mScale", "Scale"], subdiv: ["mSubdiv", "Subdivision"], solidify: ["mSolid", "Thickness"] };
function applyMods(obj) {
  obj.getObjectByName("⚙ modifiers")?.removeFromParent();
  const stack = obj.userData.mods ?? [];
  const plan = planStack(stack, sizeOf(obj));
  // Subdivision rounds the object's own meshes first, then the wall goes on the rounded shape, so the copies made below have both.
  obj.traverse((o) => { if (o.isMesh && !o.userData.generated && o.name !== "⚙ modifiers") { const kept = unshellMesh(o); roundMesh(o, plan.subdiv); shellMesh(o, plan.solid, kept); } });
  // Shading first: it changes the object's own normals (and is undone by turning it off).
  obj.traverse((o) => { if (o.isMesh && o.name !== "⚙ modifiers") [].concat(o.material).forEach((m) => { m.flatShading = !plan.smooth && !!o.userData.wasFlat; m.needsUpdate = true; }); });
  // The scale modifier's own share: the object's parts grow about its centre (their first look is kept to come back to).
  for (const part of obj.children) {
    if (part.name === "⚙ modifiers" || part.userData.generated) continue;
    part.userData.base ??= { pos: part.position.toArray(), scale: part.scale.toArray() };
    part.position.fromArray(part.userData.base.pos.map((v, i) => v * plan.scale[i]));
    part.scale.fromArray(part.userData.base.scale.map((v, i) => v * plan.scale[i]));
  }
  if (!plan.copies.length) return;
  const out = new THREE.Group();
  out.name = "⚙ modifiers";
  out.userData.generated = true;
  // The copies come from modifier-stack.js (pure, tested); each is the object, placed and flipped as the plan says.
  for (const p of plan.copies) {
    const c = obj.clone();
    c.getObjectByName("⚙ modifiers")?.removeFromParent();
    c.rotation.set(0, 0, 0);
    c.position.set(...p.pos);
    c.scale.set(...p.scale);
    c.userData.generated = true;
    out.add(c);
  }
  obj.add(out);
}
/** Per mesh: its first shape (`base`, kept until the modifier is off) and how many levels it has now. A WeakMap, never userData (a clone would copy the geometry). */
const subdState = new WeakMap();
/**
 * Brings a mesh to `want` levels of Loop subdivision (the Subdivision modifier; subdivide.js, the same maths as the
 * Subdivide row), always from its first shape, so changing the levels never rounds a rounded shape again. A mesh with
 * bones is left alone. The level is kept in `userData.subdLevels`, so a file saved rounded is not rounded twice.
 */
function roundMesh(mesh, want) {
  const g = mesh.geometry;
  if (!g || g.getAttribute("skinIndex")) return;
  const st = subdState.get(mesh) ?? { base: mesh.userData.subdLevels ? null : g, levels: Number(mesh.userData.subdLevels) || 0, geo: null };
  const step = subdivStep({ base: !!st.base, levels: st.levels }, want);
  if (!step) return;
  // A creased part is always rounded from its first shape, where the crease names fit.
  if (st.base && step.levels > 0 && creasesOf(mesh, st.base).size) Object.assign(step, { from: "base", levels: want });
  const src = step.from === "base" ? st.base : g;
  let next = src;
  if (step.levels > 0) {
    const pos = src.getAttribute("position"), uv = src.getAttribute("uv");
    const count = src.index ? src.index.count : pos.count;
    const lv = Math.min(step.levels, maxLevels(count / 3));
    if (lv < 1) return msg(T("subdBig", "Too many triangles; choose a lower level"), true);
    try {
      const r = subdivide({ positions: pos.array.slice(0, pos.count * 3), index: src.index ? src.index.array : null, uv: uv && !uv.isInterleavedBufferAttribute ? uv.array.slice(0, uv.count * 2) : undefined, creases: creasePairs(creasesOf(mesh, src), pos.count) }, lv);
      next = new THREE.BufferGeometry();
      next.setAttribute("position", new THREE.BufferAttribute(r.positions, 3));
      if (r.uv) next.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
      next.setIndex(new THREE.BufferAttribute(r.index, 1));
      next.computeVertexNormals();
      step.levels = lv;
    } catch { return msg(T("subdBad", "This part cannot be smoothed"), true); }
  }
  if (st.geo && st.geo !== st.base) st.geo.dispose();
  mesh.geometry = next;
  st.geo = next;
  st.levels = step.from === "base" ? step.levels : st.levels + step.levels;
  if (st.levels > 0) mesh.userData.subdLevels = st.levels; else delete mesh.userData.subdLevels;
  subdState.set(mesh, st);
}
/** Per mesh: the Thickness modifier's work: the shape under the wall (`under`), the thickened one (`geo`) and its settings (`key`). */
const shellState = new WeakMap();
/** Puts the shape under the wall back (so subdivision never rounds a wall) and returns what was kept, if anything. */
function unshellMesh(mesh) {
  const st = shellState.get(mesh);
  if (st && mesh.geometry === st.geo) mesh.geometry = st.under;
  return st;
}
/**
 * Gives a mesh the Thickness modifier's wall (solidify.js, the maths of the Thicken row), always from the shape under it,
 * so changing the thickness never thickens a thickened shape. Skinned meshes and meshes with several materials are left
 * alone. `userData.solidShare` marks a thickened mesh, so a file saved that way is not thickened twice.
 */
function shellMesh(mesh, solid, st) {
  const drop = () => { if (st && st.geo !== mesh.geometry) st.geo.dispose(); shellState.delete(mesh); };
  if (!solid) { if (st) { drop(); delete mesh.userData.solidShare; } return; }
  if (!st && mesh.userData.solidShare) return; // saved already thickened: the shape under it is gone
  const key = `${solid.share}|${solid.outward}`;
  if (st && st.under === mesh.geometry && st.key === key) { mesh.geometry = st.geo; return; }
  const p = plainOf(mesh);
  drop();
  delete mesh.userData.solidShare;
  if (!p.mesh) return msg(p.why === "skin" ? T("solidSkin", "This part has bones; add thickness before adding bones") : p.why === "groups" ? T("solidGroups", "This part has several materials; split it by material first") : T("solidBad", "This part cannot be thickened"), true);
  try {
    const r = solidify(p.mesh, Math.max(1e-6, solid.share * meshSize(p.mesh.positions)), { outward: solid.outward });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(r.positions, 3));
    if (r.uv) geo.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
    geo.setIndex(new THREE.BufferAttribute(r.index, 1));
    if (r.normals) geo.setAttribute("normal", new THREE.BufferAttribute(r.normals, 3)); else geo.computeVertexNormals();
    shellState.set(mesh, { under: mesh.geometry, geo, key });
    mesh.geometry = geo;
    mesh.userData.solidShare = solid.share;
  } catch (e) { msg(e instanceof SolidifyError && e.code === "big" ? T("solidBig", "Too many triangles here; use the chat") : T("solidBad", "This part cannot be thickened"), true); }
}
/** The object's own size (its meshes' bounds, before any scale), as {x, y, z}. */
function sizeOf(obj) {
  const box = new THREE.Box3();
  obj.traverse((o) => { if (o.isMesh && !o.userData.generated && o.name !== "⚙ modifiers") { const g = subdState.get(o)?.base ?? shellState.get(o)?.under ?? o.geometry; g.computeBoundingBox(); box.union(g.boundingBox); } });
  return box.isEmpty() ? { x: 0, y: 0, z: 0 } : box.getSize(new THREE.Vector3());
}
/** Change the chosen part's stack through a pure function from modifier-stack.js, then redraw everything that shows it. */
function setStack(next) {
  remember();
  chosen.userData.mods = next;
  applyMods(chosen);
  renderMods();
  stats();
}
function renderMods() {
  const box = $("mods");
  if (!chosen) return box.replaceChildren();
  const mods = chosen.userData.mods ?? [];
  box.replaceChildren(...mods.map((m, i) => {
    const li = document.createElement("li");
    li.className = m.on ? "" : "off";
    const head = document.createElement("div");
    head.className = "head";
    const name = document.createElement("b");
    name.textContent = T(...MOD_NAMES[m.kind]);
    const mk = (txt, title, fn, off) => { const b = document.createElement("button"); b.textContent = txt; b.title = title; b.setAttribute("aria-label", title); b.disabled = !!off; b.onclick = () => setStack(fn()); return b; };
    head.append(name, mk(m.on ? "👁" : "◌", T("on", "On"), () => toggleModifier(mods, i)), mk("↑", T("up", "Up"), () => moveModifier(mods, i, i - 1), i === 0), mk("↓", T("down", "Down"), () => moveModifier(mods, i, i + 1), i === mods.length - 1), mk("✕", T("remove", "Remove"), () => removeModifier(mods, i)));
    li.append(head);
    const field = (key, labelText, el) => { const l = document.createElement("label"); l.append(labelText, el); el.onchange = () => setStack(updateModifier(mods, i, { [key]: el.type === "number" ? Number(el.value) : el.value })); li.append(l); };
    if (m.kind === "scale") {
      // One number per axis (X, Y, Z), 0.01 to 100.
      m.factor.forEach((v, k) => {
        const n = document.createElement("input"); n.type = "number"; n.step = "0.1"; n.min = String(LIMITS.factor[0]); n.max = String(LIMITS.factor[1]); n.value = String(v);
        const l = document.createElement("label"); l.append(AXES[k].toUpperCase(), n);
        n.onchange = () => setStack(updateModifier(mods, i, { factor: m.factor.map((x, j) => (j === k ? Number(n.value) : x)) }));
        li.append(l);
      });
    } else if (m.kind === "subdiv") {
      // Levels 1 to 3 (each makes four triangles from one); too big a mesh is refused with a message.
      const n = document.createElement("input"); n.type = "number"; n.min = String(LIMITS.levels[0]); n.max = String(LIMITS.levels[1]); n.value = String(m.levels);
      field("levels", T("levels", "Levels"), n);
    } else if (m.kind === "solidify") {
      // The wall as a share of the part's size, and which side of the surface it grows to.
      const s = document.createElement("select");
      const shares = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2];
      // A thickness from a saved file or the model may be between the listed ones.
      for (const v of shares.includes(m.thickness) ? shares : [...shares, m.thickness]) { const o = document.createElement("option"); o.value = String(v); o.textContent = `${Math.round(v * 1000) / 10}%`; s.append(o); }
      s.value = String(m.thickness);
      s.onchange = () => setStack(updateModifier(mods, i, { thickness: Number(s.value) }));
      const out = document.createElement("input"); out.type = "checkbox"; out.checked = m.outward;
      out.onchange = () => setStack(updateModifier(mods, i, { outward: out.checked }));
      const l1 = document.createElement("label"); l1.append(T("solidL", "Wall thickness"), s);
      const l2 = document.createElement("label"); l2.append(T("solidOut", "Outside"), out);
      li.append(l1, l2);
    } else if (m.kind !== "smooth") {
      const ax = document.createElement("select");
      AXES.forEach((a) => { const o = document.createElement("option"); o.value = a; o.textContent = a.toUpperCase(); ax.append(o); });
      ax.value = m.axis;
      field("axis", T("axis", "Axis"), ax);
    }
    if (m.kind === "array") {
      const n = document.createElement("input"); n.type = "number"; n.min = String(LIMITS.count[0]); n.max = String(LIMITS.count[1]); n.value = String(m.count);
      field("count", T("count", "Count"), n);
      const g = document.createElement("input"); g.type = "number"; g.step = "0.01"; g.value = String(m.gap);
      field("gap", T("gap", "Gap"), g);
    }
    return li;
  }));
}
$("addMod").onchange = () => {
  const kind = $("addMod").value;
  $("addMod").value = "";
  if (!chosen || !kind) return;
  chosen.traverse((o) => { if (o.isMesh && o.userData.wasFlat === undefined) o.userData.wasFlat = !![].concat(o.material)[0]?.flatShading; });
  setStack(addModifier(chosen.userData.mods ?? [], kind));
};

/** The chat model changes the stack from words (the chosen part only); the reply is cleaned like any saved stack. */
$("modAi").onclick = async () => {
  const words = $("modPrompt").value.trim();
  if (!chosen || !words) return;
  busy(T("modBusy", "The model is changing the modifiers…"));
  try {
    const next = parseModifierReply(await kesher.call("chat", { messages: modifierChatMessages(chosen.userData.mods ?? [], words), temperature: 0 }));
    if (!next) return msg(T("modNone", "The model gave no modifiers. Try other words."), true);
    chosen.traverse((o) => { if (o.isMesh && o.userData.wasFlat === undefined) o.userData.wasFlat = !![].concat(o.material)[0]?.flatShading; });
    setStack(next);
    $("modPrompt").value = "";
  } catch (e) { msg(e.message || String(e), true); } finally { busy(""); }
};

// ---------- animation: keys on a part's transform and a timeline (Blender's Dope Sheet, Spline's timeline) ----------
// The pure part (keys, easing, sampling) is animation.js; this part reads a part's pose, shows the timeline and plays it.
let playT = 0; // the playhead, in seconds
let playing = false;
/** Every part with keys. */
const animated = () => { const out = []; model?.traverse((o) => { if (o !== model && !o.userData.generated && o.userData.anim?.length) out.push(o); }); return out; };
const keysOf = (o) => restoreKeys(o?.userData.anim);
/** The keys the timeline edits now: the chosen bone's (bone mode) or the chosen part's. */
const curKeys = () => (boneAt >= 0 ? restoreKeys(bones[boneAt].anim) : keysOf(chosen));
/** Whether the timeline has something to key: a chosen bone, or a chosen part that is not locked. */
const keyable = () => boneAt >= 0 || (!!chosen && !chosen.userData.locked && !chosen.userData.readOnly);
/** The clip's length: the number in the box, or longer when a key is later. */
const duration = () => clipDuration(Number($("animDur").value), [...animated().map(keysOf), ...bones.map((b) => b.anim ?? [])]);
/** A part's own transform as a pose (rotation in degrees). */
const poseOf = (o) => ({ p: o.position.toArray(), r: [o.rotation.x, o.rotation.y, o.rotation.z].map((v) => v * 180 / Math.PI), s: o.scale.toArray() });
/** Where each part stood before the clip posed it (object -> { p, q, s }): the rest pose. Scrubbing and playing only preview. */
const rest = new Map();
/** Put every animated part where its keys say at time `t` (a preview: the rest pose is kept and comes back, no undo step). */
function poseAt(t) {
  for (const o of animated()) {
    const k = sampleKeys(keysOf(o), t);
    if (!k) continue;
    if (!rest.has(o)) rest.set(o, { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() });
    o.position.fromArray(k.p); o.quaternion.fromArray(k.q); o.scale.fromArray(k.s);
  }
  poseBonesAt(t);
  if (glow) glow.update();
  showChannels();
}
/** Bring every posed part back to its rest pose, so a preview never counts as a change (called when play stops, the scrub ends, the dock closes, and before anything saves or exports). */
function restoreRest() {
  restoreBonePreview();
  if (!rest.size) return;
  for (const [o, r] of rest) { o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s); }
  rest.clear();
  if (glow) glow.update();
  showChannels();
}
/** The part's own pose on purpose (a drag or a typed number): what it shows now becomes its rest pose. */
const adoptPose = (o) => rest.delete(o);
/** Whether a transform change should become a key now: auto-key is on, the timeline is open and stopped, a part that can be keyed is chosen. */
const autoKeying = () => $("animAuto").checked && !$("animDock").hidden && !playing && !!chosen && !chosen.userData.locked && !chosen.userData.readOnly;
/**
 * The start of an auto-key change of part `o`: a part that has keys is previewed at the playhead first (so its rest pose
 * is remembered and the change starts from what the clip shows). Returns the part and the pose it shows now.
 */
function autoKeyStart(o) {
  if (keysOf(o).length) poseAt(playT);
  return { part: o, before: poseOf(o) };
}
/**
 * The end of an auto-key change (one undo step, taken when the change began): the new pose becomes a key at the
 * playhead (animation.js `autoKey`). A part with no keys before keeps the pose it had as its rest pose, so only the clip moves it.
 */
function autoKeyDone(o, before) {
  const keys = keysOf(o), next = autoKey(keys, playT, poseOf(o), before);
  if (next === keys) return;
  if (!keys.length && !rest.has(o)) rest.set(o, { p: new THREE.Vector3().fromArray(before.p), q: new THREE.Quaternion().fromArray(eulerToQuat(before.r)), s: new THREE.Vector3().fromArray(before.s) });
  o.userData.anim = next;
  showTime();
  renderParts();
}
/** Redraw the timeline: the playhead, the chosen part's keys (tap one to go there) and which buttons work. */
function showTime() {
  const keys = curKeys(), d = duration();
  playT = Math.min(playT, d);
  $("animT").max = String(d); $("animT").value = String(playT);
  $("animTime").textContent = `${timeLabel(playT)} / ${timeLabel(d)}`;
  const here = keys.find((k) => Math.abs(k.t - playT) < 1e-3);
  $("animKey").disabled = !keyable();
  showBonePose();
  $("animKey").textContent = here ? T("animKeyAgain", "◆ Update key") : T("animKey", "◆ Set key");
  $("animDel").disabled = !here;
  drawEasings(here);
  drawCurve(keys, d, here);
  $("animKeys").replaceChildren(...keys.map((k) => {
    const b = document.createElement("button");
    b.textContent = k.t.toFixed(2);
    b.className = k === here ? "on" : "";
    b.onclick = () => seek(k.t);
    return b;
  }));
  $("animPlay").textContent = playing ? "⏸" : "▶";
}
const EASE_NAMES = { linear: ["eLinear", "Linear"], ease: ["eInOut", "In-out"], in: ["eIn", "Ease in"], out: ["eOut", "Ease out"], hold: ["eStep", "Step"] };
/** The five easing buttons (each with its own little curve): the chosen part's key at the playhead shows which one it leaves with. */
function drawEasings(here) {
  for (const b of $("animEase").children) {
    const [k, en] = EASE_NAMES[b.dataset.e];
    if (!b.firstChild) b.innerHTML = `<svg viewBox="0 0 28 18" aria-hidden="true" focusable="false"><path d="${easePath(b.dataset.e, 28, 18)}"/></svg><span></span>`;
    b.lastChild.textContent = T(k, en);
    b.setAttribute("aria-label", T(k, en));
    b.disabled = !here || (boneAt < 0 && (!!chosen?.userData.locked || !!chosen?.userData.readOnly));
    b.setAttribute("aria-pressed", String(!!here && here.e === b.dataset.e));
  }
}
/** The curve editor: the chosen channel over the clip, a dot per key (tap to go there), the playhead as a line. */
function drawCurve(keys, d, here) {
  const svg = $("animCurve"), g = curveGraph(keys, $("animCh").value, d, 300, 90);
  svg.replaceChildren();
  $("animCurveInfo").textContent = g ? `${+g.lo.toFixed(2)} … ${+g.hi.toFixed(2)}` : "";
  if (!g) return;
  const NS = "http://www.w3.org/2000/svg", add = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v); svg.append(e); return e; };
  add("path", { d: g.path });
  const x = (playT / d) * 300;
  add("line", { x1: x, x2: x, y1: 0, y2: 90 });
  for (const k of g.dots) {
    const c = add("circle", { cx: k.x, cy: k.y, r: 6, class: here && Math.abs(k.t - here.t) < 1e-3 ? "on" : "" });
    c.onclick = () => seek(k.t);
  }
}
$("animCh").onchange = () => showTime();
/** Move the playhead and show the clip there. */
function seek(t) { playT = Math.min(duration(), Math.max(0, t)); poseAt(playT); showTime(); }
/** Change the chosen part's keys (or the chosen bone's, in bone mode) with one undo step. */
function setKeys(next) {
  remember();
  if (boneAt >= 0) { bones = bones.map((b, i) => { if (i !== boneAt) return b; const { anim: _old, ...rest } = b; return next.length ? { ...rest, anim: next } : rest; }); poseBonesAt(playT); boneUpdate(); }
  else { chosen.userData.anim = next; renderParts(); }
  showTime();
}
$("animBtn").onclick = () => { const d = $("animDock"); d.hidden = !d.hidden; if (d.hidden) { playing = false; restoreRest(); showTime(); } $("animBtn").classList.toggle("on", !d.hidden); if (!d.hidden) showTime(); };
$("animT").oninput = () => { playing = false; seek(Number($("animT").value)); };
$("animT").onchange = () => { restoreRest(); showTime(); }; // letting go of the slider ends the preview
$("animDur").onchange = () => { $("animDur").value = String(duration()); showTime(); };
$("animKey").onclick = () => { if (keyable()) setKeys(setKey(curKeys(), playT, boneAt >= 0 ? bonePoseInputs() : poseOf(chosen))); };
$("animDel").onclick = () => { if (keyable()) setKeys(removeKey(curKeys(), playT)); };
$("animEase").onclick = (e) => { const b = e.target.closest("button[data-e]"); if (keyable() && b && !b.disabled) setKeys(setEase(curKeys(), playT, b.dataset.e)); };
const keyLists = () => [...animated().map(keysOf), ...bones.map((b) => b.anim ?? [])];
$("animPrev").onclick = () => seek(neighbourKey(keyLists(), playT, -1));
$("animNext").onclick = () => seek(neighbourKey(keyLists(), playT, 1));
$("animPlay").onclick = () => {
  playing = !playing;
  if (playing && playT >= duration()) playT = 0;
  if (!playing) restoreRest();
  showTime();
  if (!playing) return;
  let last = performance.now();
  const tick = (now) => {
    if (!playing) return;
    const r = advance(playT, (now - last) / 1000, duration(), $("animLoop").checked);
    last = now; playT = r.t; poseAt(playT);
    if (r.done) { playing = false; restoreRest(); }
    showTime();
    if (playing) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
/** The chat model makes the chosen part's keys from words; the reply is cleaned like any saved list. */
$("animAi").onclick = async () => {
  const words = $("animPrompt").value.trim();
  if (!keyable() || !words) return;
  busy(T("animBusy", "The model is animating…"));
  try {
    const next = parseAnimationReply(await kesher.call("chat", { messages: animationChatMessages(curKeys(), words, duration()), temperature: 0 }));
    if (!next?.length) return msg(T("animNone", "The model gave no keys. Try other words."), true);
    setKeys(next);
    $("animPrompt").value = "";
    seek(0);
  } catch (e) { msg(e.message || String(e), true); } finally { busy(""); }
};
/** The clip for the GLB export: every animated part's keys baked at 30 frames a second (easing included), or null when there are none. */
function bakeClip() {
  const parts = animated();
  if (!parts.length) return null;
  const d = duration(), fps = 30, n = Math.max(2, Math.ceil(d * fps) + 1);
  const times = Array.from({ length: n }, (_, i) => Math.min(d, i / fps));
  const tracks = [];
  for (const o of parts) {
    const keys = keysOf(o), pos = [], rot = [], scl = [];
    for (const t of times) {
      const k = sampleKeys(keys, t);
      pos.push(...k.p); scl.push(...k.s);
      rot.push(...k.q); // the slerped rotation itself, so the file turns exactly as the editor shows
    }
    tracks.push(new THREE.VectorKeyframeTrack(`${o.uuid}.position`, times, pos), new THREE.QuaternionKeyframeTrack(`${o.uuid}.quaternion`, times, rot), new THREE.VectorKeyframeTrack(`${o.uuid}.scale`, times, scl));
  }
  return new THREE.AnimationClip("kesher", d, tracks);
}

// ---------- textures: glTF's PBR slots (colour, roughness, normal), each edited in the image editor (a hand-off with the way back) ----------
/** The slots, as glTF and Blender's Principled BSDF: colour is sRGB; roughness and normal are data (linear). */
const kind = () => $("texKind").value;
/** The mesh a texture belongs to: the chosen one, or the first mesh in the chosen group. */
const meshOfChosen = () => (chosen?.isMesh ? chosen : chosen?.getObjectByProperty("isMesh", true)) ?? null;
/** A stable name for a mesh's slot across saving and opening again: its place among the file's meshes, and the slot. */
const slotOf = (mesh, k = kind()) => `${meshes.filter((p) => !isGenerated(p.mesh)).findIndex((p) => p.mesh === mesh)}:${k}`;
/** An empty slot's starting picture: the part's colour; middle roughness (or the part's); a flat normal (pointing out). */
function blankFill(mesh, k) {
  const m = matOf(mesh);
  if (k === "roughnessMap") { const v = Math.round((m?.roughness ?? 0.5) * 255); return `rgb(${v},${v},${v})`; }
  if (k === "normalMap") return "rgb(128,128,255)";
  return `#${(m?.color ?? new THREE.Color(0xcccccc)).getHexString()}`;
}
function texCanvas(mesh, size, k = kind(), fresh = false) {
  const c = document.createElement("canvas");
  const img = fresh ? null : matOf(mesh)?.[k]?.image;
  // A tiny texture (a 2×2 colour from an exporter) grows to the asked size, so it can be painted and edited.
  const k2 = img && img.width < size ? size / img.width : 1;
  c.width = img ? Math.round(img.width * k2) : size;
  c.height = img ? Math.round(img.height * k2) : size;
  const g = c.getContext("2d");
  if (img) g.drawImage(img, 0, 0, c.width, c.height);
  else { g.fillStyle = blankFill(mesh, k); g.fillRect(0, 0, c.width, c.height); }
  return c;
}
/**
 * A mesh's geometry with new picture coordinates (uv-project.js): a new geometry whose corners are copied where two sides need
 * different coordinates, every other attribute (normals, colours, bone weights…) copied along, and the triangles in the same order
 * (so material groups still fit). The old geometry is not changed.
 *
 * @param {THREE.BufferGeometry} g
 * @param {string} mode  One of the UV modes.
 * @param {{axis?: string, tile?: number}} o
 * @returns {THREE.BufferGeometry}
 * @throws {UvError} when the geometry cannot be projected
 */
function projectedGeometry(g, mode, o) {
  const pos = g.getAttribute("position");
  if (!pos || pos.isInterleavedBufferAttribute || pos.itemSize !== 3) throw new UvError("input", "This part's corners cannot be read");
  return remappedGeometry(g, projectUV({ positions: pos.array.slice(0, pos.count * 3), index: g.index ? g.index.array : null }, mode, o));
}
/**
 * A copy of a geometry built from a remapped mesh (uv-project.js / uv-unwrap.js result): corners copied where `remap` says,
 * every other attribute carried along, material groups kept (the triangles keep their order only when the result's do:
 * a projection does; an unwrap drops unusable slivers, so a part with several materials is refused before).
 * @param {THREE.BufferGeometry} g  @param {{positions: Float32Array, index: Uint32Array, uv: Float32Array, remap: Uint32Array}} r
 * @returns {THREE.BufferGeometry}
 */
function remappedGeometry(g, r) {
  const out = new THREE.BufferGeometry();
  for (const [name, at] of Object.entries(g.attributes)) {
    if (name === "uv") continue;
    if (at.isInterleavedBufferAttribute) throw new UvError("input", "This part's attributes cannot be copied");
    const copy = new at.array.constructor(r.remap.length * at.itemSize);
    for (let i = 0; i < r.remap.length; i++) for (let c = 0; c < at.itemSize; c++) copy[i * at.itemSize + c] = at.array[r.remap[i] * at.itemSize + c];
    out.setAttribute(name, new THREE.BufferAttribute(copy, at.itemSize, at.normalized));
  }
  out.setAttribute("position", new THREE.BufferAttribute(r.positions, 3));
  out.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
  out.setIndex(new THREE.BufferAttribute(r.index, 1));
  for (const grp of g.groups) out.addGroup(grp.start, grp.count, grp.materialIndex);
  out.computeBoundingBox(); out.computeBoundingSphere();
  return out;
}
/**
 * A copy of a part's geometry with its UV islands packed into the 0-1 square (uv-project.js packUV): only the picture
 * coordinates change, the shape and every other attribute stay (a tangent goes, it depends on the uv).
 * @param {THREE.BufferGeometry} g
 * @returns {{geometry: THREE.BufferGeometry, islands: number, used: number}}
 * @throws {UvError} when the part has no UVs or they cannot be packed
 */
function packedGeometry(g) {
  const uv = g.getAttribute("uv");
  if (!uv || uv.isInterleavedBufferAttribute || uv.itemSize !== 2) throw new UvError("none", "This part has no UVs to pack");
  const r = packUV(uv.array.slice(0, uv.count * 2), g.index ? g.index.array : null);
  const out = g.clone();
  out.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
  out.deleteAttribute("tangent");
  return { geometry: out, islands: r.islands, used: r.used };
}
/**
 * UVs for a part that has none, so it can be textured and painted: the box projection (uv-project.js, the same one the UV row
 * offers) laid out as six sides on one sheet. The shape is unchanged; only its corners are split where sides meet.
 *
 * @param mesh - A mesh without UVs.
 * @returns Whether UVs were made.
 */
function ensureUV(mesh) {
  if (mesh.geometry.attributes.uv) return false;
  try { mesh.geometry = projectedGeometry(mesh.geometry, "box", {}); } catch { return false; }
  msg(T("uvMade", "This part had no UVs: made them (box projection)"));
  return true;
}
/** The UV layout as white lines on a clear picture: the guide layer (Maya's UV snapshot). */
function uvGuide(mesh, w, h) {
  const uv = mesh.geometry.attributes.uv;
  if (!uv) return null;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.strokeStyle = "rgba(255,255,255,0.9)";
  g.lineWidth = Math.max(1, w / 1024);
  const idx = mesh.geometry.index;
  const n = idx ? idx.count : uv.count;
  const at = (i) => { const k = idx ? idx.getX(i) : i; return [uv.getX(k) * w, uv.getY(k) * h]; }; // v runs down the picture (glTF's, and the one the textures here use)
  g.beginPath();
  for (let i = 0; i + 2 < n; i += 3) { const [a, b, d] = [at(i), at(i + 1), at(i + 2)]; g.moveTo(...a); g.lineTo(...b); g.lineTo(...d); g.closePath(); }
  g.stroke();
  return c;
}
function showTexture() {
  const mesh = meshOfChosen();
  const map = mesh && matOf(mesh)?.[kind()];
  $("texThumb").hidden = !map;
  if (map?.image) { const c = texCanvas(mesh, 128); $("texThumb").src = c.toDataURL("image/png"); $("texInfo").textContent = `${map.image.width}×${map.image.height}`; }
  else $("texInfo").textContent = T("noTex", "No texture");
  $("texRemove").disabled = !map;
  // Roughness and normal can be made from the colour texture (Materialize's and Substance's "from base colour").
  $("texDerive").hidden = kind() === "map";
}
$("texKind").onchange = showTexture;
/** "Edit in…" (editor-handoff.ts): the chosen part's texture goes to the picture editor (installed first when missing). */
$("editIn").onclick = () => openMenu($("editIn"), T("editInT", "Opens the other editor; \"Return to…\" there brings you back"), [
  { icon: "🖌", label: T("editTex", "Edit texture in the picture editor"), hint: T("editTexHint", "the chosen part, comes back to its material"), run: () => void editTexture(false) },
]);
async function editTexture(fresh) {
  const mesh = meshOfChosen();
  if (!mesh) return msg(T("needMesh", "Choose a part with a shape"), true);
  const k = kind();
  ensureUV(mesh);
  const tex = texCanvas(mesh, 1024, k, fresh);
  const guide = uvGuide(mesh, tex.width, tex.height);
  if (!guide) msg(T("noUv", "This part has no UVs, so there are no guide lines"));
  busy(T("texSent", "Opening the texture in the image editor…"));
  try {
    const working = await new Promise((resolve) => glb().then((b) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(b); }));
    const part = (label(mesh) || "part").replace(/[^\p{L}\p{N}_-]+/gu, "-").slice(0, 40);
    const suffix = { map: "texture", roughnessMap: "roughness", normalMap: "normal" }[k];
    await kesher.call("editor.handoff", { to: "image-editor", data: tex.toDataURL("image/png"), name: `${part}-${suffix}.png`, slot: slotOf(mesh, k), ...(guide ? { guide: guide.toDataURL("image/png"), guideName: `${part}-uv.png` } : {}), working, workingName: `${base().replace(/-edited$/, "")}-working.glb` });
  } catch (e) { msg(e.message, true); } finally { busy(""); }
}
/**
 * A picture into one of the mesh's slots, glTF's way: not flipped; colour in sRGB (and the colour set to white so it shows
 * true); roughness and normal as data. A roughness map multiplies the roughness value, so that goes to 1.
 */
async function setTexture(mesh, dataUrl, k = "map") {
  const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = dataUrl; });
  const t = new THREE.Texture(img);
  t.flipY = false;
  t.colorSpace = k === "map" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  [].concat(mesh.material).forEach((m) => {
    m[k] = t;
    if (k === "map") m.color?.set(0xffffff);
    if (k === "roughnessMap" && "roughness" in m) m.roughness = 1;
    m.needsUpdate = true;
  });
}
/**
 * Roughness or normal from a colour picture (as Materialize and Substance's "from base colour"): its brightness read as
 * height. Roughness: darker (cracks, grain) is rougher. Normal: the slope of the height (Sobel), as an OpenGL normal map.
 *
 * @param img - The colour texture.
 * @param k - "roughnessMap" or "normalMap".
 * @returns The new picture.
 */
function derive(img, k) {
  const w = img.width, h = img.height;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0, w, h);
  const src = g.getImageData(0, 0, w, h), d = src.data;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255;
  const out = g.createImageData(w, h), o = out.data;
  if (k === "roughnessMap") {
    // Spread to 0.35–0.95, so it never turns into a mirror or into chalk.
    for (let i = 0; i < w * h; i++) { const v = Math.round((0.95 - lum[i] * 0.6) * 255); o[i * 4] = o[i * 4 + 1] = o[i * 4 + 2] = v; o[i * 4 + 3] = 255; }
  } else {
    // Wraps at the edges, so a seamless colour gives a seamless normal.
    const at = (x, y) => lum[((y + h) % h) * w + ((x + w) % w)];
    const strength = 2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
      const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
      let nx = -dx * strength, ny = dy * strength, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len; ny /= len; nz /= len;
      const i = (y * w + x) * 4;
      o[i] = Math.round((nx * 0.5 + 0.5) * 255); o[i + 1] = Math.round((ny * 0.5 + 0.5) * 255); o[i + 2] = Math.round((nz * 0.5 + 0.5) * 255); o[i + 3] = 255;
    }
  }
  g.putImageData(out, 0, 0);
  return c;
}
$("texDerive").onclick = async () => {
  const mesh = meshOfChosen();
  if (!mesh) return msg(T("needMesh", "Choose a part with a shape"), true);
  const img = matOf(mesh)?.map?.image;
  if (!img) return msg(T("noColorTex", "This part has no colour texture to make it from"), true);
  remember();
  await setTexture(mesh, derive(img, kind()).toDataURL("image/png"), kind());
  showTexture();
  msg(T("derived", "Made from the colour texture"));
};
// A texture from words with the picture model on the computer (Meshy's and Tripo's "retexture", simply): seamless,
// so it repeats over the part without seams. For roughness and normal: a colour texture first, then made from it.
$("texAi").onclick = async () => {
  const mesh = meshOfChosen();
  const words = $("texPrompt").value.trim();
  if (!mesh) return msg(T("needMesh", "Choose a part with a shape"), true);
  if (!words) return msg(T("needWords", "Write which texture"), true);
  busy(T("texMaking", "The picture model is painting a texture… (on your computer)"));
  try {
    const [url] = await kesher.call("image.generate", { prompt: `${words}, seamless tileable texture, flat even lighting, top-down, no shadows, high detail`, width: 1024, height: 1024 });
    remember();
    const k = kind();
    if (k === "map") await setTexture(mesh, url);
    else {
      const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
      await setTexture(mesh, derive(img, k).toDataURL("image/png"), k);
    }
    showTexture();
    msg(T("texDone", "The new texture is on the part"));
  } catch (e) { msg(e.message, true); } finally { busy(""); }
};
// Painting on the model (Blender's Texture Paint, Substance Painter's brush, simply): the brush draws into the chosen
// slot's texture where it touches the surface, through the surface's UVs. Each stroke starts on a new copy of the
// texture, so undo brings back the one before.
let painting = false, stroke = null;
function paintRay(e) {
  const ray = rayAt(e);
  return ray.intersectObjects(meshes.filter((p) => p.mesh.visible && !isGenerated(p.mesh)).map((p) => p.mesh), false)[0];
}
function startStroke(mesh) {
  ensureUV(mesh);
  remember();
  const k = kind();
  const c = texCanvas(mesh, 1024, k);
  const t = new THREE.CanvasTexture(c);
  t.flipY = false;
  t.colorSpace = k === "map" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  [].concat(mesh.material).forEach((m) => {
    if (k === "map" && !m.map) m.color?.set(0xffffff);
    if (k === "roughnessMap" && !m.roughnessMap && "roughness" in m) m.roughness = 1;
    m[k] = t;
    m.needsUpdate = true;
  });
  const g = c.getContext("2d");
  const s = { mesh, t, g, w: c.width, h: c.height, last: null, soft: Number($("paintSoft").value) / 100 };
  // A soft brush blends over the picture as it was when the stroke began, by the stroke's weights (soft-brush.js).
  if (s.soft) { s.base = g.getImageData(0, 0, s.w, s.h).data; s.mask = new Float32Array(s.w * s.h); }
  return s;
}
/** The brush's colour for the slot: the colour as is; for roughness its brightness (light = rough); for normal, flat. */
function brushColour() {
  const hex = $("paintColor").value;
  if (kind() === "map") return hex;
  if (kind() === "normalMap") return "rgb(128,128,255)";
  const n = parseInt(hex.slice(1), 16), v = Math.round(0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255));
  return `rgb(${v},${v},${v})`;
}
function dab(hit) {
  if (!stroke || hit?.object !== stroke.mesh || !hit.uv) { if (stroke) stroke.last = null; return; }
  const u = ((hit.uv.x % 1) + 1) % 1, v = ((hit.uv.y % 1) + 1) % 1;
  const x = u * stroke.w, y = v * stroke.h, size = (+$("paintSize").value / 100) * stroke.w * 0.08;
  const g = stroke.g;
  if (stroke.soft) return softDab(x, y, size);
  g.fillStyle = g.strokeStyle = brushColour();
  g.lineCap = "round";
  g.lineWidth = size * 2;
  // Joined to the last dab when it is near (not across a UV seam), so a quick stroke has no gaps.
  if (stroke.last && Math.hypot(x - stroke.last[0], y - stroke.last[1]) < stroke.w * 0.1) { g.beginPath(); g.moveTo(...stroke.last); g.lineTo(x, y); g.stroke(); }
  g.beginPath(); g.arc(x, y, size, 0, Math.PI * 2); g.fill();
  stroke.last = [x, y];
  stroke.t.needsUpdate = true;
}
/** One dab of the soft brush, joined to the last like the hard one. */
function softDab(x, y, size) {
  const { g, w, h, base, mask, soft, last } = stroke;
  const from = last && Math.hypot(x - last[0], y - last[1]) < w * 0.1 ? last : [x, y];
  const box = stamp(mask, w, h, from[0], from[1], x, y, size, soft);
  if (box) {
    const col = brushColour();
    const rgb = col.startsWith("#") ? [1, 3, 5].map((i) => parseInt(col.slice(i, i + 2), 16)) : col.match(/\d+/g).map(Number);
    g.putImageData(new ImageData(blend(base, mask, w, box, rgb), box.w, box.h), box.x, box.y);
    stroke.t.needsUpdate = true;
  }
  stroke.last = [x, y];
}
// Before the view's own handlers (capture), so a stroke on the model does not also turn the view.
renderer.domElement.addEventListener("pointerdown", (e) => {
  if (!painting || !model) return;
  const hit = paintRay(e);
  if (!hit) return;
  e.stopImmediatePropagation();
  stroke = startStroke(hit.object);
  if (!stroke) return;
  renderer.domElement.setPointerCapture(e.pointerId);
  dab(hit);
}, { capture: true });
renderer.domElement.addEventListener("pointermove", (e) => { if (painting && stroke) { e.stopImmediatePropagation(); dab(paintRay(e)); } }, { capture: true });
const endStroke = () => { if (!stroke) return; stroke = null; showTexture(); };
renderer.domElement.addEventListener("pointerup", (e) => { if (painting && stroke) { e.stopImmediatePropagation(); endStroke(); } }, { capture: true });
renderer.domElement.addEventListener("pointercancel", endStroke);
$("paint").onclick = () => {
  painting = !painting;
  $("paint").classList.toggle("on", painting);
  $("paintTools").hidden = !painting;
  if (painting && picking) $("pickFaces").click();
  if (painting && edging) $("bevelEdges").click();
  if (painting && seaming) $("seamPathBtn").click();
  if (painting) msg(T("paintHint", "Paint on the model; drag off it to turn the view"));
};
$("texEdit").onclick = () => editTexture(false);
$("texNew").onclick = () => editTexture(true);
$("texRemove").onclick = () => {
  const mesh = meshOfChosen();
  if (!mesh) return;
  remember();
  const k = kind();
  [].concat(mesh.material).forEach((m) => { m[k] = null; if (k === "roughnessMap" && "roughness" in m) m.roughness = 0.5; m.needsUpdate = true; });
  showTexture();
};

// ---------- split into parts (Blender's Separate by loose parts / by material), so each can get its own texture ----------
/** The triangles of a mesh in groups that share no vertex position (each loose piece), by union-find. */
function loosePieces(geo) {
  const pos = geo.attributes.position, idx = geo.index;
  const n = idx ? idx.count : pos.count;
  const key = (k) => `${pos.getX(k).toFixed(5)},${pos.getY(k).toFixed(5)},${pos.getZ(k).toFixed(5)}`;
  // Vertices at the same place are one (a seam in UVs or normals still joins the piece).
  const id = new Map(), at = new Int32Array(pos.count);
  for (let k = 0; k < pos.count; k++) { const s2 = key(k); if (!id.has(s2)) id.set(s2, id.size); at[k] = id.get(s2); }
  const parent = new Int32Array(id.size).map((_, i) => i);
  const find = (a) => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  const v = (i) => at[idx ? idx.getX(i) : i];
  for (let i = 0; i + 2 < n; i += 3) { const a = find(v(i)); parent[find(v(i + 1))] = a; parent[find(v(i + 2))] = a; }
  const groups = new Map();
  for (let i = 0; i + 2 < n; i += 3) { const r = find(v(i)); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); }
  return [...groups.values()];
}
/** A new geometry with only these triangles (every attribute kept: UVs, normals, colours). */
function subGeometry(geo, tris) {
  const idx = geo.index, out = new THREE.BufferGeometry();
  const src = (i) => (idx ? idx.getX(i) : i);
  for (const [name, attr] of Object.entries(geo.attributes)) {
    const arr = new attr.array.constructor(tris.length * 3 * attr.itemSize);
    let o = 0;
    for (const t of tris) for (let j = 0; j < 3; j++) { const k = src(t + j); for (let c = 0; c < attr.itemSize; c++) arr[o++] = attr.array[k * attr.itemSize + c]; }
    out.setAttribute(name, new THREE.BufferAttribute(arr, attr.itemSize, attr.normalized));
  }
  return out;
}
function splitChosen(how) {
  const mesh = meshOfChosen();
  if (!mesh) return msg(T("needMesh", "Choose a part with a shape"), true);
  if (how === "ai") return splitByMeaning(mesh);
  const geo = mesh.geometry;
  let groups;
  if (how === "material" && Array.isArray(mesh.material) && geo.groups.length > 1) {
    groups = geo.groups.map((g) => { const t = []; for (let i = g.start; i < g.start + g.count; i += 3) t.push(i); return { tris: t, mat: mesh.material[g.materialIndex] }; });
  } else groups = loosePieces(geo).map((tris) => ({ tris, mat: matOf(mesh) }));
  if (groups.length < 2) return msg(T("splitNone", "This part is one piece already"));
  separateInto(mesh, groups);
}
/** A mesh becomes a group of meshes, one for each set of triangles (its place, materials and names kept). */
function separateInto(mesh, groups) {
  remember();
  const holder = new THREE.Group();
  holder.name = label(mesh);
  holder.position.copy(mesh.position); holder.quaternion.copy(mesh.quaternion); holder.scale.copy(mesh.scale);
  groups.forEach((g, i) => {
    const m = new THREE.Mesh(subGeometry(mesh.geometry, g.tris), g.mat.clone());
    m.name = `${label(mesh)} · ${T("piece", "piece")} ${i + 1}`;
    holder.add(m);
  });
  mesh.parent.add(holder);
  mesh.removeFromParent();
  rebuild();
  choose(holder);
  stats();
  msg(he ? HE.splitDone(groups.length) : `Split into ${groups.length} parts`);
}
// ---------- boolean: the chosen part with another part (union, subtract, intersect) through manifold-3d ----------
/** Lists the other parts in the "Boolean with…" menu (called when it is opened, so it is never stale). */
function fillBoolWith() {
  const sel = $("boolWith"), keep = sel.value;
  while (sel.options.length > 1) sel.remove(1);
  const me = meshOfChosen();
  meshes.forEach((p, i) => { if (p.mesh !== me && !isGenerated(p.mesh)) { const o = document.createElement("option"); o.value = String(i); o.textContent = p.name; sel.add(o); }; });
  sel.value = [...sel.options].some((o) => o.value === keep) ? keep : "";
}
/** A mesh's corners in world space (and its triangles), the form booleanMeshes takes. */
function worldMesh(mesh) {
  mesh.updateWorldMatrix(true, false);
  const pos = mesh.geometry.getAttribute("position"), v = new THREE.Vector3(), out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld); out.set([v.x, v.y, v.z], i * 3); }
  return { positions: out, index: mesh.geometry.index ? mesh.geometry.index.array : null };
}
/**
 * Combines the chosen part with the part picked in the menu; the two become one new part (undo brings them back).
 * The library loads here for the first time. If its WASM cannot load, a message says so and nothing changes.
 */
async function booleanChosen() {
  const a = meshOfChosen(), b = meshes[Number($("boolWith").value)]?.mesh, op = $("boolOp").value;
  $("boolWith").value = "";
  if (!a || !b || a === b || !b.parent) return msg(T("boolNeed", "Choose a part, then another part for the operation"), true);
  busy(T("boolBusy", "Working out the union / subtract / intersect…"));
  try {
    const wasm = await loadBoolean();
    const r = booleanMeshes(wasm, op, worldMesh(a), worldMesh(b));
    remember();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(r.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(r.index, 1));
    // The result lives in the first part's parent, so the corners go from world space to that parent's space.
    a.parent.updateWorldMatrix(true, false);
    geo.applyMatrix4(new THREE.Matrix4().copy(a.parent.matrixWorld).invert());
    geo.computeVertexNormals();
    const out = new THREE.Mesh(geo, matOf(a).clone());
    out.name = `${label(a)} ${{ union: "∪", subtract: "−", intersect: "∩" }[op]} ${label(b)}`;
    a.parent.add(out);
    a.removeFromParent();
    b.removeFromParent();
    rebuild();
    choose(out);
    stats();
    msg(T("boolDone", "Done"));
  } catch (e) {
    const code = e instanceof BooleanError ? e.code : "load";
    msg(code === "open" ? T("boolOpen", "A part is not a closed solid (no holes)") : code === "empty" ? T("boolEmpty", "The result is empty: the parts do not touch") : code === "input" ? T("boolBig", "A part cannot be used (too many triangles or broken)") : T("boolNoLib", "The boolean library did not load; try again"), true);
  } finally { busy(""); }
}
$("boolWith").onfocus = fillBoolWith;
$("boolWith").onchange = () => { if ($("boolWith").value) booleanChosen(); };
/**
 * Rounds the chosen part by Loop subdivision (subdivide.js; Blender's Subdivision Surface): the part is replaced by a
 * smoother copy with 4, 16 or 64 times the triangles, in the same place with the same material, children and keys.
 * One undo step brings the first part back. A part with bones is refused (its weights would not fit the new corners).
 */
function subdivideChosen() {
  const a = meshOfChosen();
  if (!a || !a.parent || isGenerated(a)) return msg(T("subdNeed", "Choose a part"), true);
  const g = a.geometry;
  if (g.getAttribute("skinIndex")) return msg(T("subdSkin", "This part has bones; it cannot be smoothed"), true);
  const pos = g.getAttribute("position"), uv = g.getAttribute("uv");
  const count = g.index ? g.index.count : pos.count;
  const levels = Math.min(Number($("subdLevels").value) || 1, maxLevels(count / 3) || 1);
  try {
    const r = subdivide({ positions: pos.array.slice(0, pos.count * 3), index: g.index ? g.index.array : null, uv: uv && !uv.isInterleavedBufferAttribute ? uv.array.slice(0, uv.count * 2) : undefined, creases: creasePairs(creasesOf(a), pos.count) }, levels);
    remember();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(r.positions, 3));
    if (r.uv) geo.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
    geo.setIndex(new THREE.BufferAttribute(r.index, 1));
    geo.computeVertexNormals();
    const out = new THREE.Mesh(geo, matOf(a).clone());
    out.name = a.name;
    out.position.copy(a.position); out.quaternion.copy(a.quaternion); out.scale.copy(a.scale); out.visible = a.visible;
    out.userData = { ...a.userData };
    keepCreases(out, r);
    for (const child of [...a.children]) if (!child.userData.generated) out.add(child);
    a.parent.add(out);
    a.removeFromParent();
    if (edging) $("bevelEdges").click();
    rebuild();
    choose(out);
    stats();
    msg(T("subdDone", (n) => `Smoothed: ${n} triangles`)(r.index.length / 3));
  } catch (e) {
    const code = e instanceof SubdivideError ? e.code : "input";
    msg(code === "big" ? T("subdBig", "Too many triangles; choose a lower level") : T("subdBad", "This part cannot be smoothed"), true);
  }
}
$("subdBtn").onclick = subdivideChosen;
/**
 * Replaces a part by a copy with new geometry (the same place, material, children and keys), so one undo step brings the
 * old part back whole. Shared by the clean-up row and the other mesh tools below.
 * @param {THREE.Mesh} a the part
 * @param {THREE.BufferGeometry} geo the new shape
 * @returns {THREE.Mesh} the new part (chosen)
 */
function swapGeometry(a, geo) {
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  const out = new THREE.Mesh(geo, a.material);
  out.name = a.name;
  out.position.copy(a.position); out.quaternion.copy(a.quaternion); out.scale.copy(a.scale); out.visible = a.visible;
  out.castShadow = a.castShadow; out.receiveShadow = a.receiveShadow;
  out.userData = { ...a.userData };
  for (const child of [...a.children]) if (!child.userData.generated) out.add(child);
  a.parent.add(out);
  a.removeFromParent();
  rebuild();
  choose(out);
  stats();
  return out;
}
/**
 * The chosen part's corners as the pure modules take them (positions, index, uv, normals), or a reason it cannot be
 * changed (a part with bones, morph shapes, several materials, or corners stored in a way these tools do not read).
 * @param {THREE.Mesh} a the part
 * @returns {{mesh: object} | {why: string}}
 */
function plainOf(a) {
  const g = a.geometry, pos = g.getAttribute("position"), uv = g.getAttribute("uv"), nm = g.getAttribute("normal");
  if (g.getAttribute("skinIndex")) return { why: "skin" };
  if (Object.keys(g.morphAttributes ?? {}).length || g.groups.length > 1) return { why: "groups" };
  if (!pos || pos.isInterleavedBufferAttribute || (uv && uv.isInterleavedBufferAttribute) || (nm && nm.isInterleavedBufferAttribute)) return { why: "bad" };
  return { mesh: { positions: pos.array.slice(0, pos.count * 3), index: g.index ? Uint32Array.from(g.index.array) : null, ...(uv ? { uv: uv.array.slice(0, uv.count * 2) } : {}), ...(nm ? { normals: nm.array.slice(0, nm.count * 3) } : {}) } };
}
/** The part of the panel that says what a clean-up would find in the chosen part. */
function cleanInfo() {
  const a = meshOfChosen(), el = $("cleanInfo");
  const p = a && !isGenerated(a) ? plainOf(a) : null;
  if (!p?.mesh || (p.mesh.index?.length ?? p.mesh.positions.length / 3) > 150000) { el.textContent = ""; return; } // big parts: no live count (it would cost a phone every choose)
  try {
    const dist = Math.max(0, Number($("cleanDist").value) || 0) / 100 * meshSize(p.mesh.positions);
    const r = analyzeMesh(p.mesh, dist);
    el.textContent = T("cleanInfo", (d, z, f) => `${d} doubled · ${z} empty · ${f} turned`)(r.doubles, r.degenerate, r.flipped);
  } catch { el.textContent = ""; }
}
/**
 * Cleans the chosen part for a game (mesh-clean.js; Blender's Merge by Distance and Recalculate Outside): "clean" merges
 * corners at the same place (and within the distance) and drops empty triangles and unused corners, "recalc" makes every
 * front side agree and face outwards, "flip" turns them all around, "fill" caps open holes, "loose" removes small floating pieces. Texture seams and hard edges stay. One undo step.
 * @param {string} op one of mesh-clean.js OPS
 */
function cleanChosen(op) {
  const a = meshOfChosen();
  if (!a || !a.parent || isGenerated(a)) return msg(T("cleanNeed", "Choose a part"), true);
  const p = plainOf(a);
  if (!p.mesh) return msg(p.why === "skin" ? T("cleanSkin", "This part has bones; clean it before adding bones") : p.why === "groups" ? T("cleanGroups", "This part has several materials; split it by material first") : T("cleanBad", "This part cannot be cleaned"), true);
  try {
    const m = p.mesh, geo = new THREE.BufferGeometry();
    let index, positions = m.positions, uv = m.uv, normals = m.normals, said;
    if (op === "clean") {
      const dist = Math.max(0, Math.min(5, Number($("cleanDist").value) || 0)) / 100 * meshSize(m.positions);
      const r = cleanMesh(m, { distance: dist });
      if (!r.merged && !r.degenerate && !r.unused) return msg(T("cleanNone", "Nothing to clean: the part is already tidy"));
      ({ index, positions, uv, normals } = r);
      said = T("cleanDone", (x, d) => `Cleaned: ${x} corners merged, ${d} empty triangles removed`)(r.merged, r.degenerate);
    } else if (op === "fill") {
      const r = fillHoles(m);
      if (!r.filled) return msg(T("fillNone", "No hole to close (or the holes are too long)"));
      ({ index, positions, uv, normals } = r);
      said = T("fillDone", (h, t) => `Closed ${h} hole${h === 1 ? "" : "s"} with ${t} triangles`)(r.filled, r.added);
    } else if (op === "loose") {
      const r = removeLoose(m);
      if (!r.removed) return msg(T("looseNone", "No small loose pieces"));
      ({ index, positions, uv, normals } = r);
      said = T("looseDone", (n, t) => `Removed ${n} loose piece${n === 1 ? "" : "s"} (${t} triangles)`)(r.removed, r.trisRemoved);
    } else if (op === "flip") {
      index = flipWinding(m.index ?? Uint32Array.from({ length: positions.length / 3 }, (_, i) => i));
      said = T("cleanFlipDone", (n) => `${n} triangles flipped`)(index.length / 3);
    } else {
      const r = recalcNormals(m);
      if (!r.flipped) return msg(T("cleanNone", "Nothing to clean: the part is already tidy"));
      index = r.index;
      said = T("cleanRecalcDone", (n) => `${n} triangles turned to face the same way`)(r.flipped);
    }
    if (normals) normals = orientNormals(normals, positions, index);
    remember();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    if (uv) geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    if (normals) geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3)); else geo.computeVertexNormals();
    swapGeometry(a, geo);
    msg(said);
  } catch (e) {
    msg(e instanceof CleanError && e.code === "big" ? T("cleanBig", "Too many triangles to clean") : T("cleanBad", "This part cannot be cleaned"), true);
  }
}
$("cleanBtn").onclick = () => cleanChosen($("cleanOp").value);
$("cleanDist").oninput = cleanInfo;
$("cleanOp").onchange = () => { $("cleanDistRow").hidden = $("cleanOp").value !== "clean"; };
/**
 * Reduces the chosen part to a share of its triangles (lod.js; Blender's Decimate, Max's ProOptimizer): edges are
 * collapsed where the shape changes least, borders and texture seams are held, uv and hard-edge normals are kept. The
 * part is replaced by the lighter copy (one undo step). For a game's LOD chain use the chat tool model_lod, which makes
 * Name_LOD1..3 beside the original.
 * @param {number} ratio share of the triangles to keep, above 0 and below 1
 */
async function reduceChosen(ratio) {
  const a = meshOfChosen();
  if (!a || !a.parent || isGenerated(a)) return msg(T("lodNeed", "Choose a part"), true);
  const p = plainOf(a);
  if (!p.mesh) return msg(p.why === "skin" ? T("lodSkin", "This part has bones; reduce it before adding bones") : p.why === "groups" ? T("lodGroups", "This part has several materials; split it by material first") : T("lodBad", "This part cannot be reduced"), true);
  busy(T("lodBusy", "Reducing triangles…"));
  try {
    await new Promise((r) => setTimeout(r, 30)); // let the busy text show before the work holds the page
    const r = decimate(p.mesh, ratio);
    if (r.trisAfter >= r.trisBefore) return msg(T("lodSame", "Nothing to reduce: the part is already light"));
    remember();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(r.positions, 3));
    if (r.uv) geo.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
    geo.setIndex(new THREE.BufferAttribute(r.index, 1));
    if (r.normals) geo.setAttribute("normal", new THREE.BufferAttribute(r.normals, 3)); else geo.computeVertexNormals();
    swapGeometry(a, geo);
    msg(T("lodDone", (x, y) => `Reduced: ${x} → ${y} triangles`)(r.trisBefore, r.trisAfter));
  } catch (e) {
    msg(e instanceof LodError && e.code === "big" ? T("lodBig", "Too many triangles to reduce here; use the chat") : T("lodBad", "This part cannot be reduced"), true);
  } finally { busy(""); }
}
$("lodBtn").onclick = () => reduceChosen(Number($("lodRatio").value) || 0.5);
/**
 * Gives the chosen part a wall thickness (solidify.js; Blender's Solidify, Max's Shell): a closed part becomes hollow, a
 * sheet becomes a slab with walls along its open edges. The thickness is a share of the part's size, so it fits a part
 * in any unit. The part is replaced by the thicker copy (one undo step). The chat tool model_solidify does it on a file.
 * @param {number} share the thickness as a share of the part's size (0.02 is 2%)
 * @param {boolean} outward put the new skin outside the surface
 */
async function solidifyChosen(share, outward) {
  const a = meshOfChosen();
  if (!a || !a.parent || isGenerated(a)) return msg(T("solidNeed", "Choose a part"), true);
  const p = plainOf(a);
  if (!p.mesh) return msg(p.why === "skin" ? T("solidSkin", "This part has bones; add thickness before adding bones") : p.why === "groups" ? T("solidGroups", "This part has several materials; split it by material first") : T("solidBad", "This part cannot be thickened"), true);
  busy(T("solidBusy", "Adding thickness…"));
  try {
    await new Promise((r) => setTimeout(r, 30)); // let the busy text show before the work holds the page
    const r = solidify(p.mesh, Math.max(1e-6, share * meshSize(p.mesh.positions)), { outward });
    remember();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(r.positions, 3));
    if (r.uv) geo.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
    geo.setIndex(new THREE.BufferAttribute(r.index, 1));
    if (r.normals) geo.setAttribute("normal", new THREE.BufferAttribute(r.normals, 3)); else geo.computeVertexNormals();
    swapGeometry(a, geo);
    msg(T("solidDone", (x, y) => `Thickness added: ${x} → ${y} triangles`)(r.trisBefore, r.trisAfter));
  } catch (e) {
    msg(e instanceof SolidifyError && e.code === "big" ? T("solidBig", "Too many triangles here; use the chat") : T("solidBad", "This part cannot be thickened"), true);
  } finally { busy(""); }
}
$("solidBtn").onclick = () => solidifyChosen(Number($("solidThick").value) || 0.02, $("solidOut").checked);
/**
 * Adds a collision part for the chosen part (collision.js; Unreal's UBX / UCX, Unity's colliders, Godot's -convcolonly): a
 * box, sphere, capsule or convex hull around it (or the simplest that fits, "auto"), as a new translucent green part in the
 * same place, named the way the chosen engine reads it on import and exported with the model. One undo step.
 * @param {string} shape one of collision.js SHAPES
 * @param {string} engine one of collision.js ENGINES
 */
function collisionChosen(shape, engine) {
  const a = meshOfChosen();
  if (!a || !a.parent || isGenerated(a)) return msg(T("colNeed", "Choose a part"), true);
  if (a.userData.kesherCollision) return msg(T("colAlready", "This is already a collision part"), true);
  const g = a.geometry, pos = g.getAttribute("position");
  if (g.getAttribute("skinIndex")) return msg(T("colSkin", "This part has bones; it gets no collision shape"), true);
  if (!pos || pos.isInterleavedBufferAttribute) return msg(T("colBad", "A collision shape cannot be made for this part"), true);
  try {
    const sh = collisionShape(pos.array.slice(0, pos.count * 3), shape);
    const m = shapeMesh(sh);
    remember();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(m.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(m.index, 1));
    geo.computeVertexNormals();
    const same = a.parent.children.filter((c) => c.userData.kesherCollision && c.userData.collisionOf === a.uuid).length;
    const out = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x33cc66, transparent: true, opacity: 0.3, depthWrite: false }));
    out.name = collisionName(engine, sh.type, a.name || "Mesh", same);
    out.position.copy(a.position); out.quaternion.copy(a.quaternion); out.scale.copy(a.scale);
    out.userData = { kesherCollision: sh.type, collisionOf: a.uuid };
    a.parent.add(out);
    rebuild();
    choose(out);
    stats();
    msg(T("colDone", (n, k) => `Added ${n} (${k})`)(out.name, sh.type));
  } catch (e) {
    const code = e instanceof CollisionError ? e.code : "input";
    msg(code === "flat" ? T("colFlat", "This part is flat (no volume for a convex hull); try a box") : code === "big" ? T("colBig", "Too many corners for a collision shape") : T("colBad", "A collision shape cannot be made for this part"), true);
  }
}
$("colBtn").onclick = () => collisionChosen($("colShape").value, $("colEngine").value);
/**
 * Moves the chosen part's origin (pivot) without moving the shape (origin.js; Blender's Set Origin): the corners are
 * shifted and the part's position moves by the same amount through its own matrix, so it looks the same and now turns,
 * scales and is placed from the new point. The part is replaced by a copy (so Undo brings the old one back); its
 * children keep their world place. A part with bones or animation keys is refused (they point at the old origin).
 * @param {string} mode one of origin.js MODES, or "vertex" / "face" with the tap that chose it
 * @param {{point: THREE.Vector3, faceIndex: number} | null} [hit] the raycast hit of that tap (for "vertex" and "face")
 */
function originChosen(mode, hit) {
  const a = meshOfChosen();
  if (!a || !a.parent || isGenerated(a)) return msg(T("originNeed", "Choose a part"), true);
  const g = a.geometry, pos = g.getAttribute("position");
  if (g.getAttribute("skinIndex")) return msg(T("originSkin", "This part has bones; its origin cannot be moved"), true);
  if (a.userData.anim?.length) return msg(T("originKeys", "This part has animation keys; delete them before moving the origin"), true);
  if (!pos || pos.isInterleavedBufferAttribute) return msg(T("originBad", "This part's origin cannot be moved"), true);
  const raw = pos.array.slice(0, pos.count * 3);
  a.updateMatrix();
  const world = new THREE.Vector3().applyMatrix4(new THREE.Matrix4().copy(a.matrix).invert()); // the parent's origin, in the part's own coordinates
  const index = g.index ? g.index.array : null;
  a.updateWorldMatrix(true, false);
  const pick = mode === "cursor" ? { cursor: a.worldToLocal(new THREE.Vector3(...cursor3)).toArray() } : hit ? (mode === "vertex" ? { vertex: nearestVertex(raw, a.worldToLocal(hit.point.clone()).toArray(), { tri: hit.faceIndex, index }) } : { face: hit.faceIndex }) : {};
  const point = originPoint(raw, mode, { world: world.toArray(), index, ...pick });
  if (!point) return msg(T("originBad", "This part's origin cannot be moved"), true);
  if (isAtOrigin(raw, point)) return msg(T("originSame", "The origin is already there"));
  remember();
  const geo = g.clone();
  geo.setAttribute("position", new THREE.BufferAttribute(recentre(raw, point), 3));
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  const out = new THREE.Mesh(geo, a.material);
  const shift = new THREE.Vector3(...point);
  out.name = a.name;
  out.position.copy(shift).applyMatrix4(a.matrix); out.quaternion.copy(a.quaternion); out.scale.copy(a.scale); out.visible = a.visible;
  out.castShadow = a.castShadow; out.receiveShadow = a.receiveShadow;
  out.userData = { ...a.userData };
  for (const child of [...a.children]) { if (!child.userData.generated) child.position.sub(shift); out.add(child); }
  a.parent.add(out);
  a.removeFromParent();
  rebuild();
  choose(out);
  stats();
  msg(T("originDone", "Origin moved; the part stayed in place"));
}
/** "vertex" or "face" once the origin menu has asked for a tap on the part; the next tap in the view does the move. */
var originArm = null, originDots = null;
/** While a tap is awaited: yellow dots on the chosen part where it can put the origin (its corners or face middles). */
function showOriginMarks() {
  originDots?.removeFromParent();
  originDots = null;
  const mesh = originArm ? meshOfChosen() : null, pos = mesh?.geometry.getAttribute("position");
  if (!pos || pos.isInterleavedBufferAttribute) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(tapMarks(pos.array.slice(0, pos.count * 3), originArm, mesh.geometry.index?.array), 3));
  originDots = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffe040, size: 8, sizeAttenuation: false, depthTest: false }));
  originDots.renderOrder = 999;
  originDots.userData.generated = true;
  mesh.add(originDots);
}
// ---------- The 3D cursor (cursor3d.js; Blender's cursor): a point placed by a long-press (or Shift + click) on the part, snapped, reset, saved in the file; "Origin to 3D cursor" moves the origin there ----------
/** The cursor's place in the scene, and the cross that shows it (kept out of the file and the part list). */
var cursor3 = [0, 0, 0], cursorObj = null, cursorTap = null;
function setCursor(c) {
  cursor3 = cleanCursor(c) ?? resetCursor();
  if (!cursorObj) {
    const pts = [-1, 0, 0, 1, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, -1, 0, 0, 1];
    for (let i = 0; i < 64; i++) { const a = (i / 64) * Math.PI * 2, b = ((i + 1) / 64) * Math.PI * 2; pts.push(Math.cos(a) * 0.6, Math.sin(a) * 0.6, 0, Math.cos(b) * 0.6, Math.sin(b) * 0.6, 0); }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pts), 3));
    cursorObj = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xff3050, depthTest: false, transparent: true }));
    cursorObj.renderOrder = 998;
    cursorObj.userData.generated = true;
    cursorObj.raycast = () => {}; // never picked
    scene.add(cursorObj);
  }
  cursorObj.position.set(...cursor3);
}
/**
 * Puts the 3D cursor on the surface under a long-press or click at `e`.
 * @param {{clientX: number, clientY: number}} e  @param {boolean} snap  true: at the nearest corner of the triangle hit instead of the exact point
 * @returns {boolean} whether the pointer was over a part
 */
function placeCursorAt(e, snap) {
  if (!model || quad) return false;
  const hit = rayAt(e).intersectObjects(meshes.filter((p) => p.mesh.visible && !isGenerated(p.mesh)).map((p) => p.mesh), false)[0];
  if (!hit) return false;
  let at = hit.point.toArray();
  if (snap && hit.faceIndex !== undefined) {
    const g = hit.object.geometry, pos = g.getAttribute("position"), ix = g.index, corners = [];
    for (let k = 0; k < 3; k++) { const i = ix ? ix.getX(hit.faceIndex * 3 + k) : hit.faceIndex * 3 + k, v = new THREE.Vector3().fromBufferAttribute(pos, i); hit.object.localToWorld(v); corners.push(...v.toArray()); }
    at = snapToVertex(corners, at) ?? at;
  }
  setCursor(placeAt(cursor3, at));
  msg(T("cursorPlaced", "3D cursor placed"));
  return true;
}
{ // touch: hold a finger still on the part; mouse: the same, or Shift + click (to the nearest corner)
  const lp = longPress(), view = renderer.domElement;
  view.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary) return lp.cancel();
    lp.down(e.clientX, e.clientY, performance.now());
    cursorTap = { clientX: e.clientX, clientY: e.clientY };
    setTimeout(() => { if (lp.due(performance.now()) && placeCursorAt(cursorTap, false)) down = null; }, LONG_PRESS_MS + 30); // down = null: the lifted finger is not also a choose-tap
  });
  view.addEventListener("pointermove", (e) => lp.move(e.clientX, e.clientY));
  view.addEventListener("pointerup", (e) => { lp.up(); if (e.shiftKey && e.pointerType === "mouse" && down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) <= 4 && placeCursorAt(e, true)) down = null; }, { capture: true });
  view.addEventListener("pointercancel", () => lp.cancel());
}
/** The cursor actions are extra rows of the Origin menu (so the page needs no new control and the phone gets them too). */
for (const [value, key, text] of [["cursor", "oCursor", "3D cursor"], ["cursorSel", "cursorSel", "Put the 3D cursor at the selection's center"], ["cursorVertex", "cursorVertex", "Put the 3D cursor at a tapped corner…"], ["cursorReset", "cursorReset", "Reset the 3D cursor to world zero"]]) {
  const o = document.createElement("option");
  o.value = value; o.textContent = T(key, text);
  $("originTo").append(o);
}
$("originTo").onchange = () => {
  const v = $("originTo").value, m = cleanMode(v), pm = cleanPickMode(v);
  $("originTo").value = "";
  if (v === "cursorReset") { setCursor(resetCursor()); return msg(T("cursorReset", "3D cursor at world zero")); }
  if (v === "cursorSel") {
    const part = meshOfChosen() ?? chosen;
    const box = part ? new THREE.Box3().setFromObject(part) : null;
    const at = box && !box.isEmpty() ? selectionCenter([...box.min.toArray(), ...box.max.toArray()]) : null;
    if (!at) return msg(T("originNeed", "Choose a part"), true);
    setCursor(at);
    return msg(T("cursorPlaced", "3D cursor placed"));
  }
  if (v === "cursorVertex") { originArm = "cursorVertex"; msg(T("originTap", "Tap the part where the origin should go")); return; }
  if (m || pm === "cursor") { originArm = null; showOriginMarks(); originChosen(m ?? pm); } else if (pm === "vertex" || pm === "face") {
    if (!meshOfChosen()) return msg(T("originNeed", "Choose a part"), true);
    originArm = pm;
    showOriginMarks();
    msg(T("originTap", "Tap the part where the origin should go"));
  }
};
// ---------- UV projection: new picture coordinates for the chosen part, its layout, and a checker to see them (uv-project.js) ----------
/**
 * Replaces the chosen part's UVs by a projection (box, planar or cylindrical; Blender's Project from Box / Cylinder). The shape
 * stays; corners where two sides meet are copied. One undo step. A part with bones or morph shapes is refused.
 * @param {{mode: string, axis?: string, tile?: number}} plan  Taken from the UV row, or from the task bar's words.
 */
function uvChosen(plan) {
  const a = meshOfChosen();
  if (!a || !a.parent || isGenerated(a)) return msg(T("uvNeed", "Choose a part with a shape"), true);
  const g = a.geometry;
  if (g.getAttribute("skinIndex")) return msg(T("uvSkin", "This part has bones; project UVs before adding bones"), true);
  if (Object.keys(g.morphAttributes ?? {}).length) return msg(T("uvMorph", "This part has morph shapes; its UVs cannot be projected"), true);
  const tile = Number.isFinite(plan.tile) && plan.tile > 0 ? plan.tile : 0;
  try {
    const packing = plan.mode === "pack", packed = packing ? packedGeometry(g) : null;
    const next = packed ? packed.geometry : projectedGeometry(g, plan.mode, { axis: plan.axis ?? "auto", tile });
    remember();
    // The part is replaced by a copy with the new geometry (as the origin tool does), so Undo brings the old part back whole.
    const out = new THREE.Mesh(next, a.material);
    out.name = a.name;
    out.position.copy(a.position); out.quaternion.copy(a.quaternion); out.scale.copy(a.scale); out.visible = a.visible;
    out.castShadow = a.castShadow; out.receiveShadow = a.receiveShadow;
    out.userData = { ...a.userData };
    for (const child of [...a.children]) if (!child.userData.generated) out.add(child);
    a.parent.add(out);
    a.removeFromParent();
    edgePick = null;
    if (edging) $("bevelEdges").click(); else showEdges();
    rebuild();
    choose(out);
    stats();
    const st = uvStats(next.getAttribute("uv").array, next.index ? next.index.array : null);
    $("uvBox").hidden = false;
    showUv();
    if (packed) msg(he ? HE.uvPackDone(packed.islands, Math.round(packed.used * 100)) : `Packed ${packed.islands} UV island${packed.islands === 1 ? "" : "s"} into the picture · ${Math.round(packed.used * 100)}% covered`);
    else msg(he ? HE.uvDone(plan.mode, st.triangles, st.mirrored) : `Projected UVs (${plan.mode}) · ${st.triangles} triangles${st.mirrored ? ` · ${st.mirrored} mirrored (normal for planar)` : ""}`);
  } catch (e) {
    msg(e instanceof UvError && e.code === "none" ? T("uvPackNone", "This part has no UVs to pack; project them first") : e instanceof UvError && e.code === "big" ? T("uvBig", "Too many triangles to project") : T("uvBad", "UVs cannot be projected on this part"), true);
  }
}
/** The UV row's choices as a plan. */
const uvPlanOfRow = () => ({ mode: $("uvMode").value, axis: $("uvAxis").value, tile: Number($("uvTile").value) });
/** A plan from anywhere (the chat model's JSON, the words): only known modes and axes, a tile size or 0; null when not a plan. */
function cleanUvPlan(p) {
  if (!p || typeof p !== "object" || !UV_MODES.includes(p.mode)) return null;
  return { mode: p.mode, axis: UV_AXES.includes(p.axis) ? p.axis : "auto", tile: Number(p.tile) > 0 ? Number(p.tile) : 0 };
}
$("uvGo").onclick = () => uvChosen(uvPlanOfRow());
$("uvPack").onclick = () => uvChosen({ mode: "pack" });
// Axis and tile do nothing for some modes: say so by switching them off instead of letting them be ignored in silence.
$("uvMode").onchange = () => { $("uvAxis").disabled = $("uvMode").value === "box"; };
$("uvMode").onchange();
/** The chosen part's UV layout in the panel (when it is open): the picture, and one line with the numbers. */
function showUv() {
  showSeams();
  if ($("uvBox").hidden) return;
  const mesh = meshOfChosen(), uv = mesh?.geometry.getAttribute("uv");
  const cv = $("uvCv"), dpr = window.devicePixelRatio || 1, size = Math.round(280 * Math.min(2, dpr));
  cv.width = cv.height = size;
  if (!uv) { cv.getContext("2d").clearRect(0, 0, size, size); $("uvInfo").textContent = T("uvNone", "This part has no UVs. Project them to see a layout."); return; }
  const flat = new Float32Array(uv.count * 2);
  for (let i = 0; i < uv.count; i++) { flat[i * 2] = uv.getX(i); flat[i * 2 + 1] = uv.getY(i); }
  const index = mesh.geometry.index ? mesh.geometry.index.array : null, css = window.getComputedStyle(document.documentElement), v = (n, d) => css.getPropertyValue(n).trim() || d;
  drawUv(cv, { uv: flat, index }, { accent: v("--accent", "#8fa2ff"), line: v("--line", "#3a3c42"), ink: v("--muted", "#9b9fa8") });
  const st = uvStats(flat, index);
  $("uvInfo").textContent = he ? HE.uvStat(st.triangles, st.mirrored, st.outside) : `${st.triangles} triangles${st.mirrored ? ` · ${st.mirrored} mirrored (in red)` : ""}${st.outside ? ` · ${st.outside} reach outside the picture (tiling)` : ""}`;
}
$("uvShow").onclick = () => { $("uvBox").hidden = !$("uvBox").hidden; showUv(); };
// The checker is a way of drawing, never a change to the part: while it is on, every part that has UVs is drawn with a checker
// material for the length of one render and given its own material back straight after, so nothing saved, undone or exported ever sees it.
function checkerMaterial() {
  if (checkerMat) return checkerMat;
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  c.getContext("2d").putImageData(new window.ImageData(checkerPixels(512, 8), 512, 512), 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.flipY = false; // the model's UVs run down the picture, like glTF's
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  checkerMat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.9, metalness: 0 });
  return checkerMat;
}
/** Puts the checker on every part with UVs for the next render; returns the function that gives the real materials back. */
function swapChecker() {
  if (!checkerOn || !model) return () => {};
  const swaps = [];
  model.traverse((o) => { if (o.isMesh && !o.userData.generated && o.geometry?.attributes.uv) { swaps.push([o, o.material]); o.material = checkerMaterial(); } });
  return () => { for (const [o, m] of swaps) o.material = m; };
}
$("uvChecker").onclick = () => { checkerOn = !checkerOn; $("uvChecker").setAttribute("aria-pressed", String(checkerOn)); };

// ---------- creases (Blender's Edge Crease): chosen edges that stay sharp when the part is subdivided ----------
/** The part's creased edge names; none once its corners have changed. Kept in userData, so a saved GLB carries them in its extras. */
function creasesOf(mesh, geo = mesh?.geometry) {
  const s = mesh?.userData.kesherCreases, pos = geo?.getAttribute("position");
  return new Set(s && pos && Array.isArray(s.keys) && s.n === pos.count && s.idx === (geo.index ? geo.index.count : 0) ? s.keys : []);
}
function setCreases(mesh, keys) {
  const pos = mesh.geometry.getAttribute("position");
  if (keys.size) mesh.userData.kesherCreases = { keys: [...keys], n: pos.count, idx: mesh.geometry.index ? mesh.geometry.index.count : 0 };
  else delete mesh.userData.kesherCreases;
}
/** After a subdivision: the creased halves of `r` (corner pairs) as the new part's creases. */
function keepCreases(mesh, r) {
  if (!r.creases) return void delete mesh.userData.kesherCreases;
  const w = weld(r.positions, r.positions.length / 3);
  setCreases(mesh, new Set(r.creases.map(([a, b]) => edgeKey(w[a], w[b]))));
}

// ---------- bevel: choose edges by a tap (or all the sharp ones), then chamfer or round them (bevel.js; Blender's Bevel) ----------
let edging = false;
let edgePick = null; // { mesh, keys: Set of edge names }
let edgeOverlay = null;
let creaseOverlay = null;
const bevelData = new WeakMap();
/** A geometry as bevel.js reads it ({ positions, index, uv, skinned }), kept until its positions change. */
function dataOf(geo) {
  const pos = geo.getAttribute("position"), uv = geo.getAttribute("uv"), hit = bevelData.get(geo);
  if (hit && hit.version === pos.version && hit.data.index === (geo.index ? geo.index.array : null)) return hit.data;
  if (pos.isInterleavedBufferAttribute) return null;
  const data = { positions: pos.array.slice(0, pos.count * 3), index: geo.index ? geo.index.array : null, uv: uv && !uv.isInterleavedBufferAttribute ? uv.array.slice(0, uv.count * 2) : undefined, skinned: !!geo.getAttribute("skinIndex") };
  bevelData.set(geo, { version: pos.version, data });
  return data;
}
/** Draws the chosen edges over the part (orange lines) and the count in the row. */
function showEdges() {
  edgeOverlay?.removeFromParent();
  edgeOverlay = null;
  $("bevelRow").hidden = !edging;
  const n = edgePick?.keys.size ?? 0;
  $("bevelInfo").textContent = n ? (he ? HE.bevelInfo(n) : `${n} edges chosen`) : T("bevelHint", "Tap an edge of the part to choose or un-choose it; 'All sharp' chooses by the angle.");
  $("bevelGo").disabled = $("creaseBtn").disabled = !n;
  // The part's creases, in light blue, while edges are being chosen.
  creaseOverlay?.removeFromParent();
  creaseOverlay = null;
  const part = edging ? (edgePick?.mesh ?? meshOfChosen()) : null;
  const sharp = part && !isGenerated(part) ? creasesOf(part) : new Set();
  if (sharp.size) {
    const lines = new THREE.BufferGeometry();
    lines.setAttribute("position", new THREE.BufferAttribute(edgeLines(dataOf(part.geometry), sharp), 3));
    creaseOverlay = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: 0x40c8ff, depthTest: false }));
    creaseOverlay.renderOrder = 998;
    creaseOverlay.userData.generated = true;
    part.add(creaseOverlay);
  }
  $("creaseBtn").textContent = n && [...edgePick.keys].every((k) => sharp.has(k)) ? T("uncreaseBtn", "◇ Remove crease") : T("creaseBtn", "◆ Crease");
  if (!n) return;
  const data = dataOf(edgePick.mesh.geometry);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(edgeLines(data, edgePick.keys), 3));
  edgeOverlay = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffa040, depthTest: false }));
  edgeOverlay.renderOrder = 999;
  edgeOverlay.userData.generated = true;
  edgePick.mesh.add(edgeOverlay);
}
/** A tap on the part while choosing edges: the edge of that triangle nearest to the tap goes in or out of the choice. */
function pickEdgeAt(mesh, hit) {
  const data = dataOf(mesh.geometry);
  if (!data) return;
  const key = edgeAt(data, hit.faceIndex, mesh.worldToLocal(hit.point.clone()).toArray());
  if (!key) return msg(T("bevelOpen", "An open edge cannot be bevelled"), true);
  edgePick = { mesh, keys: toggleEdge(edgePick?.mesh === mesh ? edgePick.keys : new Set(), key) };
  showEdges();
}
$("bevelEdges").onclick = () => {
  edging = !edging;
  $("bevelEdges").classList.toggle("on", edging);
  if (edging && picking) $("pickFaces").click();
  if (edging && painting) $("paint").click();
  if (edging && seaming) $("seamPathBtn").click();
  if (!edging) edgePick = null;
  showEdges();
};
$("bevelSharp").onclick = () => {
  const mesh = meshOfChosen(), data = mesh && dataOf(mesh.geometry);
  if (!data) return msg(T("bevelNeed", "Choose a part, then its edges"), true);
  if (!edging) $("bevelEdges").click();
  edgePick = { mesh, keys: new Set(sharpEdges(data, Number($("pickAngle").value))) };
  showEdges();
};
$("bevelClear").onclick = () => { edgePick = null; showEdges(); };
// Crease the chosen edges, or remove the crease when all of them already have it; one undo step.
$("creaseBtn").onclick = () => {
  const mesh = edgePick?.mesh;
  if (!mesh || !edgePick.keys.size) return;
  // The chosen edges are of the rounded shape; the modifier rounds again from the first one, where they do not exist.
  if (subdState.get(mesh)?.levels) return msg(T("creaseMods", "Turn the smoothing modifier off, crease, then turn it on again"), true);
  remember();
  const sharp = creasesOf(mesh), off = [...edgePick.keys].every((k) => sharp.has(k));
  for (const k of edgePick.keys) if (off) sharp.delete(k); else sharp.add(k);
  setCreases(mesh, sharp);
  showEdges();
  msg(off ? T("uncreased", "The crease was removed") : T("creased", "Creased: these edges stay sharp when you subdivide"));
};
/**
 * Bevels the chosen edges of the chosen part: the part is replaced by a new one with the same place, material, children
 * and keys; one undo step brings the first back. A part with bones is refused. `plan` (from the chat words) bevels all
 * sharp edges at that width and segments instead of the tapped ones.
 */
function bevelChosen(plan) {
  const a = plan ? meshOfChosen() : edgePick?.mesh;
  if (!a || !a.parent || isGenerated(a)) return msg(T("bevelNeed", "Choose a part, then its edges"), true);
  const data = dataOf(a.geometry);
  if (!data) return msg(T("bevelBad", "This part cannot be bevelled"), true);
  if (data.skinned) return msg(T("bevelSkin", "This part has bones; it cannot be bevelled"), true);
  const keys = plan ? sharpEdges(data, plan.angle) : [...(edgePick?.keys ?? [])];
  if (!keys.length) return msg(T("bevelNone", "Choose edges first (tap an edge, or 'All sharp')"), true);
  a.geometry.computeBoundingBox();
  const size = Math.max(...a.geometry.boundingBox.getSize(new THREE.Vector3()).toArray());
  const pct = plan ? plan.width : Number($("bevelWidth").value), segments = plan ? plan.segments : Number($("bevelSeg").value);
  try {
    const r = bevel(data, keys, { width: widthFor(size, pct), segments, contour: plan ? null : bevelContour });
    remember();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(r.positions, 3));
    if (r.uv) geo.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
    geo.setIndex(new THREE.BufferAttribute(r.index, 1));
    geo.computeVertexNormals();
    const out = new THREE.Mesh(geo, matOf(a).clone());
    out.name = a.name;
    out.position.copy(a.position); out.quaternion.copy(a.quaternion); out.scale.copy(a.scale); out.visible = a.visible;
    out.userData = { ...a.userData };
    for (const child of [...a.children]) if (!child.userData.generated) out.add(child);
    a.parent.add(out);
    a.removeFromParent();
    edgePick = null;
    if (edging) $("bevelEdges").click(); else showEdges();
    rebuild();
    choose(out);
    stats();
    msg(r.clamped ? T("bevelNarrow", "The width was lowered so the triangles do not fold over") : (he ? HE.bevelDone(r.beveled, r.index.length / 3) : `Bevelled ${r.beveled} edges · ${r.index.length / 3} triangles`));
  } catch (e) {
    const code = e instanceof BevelError ? e.code : "input";
    msg(code === "bigInput" ? T("bevelBigIn", "This part has too many triangles to bevel") : code === "big" ? T("bevelBig", "Too many triangles; choose fewer edges or fewer segments") : code === "none" ? T("bevelOpen", "An open edge cannot be bevelled") : code === "bones" ? T("bevelSkin", "This part has bones; it cannot be bevelled") : T("bevelBad", "This part cannot be bevelled"), true);
  }
}
$("bevelGo").onclick = () => bevelChosen();
// The profile's contour curve: a preset, or its three points dragged in the small box (the other half mirrors it).
let bevelContour = null;
function drawContour() {
  const pts = [];
  for (let i = 0; i <= 24; i++) pts.push(`${(i / 24) * 120},${(48 - contourAt(bevelContour, i / 24) * 40).toFixed(1)}`);
  $("contourLine").setAttribute("points", pts.join(" "));
  const h = [1 / 6, 1 / 3, 0.5].map((x) => contourAt(bevelContour, x));
  $("bevelContour").querySelectorAll("circle").forEach((d, i) => d.setAttribute("cy", String(48 - h[i] * 40)));
}
$("contourPreset").onchange = () => {
  const name = $("contourPreset").value;
  if (name !== "custom") bevelContour = CONTOURS[name] ? [...CONTOURS[name]] : null;
  else bevelContour ??= [1 / 6, 1 / 3, 0.5].map((x) => contourAt(null, x));
  // A shaped contour needs enough segments to show its shape.
  if (name !== "round" && name !== "flat" && Number($("bevelSeg").value) < 6) $("bevelSeg").value = "6";
  drawContour();
};
$("bevelContour").addEventListener("pointerdown", (e) => {
  const box = $("bevelContour"), r = box.getBoundingClientRect();
  // The nearest of the three points (across); it follows the pointer up and down.
  const x = ((e.clientX - r.left) / r.width) * 120, i = Math.min(2, Math.max(0, Math.round(Math.min(x, 120 - x) / 20) - 1));
  const move = (m) => {
    bevelContour ??= [1 / 6, 1 / 3, 0.5].map((v) => contourAt(null, v));
    const y = ((m.clientY - r.top) / r.height) * 96;
    bevelContour[i] = Math.round(Math.min(1, Math.max(-1, (48 - y) / 40)) * 20) / 20;
    $("contourPreset").value = "custom";
    if (Number($("bevelSeg").value) < 6) $("bevelSeg").value = "6";
    drawContour();
  };
  e.preventDefault();
  box.setPointerCapture?.(e.pointerId);
  move(e);
  box.onpointermove = move;
  box.onpointerup = box.onpointercancel = () => { box.onpointermove = box.onpointerup = box.onpointercancel = null; };
});
drawContour();
// ---------- seams and unwrap: cut edges (marked from the tapped ones or by angle), flatten the pieces, relax the inside (uv-unwrap.js) ----------
// `var` so that choose() may call showSeams() before this part of the file has run (it does nothing until then).
var seamOverlay = null, seamUiReady = false, seaming = false, seamStart = null, seamDot = null; // seamStart: { mesh, corner } after the first tap of a seam path
/** The chosen part's seams as edge names, or an empty set when none were marked or the part has changed since (another corner count). */
function seamsOf(mesh) {
  const s = mesh?.userData.seams, pos = mesh?.geometry.getAttribute("position");
  return new Set(s && pos && s.n === pos.count && s.idx === (mesh.geometry.index ? mesh.geometry.index.count : 0) ? s.keys : []);
}
/** Keeps a set of seams on the part, tied to its corner count so an edit that changes the corners drops them. */
function setSeams(mesh, keys) {
  const pos = mesh.geometry.getAttribute("position");
  if (keys.size) mesh.userData.seams = { keys: [...keys], n: pos.count, idx: mesh.geometry.index ? mesh.geometry.index.count : 0 };
  else delete mesh.userData.seams;
}
/** Draws the chosen part's seams over it in red, and the count in the line under the buttons. */
function showSeams() {
  if (!seamUiReady) return;
  seamOverlay?.removeFromParent();
  seamOverlay = null;
  showSeamDot();
  const mesh = meshOfChosen(), data = mesh && !isGenerated(mesh) ? dataOf(mesh.geometry) : null, keys = data ? seamsOf(mesh) : new Set();
  const info = $("seamInfo");
  if (info) info.textContent = !data ? "" : keys.size ? (he ? HE.seamCount(keys.size) : `${keys.size} seams marked (red)`) : T("seamHint", "Tap edges of the part ('Choose edges'), then 'Mark seam'");
  if (!keys.size) return;
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(edgeLines(data, keys), 3));
  seamOverlay = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xff3030, depthTest: false }));
  seamOverlay.renderOrder = 998;
  seamOverlay.userData.generated = true;
  mesh.add(seamOverlay);
}
/** Draws the start of a seam path (after the first tap) as a yellow dot on the part. */
function showSeamDot() {
  seamDot?.removeFromParent();
  seamDot = null;
  if (!seamStart) return;
  const data = dataOf(seamStart.mesh.geometry);
  if (!data || seamStart.mesh !== meshOfChosen()) { seamStart = null; return; }
  const g = new THREE.BufferGeometry(), c = seamStart.corner * 3;
  g.setAttribute("position", new THREE.BufferAttribute(data.positions.slice(c, c + 3), 3));
  seamDot = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffe040, size: 10, sizeAttenuation: false, depthTest: false }));
  seamDot.renderOrder = 999;
  seamDot.userData.generated = true;
  seamStart.mesh.add(seamDot);
}
/** The "seam path" button: taps on the part pick the start and then the end of a seam (the shortest way along the edges). */
$("seamPathBtn").onclick = () => {
  seaming = !seaming;
  $("seamPathBtn").classList.toggle("on", seaming);
  $("seamPathBtn").setAttribute("aria-pressed", String(seaming));
  seamStart = null;
  if (seaming && picking) $("pickFaces").click();
  if (seaming && painting) $("paint").click();
  if (seaming && edging) $("bevelEdges").click();
  showSeams();
  if (seaming) msg(T("seamPathStart", "Tap the start point on the part"));
};
/** A tap on the part while in seam-path mode: the first tap picks the start, the second adds the seam up to it. */
function tapSeamAt(mesh, hit) {
  const data = mesh === meshOfChosen() ? dataOf(mesh.geometry) : null;
  if (!data) return msg(T("seamNeed", "Choose a part with a shape"), true);
  const r = tapSeamPath(data, seamStart?.mesh === mesh ? seamStart.corner : null, mesh.worldToLocal(hit.point.clone()).toArray());
  if (r.first !== undefined) { seamStart = { mesh, corner: r.first }; showSeams(); return msg(T("seamPathEnd", "Now tap the end point")); }
  if (r.error) return msg(r.error === "same" ? T("seamPathSame", "Tap a different point") : T("seamPathNone", "No edge path joins the two points"), true);
  const keys = seamsOf(mesh), before = keys.size;
  for (const k of r.keys) keys.add(k);
  setSeams(mesh, keys);
  seamStart = null;
  showSeams();
  const added = keys.size - before;
  msg(he ? HE.seamPathDone(added) : `${added} edges added to the seam`);
}
/** Changes the chosen part's seams: `how` is "add" or "remove" for the tapped edges, "angle" for all bends, "clear" for none. */
function editSeams(how) {
  const mesh = meshOfChosen(), data = mesh && !isGenerated(mesh) ? dataOf(mesh.geometry) : null;
  if (!data) return msg(T("seamNeed", "Choose a part with a shape"), true);
  const keys = seamsOf(mesh);
  if (how === "clear") keys.clear();
  else if (how === "angle") for (const k of seamsByAngle(data, Number($("pickAngle").value))) keys.add(k);
  else {
    if (edgePick?.mesh !== mesh || !edgePick.keys.size) { if (!edging) $("bevelEdges").click(); return msg(T("seamNone", "No edges chosen yet: tap edges of the part first")); }
    for (const k of edgePick.keys) { if (how === "add") keys.add(k); else keys.delete(k); }
    edgePick = null; showEdges();
  }
  setSeams(mesh, keys);
  showSeams();
}
$("seamMark").onclick = () => editSeams("add");
$("seamUnmark").onclick = () => editSeams("remove");
$("seamAuto").onclick = () => editSeams("angle");
$("seamClear").onclick = () => editSeams("clear");
/** Puts a new geometry on the chosen part the way the UV row does: a copy of the part, so one Undo brings the old one back. */
function replaceGeometry(a, next, seams) {
  remember();
  const out = new THREE.Mesh(next, a.material);
  out.name = a.name;
  out.position.copy(a.position); out.quaternion.copy(a.quaternion); out.scale.copy(a.scale); out.visible = a.visible;
  out.castShadow = a.castShadow; out.receiveShadow = a.receiveShadow;
  out.userData = { ...a.userData };
  delete out.userData.seams;
  if (seams?.size) setSeams(out, seams);
  for (const child of [...a.children]) if (!child.userData.generated) out.add(child);
  a.parent.add(out);
  a.removeFromParent();
  edgePick = null;
  if (edging) $("bevelEdges").click(); else showEdges();
  rebuild();
  choose(out);
  stats();
  $("uvBox").hidden = false;
  showUv();
  return out;
}
/** The chosen part's reason it cannot be unwrapped or relaxed, as a message, or null when it can. */
function uvRefusal(a) {
  if (!a || !a.parent || isGenerated(a)) return T("seamNeed", "Choose a part with a shape");
  const g = a.geometry;
  if (g.getAttribute("skinIndex")) return T("uvSkin", "This part has bones; project UVs before adding bones");
  if (Object.keys(g.morphAttributes ?? {}).length) return T("uvMorph", "This part has morph shapes; its UVs cannot be projected");
  if (g.groups.length > 1) return T("unwrapMat", "This part has several materials; unwrap it before splitting materials");
  return null;
}
/** Unwraps the chosen part along its seams (a closed piece with none is opened by itself) and packs the islands. One undo step. */
function unwrapChosen() {
  const a = meshOfChosen(), why = uvRefusal(a);
  if (why) return msg(why, true);
  const data = dataOf(a.geometry);
  try {
    const r = unwrapBySeams({ positions: data.positions, index: data.index }, seamsOf(a));
    replaceGeometry(a, remappedGeometry(a.geometry, r), new Set(r.seams));
    const st = r.stretch.mean.toFixed(2);
    msg(he ? HE.unwrapDone(r.islands, st, r.cut) : `Unwrapped into ${r.islands} island${r.islands === 1 ? "" : "s"}${r.cut ? ` (${r.cut} edges opened by itself)` : ""} · stretch ${st} (1 = none)`);
  } catch (e) {
    msg(e instanceof UvError && e.code === "big" ? T("uvBig", "Too many triangles to project") : T("unwrapBad", "This part cannot be unwrapped"), true);
  }
}
/** Relaxes the chosen part's UVs (borders held, nothing turned over). One undo step; says so when the layout is already even. */
function relaxChosen(iterations) {
  const a = meshOfChosen(), why = uvRefusal(a);
  if (why) return msg(why, true);
  const g = a.geometry, uv = g.getAttribute("uv"), data = dataOf(g);
  if (!uv || uv.isInterleavedBufferAttribute || uv.itemSize !== 2) return msg(T("relaxNone", "This part has no UVs to relax; unwrap it first"), true);
  try {
    const r = relaxUV({ positions: data.positions, index: data.index, uv: uv.array.slice(0, uv.count * 2) }, { iterations });
    if (!r.improved) return msg(T("relaxSame", "The layout is already even"));
    const next = g.clone();
    next.setAttribute("uv", new THREE.BufferAttribute(r.uv, 2));
    next.deleteAttribute("tangent");
    replaceGeometry(a, next, seamsOf(a));
    msg(he ? HE.relaxDone(r.before.mean.toFixed(2), r.after.mean.toFixed(2)) : `Relaxed the UVs · stretch ${r.before.mean.toFixed(2)} to ${r.after.mean.toFixed(2)}`);
  } catch { msg(T("unwrapBad", "This part cannot be unwrapped"), true); }
}
$("unwrapGo").onclick = () => unwrapChosen();
$("relaxGo").onclick = () => relaxChosen(Math.min(500, Math.max(1, Math.round(Number($("relaxN").value)) || 40)));
seamUiReady = true;

/** Split by meaning with P3-SAM on the computer: the mesh goes in world space, each triangle's part comes back. */
async function splitByMeaning(mesh) {
  const st = await kesher.call("model.parts.status").catch(() => null);
  if (!st?.installed) {
    if (st?.phase === "installing") return msg(T("partsInstalling", "The parts engine is still downloading; try again when it is done."));
    if (await kesher.call("model.parts.setup").catch((e) => msg(e.message, true))) watchSetup();
    return;
  }
  busy(T("partsWorking", "Splitting by meaning on your computer… (P3-SAM, can take a minute)"));
  try {
    // One mesh, as it sits in the world, so the centres that come back are in the same place as ours.
    const g = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    const tmp = new THREE.Mesh(g, new THREE.MeshStandardMaterial());
    const out = await new GLTFExporter().parseAsync(tmp, { binary: true });
    const data = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(new Blob([out])); });
    $("busyStop").hidden = false;
    const faces = await kesher.call("model.parts.segment", { data }).finally(() => ($("busyStop").hidden = true));
    // Each of our triangles takes the part of the nearest centre that came back (a grid makes it quick).
    const cell = new THREE.Box3().setFromObject(tmp).getSize(new THREE.Vector3()).length() / 64 || 1;
    const grid = new Map();
    const k = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
    for (const f of faces) { const key = k(f[0], f[1], f[2]); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(f); }
    const pos = g.attributes.position, idx = g.index, n = idx ? idx.count : pos.count;
    const byPart = new Map();
    const v = new THREE.Vector3();
    for (let t = 0; t + 2 < n; t += 3) {
      let cx = 0, cy = 0, cz = 0;
      for (let j = 0; j < 3; j++) { const q = idx ? idx.getX(t + j) : t + j; v.fromBufferAttribute(pos, q); cx += v.x / 3; cy += v.y / 3; cz += v.z / 3; }
      let best = -1, bd = Infinity;
      const [gx, gy, gz] = [Math.floor(cx / cell), Math.floor(cy / cell), Math.floor(cz / cell)];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const f of grid.get(`${gx + dx},${gy + dy},${gz + dz}`) ?? []) {
        const d = (f[0] - cx) ** 2 + (f[1] - cy) ** 2 + (f[2] - cz) ** 2;
        if (d < bd) { bd = d; best = f[3]; }
      }
      if (!byPart.has(best)) byPart.set(best, []);
      byPart.get(best).push(t);
    }
    const groups = [...byPart.entries()].sort((a, b) => a[0] - b[0]).map(([, tris]) => ({ tris, mat: matOf(mesh) }));
    if (groups.length < 2) return msg(T("splitNone", "This part is one piece already"));
    separateInto(mesh, groups);
  } catch (e) { msg(e.message, true); } finally { busy(""); }
}
/** While the parts engine downloads, its progress in the status line, and "ready" when it is. */
function watchSetup() {
  const tick = async () => {
    const st = await kesher.call("model.parts.status").catch(() => null);
    if (st?.installed && !st.phase) return msg(T("partsReady", "The parts engine is ready: choose a part and 'By meaning (AI)' again."));
    if (st?.phase === "error") return msg(`${T("partsFailed", "Setting up the parts engine stopped")}: ${st.message ?? ""}`, true);
    msg(`${T("partsInstalling2", "Downloading the parts engine…")} ${st?.log?.at(-1)?.slice(0, 80) ?? ""}`);
    setTimeout(tick, 4000);
  };
  tick();
}
// ---------- the part's task bar: words → the editor's own tools ----------
/** The words' plan, from the chat model, else from simple rules (colour words, shiny / matte, split, wood…). */
async function planOf(words) {
  const ask = [
    { role: "system", content: 'You turn a request about one part of a 3D model into JSON only, no other text: {"color":"#rrggbb" or null,"roughness":0..1 or null,"metalness":0..1 or null,"texture":"a short English description of a seamless material texture" or null,"split":"meaning"|"loose"|null,"hide":true|false,"duplicate":true|false,"bevel":{"width":0.2..25 (percent of the part size),"segments":1..8} or null}. Bevel/chamfer/round the edges: bevel with width 3 and segments 2 (chamfer: 1; smooth round: 3-4). Shiny/glossy: roughness 0.15; matte: 0.9; metal/chrome/gold: metalness 1. A material (wood, marble, fabric, rust…) is a texture. The request may be in Hebrew.' },
    { role: "user", content: words },
  ];
  try {
    const text = await kesher.call("chat", { messages: ask, temperature: 0 });
    const j = JSON.parse(String(text).replace(/^[^{]*/, "").replace(/[^}]*$/, ""));
    if (j && typeof j === "object") {
      const ow = originFromWords(words); // the model's plan has no origin field: the words are read here
      if (ow && !j.origin) j.origin = ow;
      const uw = uvFromWords(words); // likewise for UVs: the words are read here
      if (uw && !j.uv) j.uv = uw;
      const cw = cleanFromWords(words); // and clean-up
      if (cw && !j.clean) j.clean = cw;
      const lw = lodFromWords(words);
      if (lw && !j.lod) j.lod = lw.ratio;
      const kw = collisionFromWords(words);
      if (kw && !j.collision) j.collision = kw;
      return j;
    }
  } catch { /* no chat model, or it did not answer JSON: the rules below */ }
  const w = words.toLowerCase();
  const plan = {};
  const COLOURS = { red: "#c0392b", אדום: "#c0392b", blue: "#2e6fd8", כחול: "#2e6fd8", green: "#2e9e57", ירוק: "#2e9e57", yellow: "#f1c40f", צהוב: "#f1c40f", black: "#111111", שחור: "#111111", white: "#f4f4f4", לבן: "#f4f4f4", orange: "#e67e22", כתום: "#e67e22", purple: "#8e44ad", סגול: "#8e44ad", pink: "#e98aa9", ורוד: "#e98aa9", grey: "#888888", gray: "#888888", אפור: "#888888", gold: "#d4af37", זהב: "#d4af37" };
  for (const [k, v] of Object.entries(COLOURS)) if (/^[a-z]+$/.test(k) ? new RegExp(`\\b${k}\\b`).test(w) : w.includes(k)) plan.color = v; // whole English words only: "reduce" is not red
  if (/shiny|glossy|מבריק|polish/.test(w)) plan.roughness = 0.15;
  if (/matte|מט( |$)|rough|מחוספס/.test(w)) plan.roughness = 0.9;
  if (/metal|chrome|gold|מתכת|כרום|זהב/.test(w)) plan.metalness = 1;
  if (/split|פצל|חלק(ים)?/.test(w)) plan.split = "meaning";
  if (/hide|הסתר/.test(w)) plan.hide = true;
  if (/duplicate|copy|שכפל/.test(w)) plan.duplicate = true;
  const bw = bevelFromWords(words);
  if (bw) plan.bevel = bw;
  const ow = originFromWords(words);
  if (ow) plan.origin = ow;
  const uw = uvFromWords(words);
  if (uw) plan.uv = uw;
  const cw = cleanFromWords(words);
  if (cw) plan.clean = cw;
  const lw = lodFromWords(words);
  if (lw) plan.lod = lw.ratio;
  const kw = collisionFromWords(words);
  if (kw) plan.collision = kw;
  if (!Object.keys(plan).length) plan.texture = words;
  return plan;
}
$("taskbar").onsubmit = async (e) => {
  e.preventDefault();
  const words = $("taskIn").value.trim();
  if (!words || !chosen) return;
  busy(T("taskThinking", "Working out what to do…"));
  let plan;
  try { plan = await planOf(words); } finally { busy(""); }
  const did = [];
  if (plan.color || typeof plan.roughness === "number" || typeof plan.metalness === "number") {
    remember();
    chosen.traverse((o) => {
      if (!o.isMesh) return;
      const m = matOf(o);
      if (plan.color && /^#[0-9a-f]{6}$/i.test(plan.color)) { m.color?.set(plan.color); if (m.map) m.map = null; }
      if (typeof plan.roughness === "number" && "roughness" in m) m.roughness = Math.min(1, Math.max(0, plan.roughness));
      if (typeof plan.metalness === "number" && "metalness" in m) m.metalness = Math.min(1, Math.max(0, plan.metalness));
      m.needsUpdate = true;
    });
    did.push(T("tColour", "the look"));
    choose(chosen);
  }
  if (plan.texture) { $("texKind").value = "map"; $("texPrompt").value = String(plan.texture).slice(0, 200); $("texAi").click(); did.push(T("tTexture", "a texture")); }
  if (plan.hide) { $("hidePart").click(); did.push(T("tHide", "hidden")); }
  if (plan.duplicate) { duplicate(); did.push(T("tDup", "a copy")); }
  if (plan.split === "meaning" || plan.split === "loose") { splitChosen(plan.split === "meaning" ? "ai" : "loose"); did.push(T("tSplit", "split")); }
  const om = cleanMode(plan.origin);
  if (om) { originChosen(om); did.push(T("tOrigin", "origin moved")); }
  const bp = cleanBevelPlan(plan.bevel);
  if (bp) { bevelChosen(bp); did.push(T("tBevel", "bevelled edges")); }
  const up = cleanUvPlan(plan.uv);
  if (up) { uvChosen(up); did.push(T("tUv", "UVs projected")); }
  if (["clean", "recalc", "flip"].includes(plan.clean)) { cleanChosen(plan.clean); did.push(T("tClean", "cleaned")); }
  if (plan.collision && typeof plan.collision === "object") { collisionChosen(plan.collision.shape, plan.collision.engine); did.push(T("tCol", "collision added")); }
  if (plan.lod > 0 && plan.lod < 1) { await reduceChosen(plan.lod); did.push(T("tLod", "triangles reduced")); }
  msg(did.length ? `${T("tDone", "Done")}: ${did.join(", ")}` : T("tNone", "Not sure what to do; try a colour, a material or \"split it\""), !did.length);
  if (did.length) $("taskIn").value = "";
};
$("split").onchange = () => { const how = $("split").value; $("split").value = ""; if (how) splitChosen(how); };

// ---------- choose by click: the faces linked under the click, until the surface turns (Blender's Select Linked) ----------
let picking = false;
let picked = null; // { mesh, tris: Set of triangle starts }
let pickOverlay = null;
/** Each triangle's neighbours across a shared edge (by position, so UV seams still join). */
function neighbours(geo) {
  if (geo.userData.nb) return geo.userData.nb;
  const pos = geo.attributes.position, idx = geo.index, n = idx ? idx.count : pos.count;
  const key = (k) => `${pos.getX(k).toFixed(5)},${pos.getY(k).toFixed(5)},${pos.getZ(k).toFixed(5)}`;
  const vid = (i) => key(idx ? idx.getX(i) : i);
  const edges = new Map(), nb = new Map(), normal = new Map();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const at = (i, v) => { const k = idx ? idx.getX(i) : i; return v.set(pos.getX(k), pos.getY(k), pos.getZ(k)); };
  for (let t = 0; t + 2 < n; t += 3) {
    normal.set(t, new THREE.Triangle(at(t, a), at(t + 1, b), at(t + 2, c)).getNormal(new THREE.Vector3()));
    nb.set(t, []);
    const v = [vid(t), vid(t + 1), vid(t + 2)];
    for (const [x, y] of [[v[0], v[1]], [v[1], v[2]], [v[2], v[0]]]) {
      const e = x < y ? `${x}|${y}` : `${y}|${x}`;
      if (!edges.has(e)) edges.set(e, []);
      edges.get(e).push(t);
    }
  }
  for (const ts of edges.values()) for (const t of ts) for (const u of ts) if (t !== u) nb.get(t).push(u);
  geo.userData.nb = { nb, normal };
  return geo.userData.nb;
}
function pickAt(mesh, faceIndex, add) {
  const { nb, normal } = neighbours(mesh.geometry);
  const start = faceIndex * 3, limit = Math.cos(THREE.MathUtils.degToRad(Number($("pickAngle").value)));
  const set = add && picked?.mesh === mesh ? picked.tris : new Set();
  const queue = [start];
  set.add(start);
  while (queue.length) {
    const t = queue.pop();
    for (const u of nb.get(t) ?? []) if (!set.has(u) && normal.get(t).dot(normal.get(u)) >= limit) { set.add(u); queue.push(u); }
  }
  picked = { mesh, tris: set };
  showPicked();
}
function showPicked() {
  pickOverlay?.removeFromParent();
  pickOverlay = null;
  $("pickRow").hidden = !picked;
  if (!picked) return;
  pickOverlay = new THREE.Mesh(subGeometry(picked.mesh.geometry, [...picked.tris]), new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.55, depthTest: false }));
  pickOverlay.userData.generated = true;
  picked.mesh.add(pickOverlay);
  $("pickInfo").textContent = he ? HE.picked(picked.tris.size) : `${picked.tris.size} triangles chosen`;
}
$("pickFaces").onclick = () => {
  picking = !picking;
  $("pickFaces").classList.toggle("on", picking);
  if (picking && painting) $("paint").click();
  if (picking && seaming) $("seamPathBtn").click();
  if (picking) msg(T("pickHint", "Click the model: the choice spreads until a sharp corner. Shift adds.")); else { picked = null; showPicked(); }
};
/** The chosen faces become a part of their own (Blender's Separate → Selection), the rest stays. */
$("separate").onclick = () => {
  if (!picked) return;
  const { mesh, tris } = picked;
  const all = [];
  const n = mesh.geometry.index ? mesh.geometry.index.count : mesh.geometry.attributes.position.count;
  for (let t = 0; t + 2 < n; t += 3) all.push(t);
  const rest = all.filter((t) => !tris.has(t));
  if (!rest.length) return msg(T("splitNone", "This part is one piece already"));
  remember();
  picked = null; showPicked();
  const part = new THREE.Mesh(subGeometry(mesh.geometry, [...tris]), [].concat(mesh.material)[0].clone());
  part.name = `${label(mesh)} · ${T("piece", "piece")}`;
  part.position.copy(mesh.position); part.quaternion.copy(mesh.quaternion); part.scale.copy(mesh.scale);
  const keep = new THREE.Mesh(subGeometry(mesh.geometry, rest), [].concat(mesh.material)[0]);
  keep.name = label(mesh);
  keep.position.copy(mesh.position); keep.quaternion.copy(mesh.quaternion); keep.scale.copy(mesh.scale);
  const parent = mesh.parent;
  parent.add(keep, part);
  mesh.removeFromParent();
  rebuild(); choose(part); stats();
  msg(T("separated", "The choice became a part of its own"));
};

// ---------- duplicate and delete ----------
function duplicate() {
  if (!chosen || chosen === model) return;
  remember();
  const copy = chosen.clone();
  copy.traverse((o) => { if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone(); });
  copy.name = `${label(chosen)} ⧉`;
  chosen.parent.add(copy);
  rebuild();
  choose(copy);
  stats();
}
function remove() {
  if (!chosen || chosen === model) return;
  remember();
  chosen.removeFromParent();
  choose(null);
  rebuild();
  stats();
}
// ---------- rig: a part's parent (children follow the parent's move, turn and scale; keys are in the parent's space) ----------
/** The scene's parent links as rig.js wants them: part id -> parent id (top-level parts have none). */
function rigLinks() {
  const links = new Map();
  model?.traverse((o) => { if (o !== model && !o.userData.generated && o.parent && o.parent !== model && !o.parent.userData.generated) links.set(o.uuid, o.parent.uuid); });
  return links;
}
/** The "Parent" menu: top level, or any part the chosen one may go under (not itself, not what hangs below it). */
function showParent() {
  const sel = $("partParent");
  const opt = (text, value) => Object.assign(document.createElement("option"), { textContent: text, value });
  sel.replaceChildren(opt(T("parentNone", "— none (top level) —"), ""));
  sel.disabled = !chosen || chosen === model || !!chosen.userData.locked || !!chosen.userData.readOnly || guestRole;
  if (sel.disabled) return;
  const links = rigLinks(), all = [];
  model.traverse((o) => { if (o !== model && !o.userData.generated) all.push(o); });
  const ok = new Set(parentOptions(links, all.map((o) => o.uuid), chosen.uuid));
  for (const o of all) if (ok.has(o.uuid)) sel.add(opt(`${"· ".repeat(depthOf(links, o.uuid))}${label(o)}`, o.uuid));
  sel.value = chosen.parent && chosen.parent !== model ? chosen.parent.uuid : "";
}
/** Put `o` under `to` (null = top level) keeping where it stands in the world; one undo step. Its keys stay as numbers in the new parent's space. */
function setPartParent(o, to) {
  if (!o || o === model || !canParent(rigLinks(), o.uuid, to?.uuid ?? null)) return showParent();
  restoreRest(); // a preview pose must not be frozen into the new place
  remember();
  // Where the old and the new parent stand (in the model's frame), so the keys can be put in the new parent's space.
  const frame = (p) => { const inv = new THREE.Matrix4().copy(model.matrixWorld).invert(), m = new THREE.Matrix4().multiplyMatrices(inv, (p ?? model).matrixWorld), P = new THREE.Vector3(), Q = new THREE.Quaternion(), S = new THREE.Vector3(); m.decompose(P, Q, S); return { p: P.toArray(), q: Q.toArray(), s: S.toArray() }; };
  model.updateMatrixWorld(true);
  const was = frame(o.parent), will = frame(to);
  (to ?? model).attach(o);
  if (o.userData.anim?.length) o.userData.anim = reexpressKeys(restoreKeys(o.userData.anim), was, will);
  if (to) folded.delete(to.uuid);
  rebuild();
  choose(o);
  if (o.userData.anim?.length) msg(T("parentKeys", "Its keys were moved to the new parent, the motion looks the same."));
}
$("partParent").onchange = () => { const id = $("partParent").value; let to = null; if (id) model.traverse((o) => { if (o.uuid === id) to = o; }); setPartParent(chosen, to); };
// ---------- bones and skinning basics (skin.js): a list of bones in the model's frame, and weights written on a mesh ----------
// The bones are saved in the GLB (the model node's extras, plus a real skin: joints, inverse bind matrices, skeleton) and come
// back when it is opened; each action below (add, skin, rename, resize, delete, clear) is one undo step.
let bones = [], boneAt = -1;
const cloneBones = () => JSON.parse(JSON.stringify(bones));
/** The bones from a saved list (cleaned) and which one is chosen; redraws the list. */
function setBones(list, at = boneAt) {
  bones = cleanBones(list);
  boneAt = at >= 0 && at < bones.length ? at : -1;
  boneUpdate();
}
/** The list of bones as buttons (tap one to edit it), the chosen bone's name and radius boxes, and the count. */
function boneUpdate() {
  $("boneClear").hidden = !bones.length;
  $("boneMirror").hidden = !bones.length;
  $("boneList").hidden = !bones.length;
  $("boneList").replaceChildren(...bones.map((b, i) => {
    const el = document.createElement("button");
    el.textContent = b.id; el.className = i === boneAt ? "on" : ""; el.title = b.id;
    el.style.cssText = "max-width:100%;overflow-wrap:anywhere";
    el.setAttribute("aria-pressed", String(i === boneAt));
    el.onclick = () => { boneAt = i === boneAt ? -1 : i; boneUpdate(); showTime(); };
    return el;
  }));
  $("boneEdit").hidden = boneAt < 0;
  $("boneTree").hidden = boneAt < 0;
  fillBoneTree();
  drawBones();
  if (boneAt >= 0) { $("boneName").value = bones[boneAt].id; $("boneRadius").value = String(+bones[boneAt].radius.toFixed(4)); }
  $("boneInfo").textContent = bones.length ? (he ? HE.boneAdded(bones.length) : `${bones.length} bones`) : "";
}
/** Sets the whole bone list as one undo step. */
function changeBones(next, at = boneAt) { remember(); setBones(next, at); }
/** The bones saved in a loaded file: returns them, turns the skinned meshes this editor wrote back into plain meshes (their skin attributes stay) and removes the joint nodes. */
function adoptBones(root) {
  let list = [];
  const joints = [], skinned = [];
  root.traverse((o) => {
    if (o.userData.kesherBones) { list = o.userData.kesherBones; delete o.userData.kesherBones; }
    if (o.userData.kesherBone) joints.push(o);
    if (o.isSkinnedMesh && o.userData.kesherSkin) skinned.push(o);
  });
  for (const s of skinned) {
    const m = new THREE.Mesh(s.geometry, s.material), parent = s.parent;
    m.name = s.name; m.userData = { ...s.userData }; delete m.userData.kesherSkin;
    m.position.copy(s.position); m.quaternion.copy(s.quaternion); m.scale.copy(s.scale);
    for (const c of s.children.filter((c) => !c.userData.kesherBone && !c.isBone)) m.add(c);
    parent.children.splice(parent.children.indexOf(s), 1, m); // in the same place in its parent
    m.parent = parent; s.parent = null;
  }
  joints.forEach((j) => j.removeFromParent());
  return list;
}
/** Before the export: puts the bones in the model node's extras and marks each skinned mesh with its matrix in the model's frame (for addSkinToGlb). Returns the marked meshes. */
function markSkin() {
  const marked = [];
  if (!bones.length) return marked;
  model.userData.kesherBones = cloneBones();
  model.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
  model.traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || !o.geometry.getAttribute("skinIndex") || !o.geometry.getAttribute("skinWeight")) return;
    o.userData.kesherSkin = { m: new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld).toArray() };
    marked.push(o);
  });
  return marked;
}
/** After the export: takes the marks off again, so they never show up as part of the scene. */
function unmarkSkin(marked) { marked.forEach((o) => delete o.userData.kesherSkin); delete model.userData.kesherBones; }
/** Adds a bone along the chosen part's height (bottom to top centre of its box), thick as a quarter of its width (one undo step). */
$("boneAdd").onclick = () => {
  if (!chosen || chosen === model) return msg(T("boneNone", "Choose a part, then add a bone"));
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(chosen), inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
  box.applyMatrix4(inv);
  const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
  let n = bones.length + 1;
  while (bones.some((b) => b.id === `bone ${n}`)) n++;
  const next = cleanBones([...bones, { id: `bone ${n}`, head: [c.x, box.min.y, c.z], tail: [c.x, box.max.y, c.z], radius: Math.max(1e-3, Math.min(s.x, s.z) / 4), falloff: 1 }]);
  if (next.length === bones.length) return msg(T("boneMax", "That is the most bones in one rig"), true);
  changeBones(next, next.length - 1);
};
// ---- bones drawn in the view (lines and joints), a drag gizmo for their place, and the hierarchy (parent bones) ----
/** The bones as drawn in the view: a line per bone (head to tail), a dot at each head, a faint link from a parent's tail to the child's head. It follows the model's matrix. */
const boneViz = new THREE.Group();
boneViz.userData.generated = true; boneViz.matrixAutoUpdate = false; boneViz.renderOrder = 998;
boneViz.updateMatrixWorld = function (force) { if (model) this.matrix.copy(model.matrixWorld); this.matrixWorldNeedsUpdate = true; THREE.Object3D.prototype.updateMatrixWorld.call(this, force); };
const boneLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true }));
const boneDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ vertexColors: true, size: 9, sizeAttenuation: false, depthTest: false, transparent: true }));
/** The bone gizmo's handle: sits at the grabbed point of the chosen bone (model frame) and is what the drag moves. */
const boneHandle = new THREE.Object3D();
for (const o of [boneLines, boneDots]) { o.renderOrder = 999; o.frustumCulled = false; o.userData.generated = true; }
boneViz.add(boneLines, boneDots, boneHandle);
scene.add(boneViz);
const boneGizmo = new TransformControls(camera, renderer.domElement);
boneGizmo.setMode("translate"); boneGizmo.setSize(0.75);
scene.add(boneGizmo.getHelper());
/** What a drag of the bone gizmo moves: the whole bone (and everything below it), only its head, or only its tail. */
const boneGrab = () => $("boneGrab").value || "whole";
/** The grabbed point of bone `i` (model frame). */
const grabPoint = (b) => (boneGrab() === "tail" ? b.tail : b.head);
/** Redraws the lines and dots from `bones` (the chosen bone is orange), and puts the handle on the chosen bone. */
function drawBones() {
  const lines = [], colours = [], dots = [], dotColours = [], on = [1, 0.63, 0.25], off = [0.45, 0.78, 1], link = [0.5, 0.5, 0.6];
  bones.forEach((b, i) => {
    const c = i === boneAt ? on : off, p = b.parent ? bones.find((x) => x.id === b.parent) : null;
    lines.push(...b.head, ...b.tail); colours.push(...c, ...c);
    dots.push(...b.head); dotColours.push(...c);
    if (p) { lines.push(...p.tail, ...b.head); colours.push(...link, ...link); }
  });
  for (const [o, pos, col] of [[boneLines, lines, colours], [boneDots, dots, dotColours]]) {
    o.geometry.dispose();
    o.geometry = new THREE.BufferGeometry();
    o.geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    o.geometry.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  }
  if (boneAt >= 0 && !boneGizmo.dragging) boneHandle.position.fromArray(grabPoint(bones[boneAt]));
  syncBoneGizmo();
}
/** The bone gizmo shows on the chosen bone (perspective view, not for guests); the part gizmo gives way to it. */
function syncBoneGizmo() {
  const on = boneAt >= 0 && !quad && !guestRole;
  if (on) boneGizmo.attach(boneHandle); else boneGizmo.detach();
  boneGizmo.enabled = on; boneGizmo.getHelper().visible = on;
  gizmo.enabled = !quad && !on && !heldByOther(engineIdOf(chosen)); gizmo.getHelper().visible = !quad && !on && !!gizmo.object;
}
/** Fills the parent and grab choosers for the chosen bone (a bone cannot take itself or anything below it as parent). */
function fillBoneTree() {
  if (boneAt < 0) return;
  const below = new Set(boneBranch(bones, boneAt).map((k) => bones[k].id)), pick = $("boneParent"), grab = $("boneGrab"), mine = grab.value || "whole";
  pick.replaceChildren(...[["", T("boneNoParent", "No parent")], ...bones.filter((b) => !below.has(b.id)).map((b) => [b.id, b.id])].map(([v, t]) => { const o = document.createElement("option"); o.value = v; o.textContent = t; return o; }));
  pick.value = bones[boneAt].parent ?? "";
  grab.replaceChildren(...[["whole", T("boneGrabWhole", "Whole bone")], ["head", T("boneGrabHead", "Bone head")], ["tail", T("boneGrabTail", "Bone tail")]].map(([v, t]) => { const o = document.createElement("option"); o.value = v; o.textContent = t; return o; }));
  grab.value = mine;
}
/** The bone under a pointer (within about 14 px of its line), or -1; the nearest wins, the chosen bone's own gizmo is left alone. */
function pickBone(e) {
  if (!bones.length || quad || !model) return -1;
  const r = renderer.domElement.getBoundingClientRect(), a = new THREE.Vector3(), b = new THREE.Vector3();
  const px = (v) => { v.applyMatrix4(model.matrixWorld).project(camera); return [(v.x + 1) / 2 * r.width, (1 - v.y) / 2 * r.height, v.z]; };
  let best = -1, bestD = 14;
  bones.forEach((bone, i) => {
    const p = px(a.fromArray(bone.head)), q = px(b.fromArray(bone.tail));
    if (p[2] > 1 && q[2] > 1) return; // behind the camera
    const dx = q[0] - p[0], dy = q[1] - p[1], len2 = dx * dx + dy * dy, x = e.clientX - r.left, y = e.clientY - r.top;
    const t = len2 ? Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / len2)) : 0, d = Math.hypot(x - p[0] - dx * t, y - p[1] - dy * t);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}
let boneDrag = null;
boneGizmo.addEventListener("dragging-changed", (e) => {
  controls.enabled = !e.value;
  if (e.value) { remember(); boneDrag = { last: boneHandle.position.clone() }; } else { boneDrag = null; boneUpdate(); }
});
boneGizmo.addEventListener("objectChange", () => {
  if (!boneDrag || boneAt < 0) return;
  const d = boneHandle.position.clone().sub(boneDrag.last).toArray();
  boneDrag.last.copy(boneHandle.position);
  const move = (v) => v.map((x, k) => x + d[k]), mode = boneGrab(), moved = new Set(mode === "whole" ? boneBranch(bones, boneAt) : [boneAt]);
  bones = bones.map((b, i) => (!moved.has(i) ? b : { ...b, ...(mode !== "tail" ? { head: move(b.head) } : {}), ...(mode !== "head" ? { tail: move(b.tail) } : {}) }));
  drawBones();
});
$("boneGrab").onchange = () => { drawBones(); };
/** Sets the chosen bone's parent (one undo step); a loop is refused. */
$("boneParent").onchange = () => {
  if (boneAt < 0) return;
  const next = setBoneParent(bones, boneAt, $("boneParent").value);
  if (!next) { msg(T("boneLoop", "A bone cannot be its own parent"), true); return boneUpdate(); }
  changeBones(next);
};
/** A child bone: starts at the chosen bone's tail and goes on the same way for the same length (one undo step). */
$("boneChild").onclick = () => {
  if (boneAt < 0) return msg(T("boneNeedBone", "Choose a bone first"));
  const p = bones[boneAt];
  let n = bones.length + 1;
  while (bones.some((b) => b.id === `bone ${n}`)) n++;
  const next = cleanBones([...bones, { id: `bone ${n}`, parent: p.id, head: p.tail, tail: p.tail.map((v, k) => v + (p.tail[k] - p.head[k])), radius: p.radius, falloff: p.falloff }]);
  if (next.length === bones.length) return msg(T("boneMax", "That is the most bones in one rig"), true);
  changeBones(next, next.length - 1);
};
/** Mirrors the bones across the model's middle plane (x = 0; Blender's Symmetrize): left/right names are swapped, one undo step. */
$("boneMirror").onclick = () => {
  const r = mirrorBones(bones, 0, 0);
  if (!r.added) return msg(he ? HE.boneMirrorNone : "Nothing to mirror: the bones are on the middle or already mirrored");
  changeBones(r.bones, bones.length);
  msg(he ? HE.boneMirrored(r.added) : `Added ${r.added} mirrored bones`);
};
/** Every plain mesh that carries a skin (the ones this editor skinned), with its geometry. */
function skinnedMeshes() { const out = []; model?.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && o.geometry.getAttribute("skinIndex") && o.geometry.getAttribute("skinWeight")) out.push(o); }); return out; }
/**
 * Takes bone `i` out of every skin: its pull is dropped, the bones after it move down one place and each vertex's weights
 * are added up to 1 again (a vertex left with no bone goes to bone 0). New attributes, so the old ones stay for undo.
 */
function dropBoneFromSkins(i) {
  for (const o of skinnedMeshes()) {
    const g = o.geometry, ji = g.getAttribute("skinIndex"), wi = g.getAttribute("skinWeight"), j = new Uint16Array(ji.array), w = new Float32Array(wi.array);
    for (let v = 0; v < ji.count; v++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        const at = v * 4 + k;
        if (j[at] === i && w[at] > 0) w[at] = 0;
        else if (j[at] > i) j[at]--;
        sum += w[at];
      }
      if (sum > 0) for (let k = 0; k < 4; k++) w[v * 4 + k] /= sum; else { j[v * 4] = 0; w[v * 4] = 1; }
    }
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(j, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(w, 4));
  }
}
/** Clearing the bones takes the skins off the meshes too (a skin with no bones is not a skin). */
function clearSkins() { for (const o of skinnedMeshes()) { o.geometry.deleteAttribute("skinIndex"); o.geometry.deleteAttribute("skinWeight"); } }
$("boneClear").onclick = () => { remember(); clearSkins(); setBones([], -1); msg(T("boneCleared", "Bones cleared")); };
$("boneDel").onclick = () => {
  if (boneAt < 0) return;
  remember(); // the skin and the bones are one undo step
  dropBoneFromSkins(boneAt);
  setBones(removeBoneKeepChildren(bones, boneAt), -1);
};
// ---- bone animation: a bone's keys are on the same timeline as the parts' (animation.js); turning is about its head ----
/** Meshes shown posed by the bones: mesh -> { rest (its own positions), model (the same in the model's frame), from (model -> mesh matrix) }. */
const bonePreview = new Map();
const PREVIEW_MAX = 30000; // vertices; a bigger skinned mesh is not shown posed live (the file still holds the animation)
/** Shows every skinned mesh posed by the bones' keys at time `t` (a preview only: restoreBonePreview brings the shape back). */
function poseBonesAt(t) {
  const poses = bonePoses(bones, t);
  if (!poses.some(Boolean)) return restoreBonePreview();
  model.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(model.matrixWorld).invert(), v = new THREE.Vector3();
  for (const o of skinnedMeshes()) {
    const g = o.geometry, pos = g.getAttribute("position");
    if (pos.count > PREVIEW_MAX) { if (!bonePreview.has(o)) msg(T("boneTall", "The shape is big for a live view; the animation is still saved in the file")); continue; }
    let c = bonePreview.get(o);
    if (!c) {
      const to = new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld), rest = new Float32Array(pos.array), model = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) { v.fromArray(rest, i * 3).applyMatrix4(to); v.toArray(model, i * 3); }
      c = { rest, model, from: to.clone().invert() };
      bonePreview.set(o, c);
    }
    const posed = poseSkin(c.model, g.getAttribute("skinIndex").array, g.getAttribute("skinWeight").array, bones, poses);
    for (let i = 0; i < pos.count; i++) { v.fromArray(posed, i * 3).applyMatrix4(c.from); pos.setXYZ(i, v.x, v.y, v.z); }
    pos.needsUpdate = true; g.computeBoundingSphere();
  }
}
/** Puts every previewed mesh back to its own shape (called before any edit, save or export, so a preview is never kept). */
function restoreBonePreview() {
  for (const [o, c] of bonePreview) { const pos = o.geometry.getAttribute("position"); pos.array.set(c.rest); pos.needsUpdate = true; o.geometry.computeBoundingSphere(); }
  bonePreview.clear();
}
const POSE_INPUTS = ["bpRx", "bpRy", "bpRz", "bpPx", "bpPy", "bpPz"];
/** The pose typed in the bone's boxes: turn in degrees, then move (scale is not used by bones). */
const bonePoseInputs = () => { const n = POSE_INPUTS.map((id) => Number($(id).value) || 0); return { r: n.slice(0, 3), p: n.slice(3), s: [1, 1, 1] }; };
/** The bone's row on the timeline: its name, and the pose it has at the playhead (typing a number sets a key there). */
function showBonePose() {
  $("animBone").hidden = boneAt < 0;
  if (boneAt < 0) return;
  $("animBoneName").textContent = `${T("boneKeyOf", "Bone keys")}: ${bones[boneAt].id}`;
  const k = sampleKeys(restoreKeys(bones[boneAt].anim), playT);
  POSE_INPUTS.forEach((id, i) => { if (document.activeElement !== $(id)) $(id).value = String(+(k ? [...k.r, ...k.p][i] : 0).toFixed(3)); });
}
POSE_INPUTS.forEach((id) => { $(id).onchange = () => { if (boneAt >= 0) setKeys(setKey(curKeys(), playT, bonePoseInputs())); }; });
/** Rename the chosen bone (names stay unique: they name the joints in the file). */
$("boneName").onchange = () => {
  const id = $("boneName").value.trim().slice(0, 60);
  if (boneAt < 0 || !id || id === bones[boneAt].id) return boneUpdate();
  if (bones.some((b) => b.id === id)) { msg(T("boneDupName", "A bone with this name exists"), true); return boneUpdate(); }
  const old = bones[boneAt].id; // children name their parent by id, so they follow the new name
  changeBones(bones.map((b, i) => (i === boneAt ? { ...b, id } : b.parent === old ? { ...b, parent: id } : b)));
};
$("boneRadius").onchange = () => {
  const r = Number($("boneRadius").value);
  if (boneAt < 0 || !(r > 0) || r === bones[boneAt].radius) return boneUpdate();
  changeBones(bones.map((b, i) => (i === boneAt ? { ...b, radius: r } : b)));
};
/** Writes skinIndex / skinWeight (glTF's JOINTS_0 / WEIGHTS_0 layout) on the chosen mesh from the bones' envelopes (one undo step). */
$("boneSkin").onclick = () => {
  if (!bones.length) return msg(T("boneNone", "Choose a part, then add a bone"));
  const g = chosen?.isMesh ? chosen.geometry : null, pos = g?.getAttribute("position");
  if (!pos) return msg(T("boneNoMesh", "Choose a part with a shape (a mesh)"));
  if (pos.count > 200000) return msg(T("boneBig", "This shape is too big to skin here"));
  remember(); // also brings back a shape that was shown posed
  model.updateMatrixWorld(true);
  const to = new THREE.Matrix4().copy(model.matrixWorld).invert().multiply(chosen.matrixWorld), v = new THREE.Vector3(), flat = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(to); flat.set([v.x, v.y, v.z], i * 3); }
  const skin = skinWeights(bones, flat), r = skinSummary(skin, bones.length);
  g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skin.joints, 4));
  g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skin.weights, 4));
  $("boneInfo").textContent = he ? HE.boneDone(r.vertices, r.bonesUsed, r.bones, r.fallback) : `Skinned ${r.vertices} vertices · ${r.bonesUsed} of ${r.bones} bones used${r.fallback ? ` · ${r.fallback} went to the nearest bone` : ""}`;
};
$("dup").onclick = duplicate;
$("del").onclick = remove;

// ---------- changes, undo and versions ----------
/** The whole state: which objects are where in the tree, their transforms, visibility and materials (for undo and versions). */
function snap() {
  const out = [];
  model?.traverse((o) => {
    if (o === model || o.userData.generated) return;
    const m = o.isMesh ? matOf(o) : null;
    const at = rest.get(o); // a part being previewed by the clip is saved as it stands at rest
    const g = o.isMesh ? o.geometry : null; // the skin's two attributes are replaced, never changed in place, so the references are the undo
    out.push({ sk: g ? [g.getAttribute("skinIndex"), g.getAttribute("skinWeight")] : undefined, o, parent: o.parent, i: o.parent.children.indexOf(o), p: (at?.p ?? o.position).clone(), q: (at?.q ?? o.quaternion).clone(), s: (at?.s ?? o.scale).clone(), v: o.visible, c: m?.color?.getHex(), r: m?.roughness, mt: m?.metalness, maps: m ? [m.map, m.roughnessMap, m.normalMap] : undefined, mods: o.userData.mods ? JSON.parse(JSON.stringify(o.userData.mods)) : undefined, anim: o.userData.anim ? JSON.parse(JSON.stringify(o.userData.anim)) : undefined, crease: o.userData.kesherCreases });
  });
  out.bones = JSON.parse(JSON.stringify(bones)); // the bones are part of every undo step and version
  return out;
}
function apply(state) {
  restoreBonePreview(); // a shape shown posed goes back to its own first
  rest.clear(); // the state's transforms are the rest poses
  const keep = new Set(state.map((x) => x.o));
  // What is not in the state (a duplicate made after it) goes; what was deleted comes back to its place.
  const extra = [];
  model.traverse((o) => { if (o !== model && !keep.has(o) && !o.userData.generated) extra.push(o); });
  extra.forEach((o) => o.removeFromParent());
  for (const x of state) {
    if (x.o.parent !== x.parent) x.parent.add(x.o);
    x.o.position.copy(x.p); x.o.quaternion.copy(x.q); x.o.scale.copy(x.s); x.o.visible = x.v;
    const m = x.o.isMesh ? matOf(x.o) : null;
    if (m?.color && x.c !== undefined) m.color.setHex(x.c);
    if (m && x.r !== undefined) m.roughness = x.r;
    if (m && x.mt !== undefined) m.metalness = x.mt;
    // Textures too: each change (and each paint stroke) works on a new copy, so the one kept here is as it was.
    if (m && x.maps) { [m.map, m.roughnessMap, m.normalMap] = x.maps; m.needsUpdate = true; }
    if (x.sk) { const g = x.o.geometry; [["skinIndex", x.sk[0]], ["skinWeight", x.sk[1]]].forEach(([n, a]) => (a ? g.setAttribute(n, a) : g.deleteAttribute(n))); }
    if (x.mods || x.o.userData.mods) { x.o.userData.mods = restoreStack(x.mods); applyMods(x.o); }
    if (x.anim || x.o.userData.anim) x.o.userData.anim = restoreKeys(x.anim);
    // Replaced, never changed in place (setCreases), so the one kept here is as it was.
    if (x.crease) x.o.userData.kesherCreases = x.crease; else delete x.o.userData.kesherCreases;
  }
  rebuild();
  if (state.bones) setBones(state.bones);
  showTime();
  choose(chosen && keep.has(chosen) ? chosen : null);
  if (edging) showEdges(); // the crease lines and the button's words follow
  stats();
}
function remember() { restoreBonePreview(); undoStack.push(snap()); if (undoStack.length > 100) undoStack.shift(); $("undo").disabled = false; }
function undo() { if (undoStack.length) apply(undoStack.pop()); $("undo").disabled = !undoStack.length; }
let editing = false;
/** A change to the chosen object's material: every mesh in it (a group's parts together). */
const material = (fn) => () => {
  if (!chosen) return;
  if (!editing) { remember(); editing = true; }
  chosen.traverse((o) => { if (o.isMesh) fn(matOf(o)); });
};
$("color").oninput = material((m) => m.color?.set($("color").value));
$("rough").oninput = material((m) => { if ("roughness" in m) m.roughness = $("rough").value / 100; });
$("metal").oninput = material((m) => { if ("metalness" in m) m.metalness = $("metal").value / 100; });
["color", "rough", "metal"].forEach((id) => ($(id).onchange = () => (editing = false)));
// Isolate (Blender's Local View, "/"; Maya's Isolate Select): only the chosen part shows, framed; again brings the rest
// back as it was. A way of looking, not an edit, so it is not in Undo.
function isolate() {
  if (isolated) {
    for (const [o, v] of isolated) o.visible = v;
    isolated = null;
  } else {
    if (!chosen || !model) return;
    isolated = new Map();
    const keep = new Set();
    chosen.traverse((o) => keep.add(o));
    for (let o = chosen; o; o = o.parent) keep.add(o);
    model.traverse((o) => { isolated.set(o, o.visible); if (!keep.has(o) && o.isMesh) o.visible = false; });
    frame(chosen);
  }
  $("isolate").classList.toggle("on", !!isolated);
  renderParts();
}
$("isolate").onclick = isolate;
$("hidePart").onclick = () => { if (!chosen) return; remember(); chosen.visible = !chosen.visible; choose(chosen); };
/** Frame all: the level's visible models when it has such a box (Unreal), else everything drawn. */
function frameAll() { if (model) frame(model, model.userData.frameBox ?? undefined); }
$("frame").onclick = () => (chosen || !model ? frame(chosen ?? model ?? scene) : frameAll());
$("frameAll").onclick = frameAll;
$("frameAll").title = $("frameAll").ariaLabel = T("frameAllB", "Frame all (A)");
/**
 * A picture of this view (Blender's F12 Render, Spline's Export Image): twice the screen's sharpness, see-through where
 * there is no model (for a game's icons or a page), without the grid, the gizmo, the chosen part's box or reference
 * pictures. It goes into the chat (and so the bank), or is downloaded when the editor has no chat.
 */
async function viewPicture() {
  if (!model) return;
  const hidden = [grid, gizmo.getHelper(), glow].filter((o) => o?.visible);
  model.traverse((o) => { if (o.userData.reference && o.visible) hidden.push(o); });
  hidden.forEach((o) => (o.visible = false));
  const ratio = renderer.getPixelRatio();
  renderer.setPixelRatio(Math.min(4, ratio * 2));
  renderer.render(scene, camera);
  const blob = await new Promise((resolve) => renderer.domElement.toBlob(resolve, "image/png"));
  renderer.setPixelRatio(ratio);
  hidden.forEach((o) => (o.visible = true));
  renderer.render(scene, camera);
  const file = `${(name || "model").replace(/\.[^.]+$/, "")}-view-${Date.now().toString(36)}.png`;
  try {
    const { uploadMedia } = await import("./add-media.js");
    const { path } = await uploadMedia(new File([blob], file, { type: "image/png" }));
    if (path) return msg(T("shotSaved", "The picture is in the chat's files (and the bank)"));
  } catch { /* no chat: download it below */ }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file;
  a.click();
}
$("shot").onclick = () => void viewPicture();
/**
 * Paint this model by words (StableProjectorz's projection painting, in ComfyUI on this computer): the model as it is
 * goes into the chat's files, is seen from four sides, each side drawn to its shape (Stable Diffusion 1.5 + ControlNet
 * depth) and baked onto it as its colour texture; the painted copy lands beside it (the original stays, to compare).
 */
async function paintThisModel() {
  if (!model) return;
  const look = window.prompt(T("paintAsk", "How should it look? (old oak with brass, worn red velvet…)"));
  if (!look?.trim()) return;
  let shown = false;
  const say = (t) => { if (shown) busy(""); shown = !!t; if (t) busy(t); };
  try {
    say(T("sending", "Sending…"));
    const { path } = await uploadMedia(new File([await glb()], `${base()}.glb`, { type: "model/gltf-binary" }));
    if (!path) throw new Error(T("needChat", "Open the 3D editor from a chat to make a model here"));
    say(T("painting", "Painting it from four sides… (a few minutes, on your computer)"));
    let r = await kesher.call("model.paint", { model: path, look: look.trim() });
    if (r.needGb) {
      say("");
      if (!window.confirm(`${T("paintDownload", "Painting needs Stable Diffusion 1.5 and ControlNet depth, not on this computer yet. Download them now?")} (${r.needGb} GB)`)) return;
      r = await kesher.call("model.paint", { model: path, look: look.trim(), download: true });
    }
    if (r.downloading) return msg(T("wordsDownloading", "The 3D model is downloading (see the downloads circle); try again when it is done. The picture is in the chat's files."));
    const bytes = await kesher.call("media.bytes", { id: `chat:${r.path}` });
    await addFile(r.path.split("/").pop(), bytes);
    msg(T("painted", "The painted copy is beside the original (hide either with 👁)"));
  } catch (e) { msg(e.message || String(e), true); } finally { say(""); }
}
$("paintAi").onclick = () => void paintThisModel();
/**
 * A turntable video (as Sketchfab and ArtStation show a model): the camera goes once around the model at its height and
 * distance, recorded from the view (WebM, 30 fps, without the grid and helpers), into the chat.
 *
 * @param seconds - How long one turn takes (6, 12 or 20).
 * @param hd - Recorded at 1920×1080 (16:9) instead of the view's own size.
 */
let turning = false;
async function turntable(seconds = 6, hd = false) {
  if (!model || turning || quad) return;
  if (typeof MediaRecorder === "undefined") return msg(T("noRecord", "This browser cannot record the view"), true);
  turning = true;
  const hidden = [grid, gizmo.getHelper(), glow].filter((o) => o?.visible);
  model.traverse((o) => { if (o.userData.reference && o.visible) hidden.push(o); });
  hidden.forEach((o) => (o.visible = false));
  controls.enabled = false;
  const was = camera.position.clone(), t0 = controls.target.clone();
  const off = was.clone().sub(t0), r = Math.hypot(off.x, off.z), a0 = Math.atan2(off.z, off.x);
  const ratio = renderer.getPixelRatio();
  if (hd) {
    renderer.setPixelRatio(1);
    renderer.setSize(1920, 1080, false);
    camera.aspect = 16 / 9;
    camera.updateProjectionMatrix();
  }
  const type = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"].find((m) => MediaRecorder.isTypeSupported(m)) ?? "video/webm";
  const rec = new MediaRecorder(renderer.domElement.captureStream(30), { mimeType: type, videoBitsPerSecond: 6_000_000 });
  const parts = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
  const done = new Promise((resolve) => (rec.onstop = resolve));
  msg(`${T("turning", "Recording a turn around the model…")} (${seconds}s)`);
  rec.start();
  const start = performance.now();
  await new Promise((resolve) => {
    const step = () => {
      const k = Math.min(1, (performance.now() - start) / (seconds * 1000)), a = a0 + k * Math.PI * 2;
      camera.position.set(t0.x + r * Math.cos(a), was.y, t0.z + r * Math.sin(a));
      camera.lookAt(t0);
      if (k < 1) requestAnimationFrame(step); else resolve();
    };
    step();
  });
  rec.stop();
  await done;
  camera.position.copy(was);
  camera.lookAt(t0);
  if (hd) { renderer.setPixelRatio(ratio); resize(); }
  controls.enabled = true;
  hidden.forEach((o) => (o.visible = true));
  turning = false;
  const blob = new Blob(parts, { type: "video/webm" });
  const file = `${(name || "model").replace(/\.[^.]+$/, "")}-turntable-${Date.now().toString(36)}.webm`;
  try {
    const { uploadMedia } = await import("./add-media.js");
    const { path } = await uploadMedia(new File([blob], file, { type: "video/webm" }));
    if (path) return msg(T("turnSaved", "The turntable video is in the chat's files (and the bank)"));
  } catch { /* no chat: download it below */ }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = file;
  a.click();
}
// The 🎞 button's choices: how long the turn takes, and the view's size or Full HD.
$("turn").onclick = () => {
  setHebrew(he);
  openMenu($("turn"), T("turnH", "A turntable video, into the chat"), [6, 12, 20].flatMap((sec) => [
    { icon: "🎞", label: `${sec} ${T("sec", "s")} · ${T("turnView", "the view's size")}`, run: () => void turntable(sec, false) },
    { icon: "🖥", label: `${sec} ${T("sec", "s")} · 1080p`, hint: "16:9", run: () => void turntable(sec, true) },
  ]));
};
function keepVersion() {
  if (!model) return;
  if (glow) glow.visible = false;
  gizmo.getHelper().visible = false;
  renderer.render(scene, camera);
  gizmo.getHelper().visible = true;
  const pic = renderer.domElement.toDataURL("image/jpeg", 0.7);
  if (glow) glow.visible = true;
  versions.push({ pic, state: snap() });
  $("strip").replaceChildren(...versions.map((v, i) => {
    const b = document.createElement("button");
    b.title = `${T("version", "Version")} ${i + 1}`;
    const img = document.createElement("img");
    img.src = v.pic;
    b.append(img);
    b.onclick = () => { remember(); apply(v.state); };
    return b;
  }));
}
$("keep").onclick = keepVersion;
$("undo").onclick = undo;
$("undo").disabled = true;
$("light").onchange = () => setLight($("light").value);
const toggleWire = () => shade($("wire").classList.contains("on") ? "material" : "wire");
$("wire").onclick = toggleWire;

// ---------- out: GLB, the chat ----------
// ---------- Blender round trip (as the image editor's Affinity one): open it there, and each save comes back ----------
let linked = null; // { name, mtime } of the GLB Blender has
$("blender").onclick = async () => {
  if (!model) return;
  const file = `${base().replace(/[^\w .()-]/g, "_") || "model"}.glb`;
  busy(T("toBlender", "Opening in Blender…"));
  try {
    const data = await new Promise((resolve) => glb().then((b) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(b); }));
    const w = await kesher.call("files.write", { name: file, data });
    const r = await kesher.call("files.openInBlender", { name: file });
    if (r.app !== "blender") return msg(T("noBlender", "Blender is not on this computer (blender.org, free)."), true);
    linked = { name: file, mtime: w.mtime };
    msg(T("inBlender", "Opened in Blender. Save there (Ctrl+S) and it comes back here."));
  } catch (e) { msg(e.message, true); } finally { busy(""); }
};
setInterval(async () => {
  if (!linked) return;
  const st = await kesher.call("files.stat", { name: linked.name }).catch(() => null);
  if (st && st.mtime > linked.mtime + 500) $("fromBlender").hidden = false;
}, 2000);
$("fromBlender").onclick = async () => {
  if (!linked) return;
  busy(T("loading", "Loading the model…"));
  try {
    const f = await kesher.call("files.read", { name: linked.name });
    // A version of how it was first, so the Blender changes can be undone from the strip.
    keepVersion();
    const bin = atob(String(f.data).split(",")[1] ?? "");
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    await load(bytes.buffer);
    frame(model);
    stats();
    linked.mtime = f.mtime;
    $("fromBlender").hidden = true;
    msg(T("fromBlenderDone", "The model came back from Blender"));
  } catch (e) { msg(e.message, true); } finally { busy(""); }
};

async function glb() {
  restoreRest(); // the file holds the rest pose and the clip, never a frame of it
  glow?.removeFromParent();
  scene.overrideMaterial = null;
  try {
    // Reference pictures are for modelling only (Blender's reference images): hidden while the model is written.
    const refs = [];
    model.traverse((o) => { if (o.userData.reference && o.visible) { refs.push(o); o.visible = false; } });
    try {
      const clip = bakeClip();
      const kept = cursorToJson(cursor3);
      if (kept) model.userData[CURSOR_KEY] = kept; else delete model.userData[CURSOR_KEY]; // the 3D cursor goes in the file's extras
      const seamed = markSeams(); // the seams go in the file's extras under their own name
      const marked = markSkin(); // the bones go in the file's extras, and the skinned parts are marked for the skin builder
      try {
        const out = await new GLTFExporter().parseAsync(model, { binary: true, onlyVisible: true, animations: clip ? [clip] : [] });
        return new Blob([addSkinToGlb(out, bones, { duration: duration() })], { type: "model/gltf-binary" });
      } finally { unmarkSkin(marked); unmarkSeams(seamed); }
    } finally { refs.forEach((o) => (o.visible = true)); }
  } finally { if (glow) scene.add(glow); if (document.querySelector('[data-shade="solid"].on')) scene.overrideMaterial = solidMat; }
}
const base = () => name.replace(/\.[^.]+$/, "") + "-edited";
$("export").onclick = async () => { if (!model) return; const a = document.createElement("a"); a.href = URL.createObjectURL(await glb()); a.download = `${base()}.glb`; a.click(); };
$("toChat").onclick = () => { if (!model) return; renderer.render(scene, camera); $("chatThumb").src = renderer.domElement.toDataURL("image/jpeg", 0.7); $("chatDialog").showModal(); };
$("chatDialog").addEventListener("close", async () => {
  if ($("chatDialog").returnValue !== "ok") return;
  busy(T("sending", "Sending…"));
  try {
    const blob = await glb();
    if (blob.size > 50 * 1024 * 1024) throw new Error(T("tooBig", "The model is over 50 MB"));
    const data = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(blob); });
    await kesher.call("chat.sendFile", { name: `${base()}.glb`, data, text: $("chatText").value.trim() });
  } catch (e) { msg(e.message, true); } finally { busy(""); }
});

// ---------- keys, phone, words ----------
const KEYS = () => [
  [$("keymap").value === "blender" ? "G / R / S" : "W / E / R", "kMove", "Move / rotate / scale"], ["X / Y / Z", "kAxis", "Lock to an axis (after the tool's key)"],
  ["F", "kF", "Frame the chosen part"], ["Home / A", "kHome", "The whole model"], ["H", "kH", "Hide the part"], ["Alt+H", "kAltH", "Show all"],
  [$("keymap").value === "blender" ? "Shift+D" : "Ctrl+D", "kDup", "Duplicate"], [$("keymap").value === "blender" ? "X / Delete" : "Delete", "kDel", "Delete"],
  ["1 / 3 / 7", "kViews", "Front / right / top"], ["4 / 5 / 6", "kShade", "Wireframe / solid / material"], ["Shift+S", "kSnap", "Snapping"], ["/", "kIso", "Isolate the chosen part (again: show all)"], ["F12", "kShot", "A picture of this view"], ["Esc", "kEsc", "Let go"], ["Ctrl+Z", "kUndo", "Undo"],
];
function showKeys() {
  $("keysTable").replaceChildren(...KEYS().map(([k, key, en]) => { const tr = document.createElement("tr"); const a = document.createElement("td"); const kbd = document.createElement("kbd"); kbd.textContent = k; a.append(kbd); const b = document.createElement("td"); b.textContent = T(key, en); tr.append(a, b); return tr; }));
  $("keysDialog").showModal();
}
$("keysBtn").onclick = showKeys;
// Both key maps (asked: after Blender, 3ds Max and Maya): Maya / Max / Unreal's W E R, or Blender's G R S, X, Shift+D.
let lastTool = false;
addEventListener("keydown", (e) => {
  if (e.target.closest?.("input, textarea, select, dialog")) return;
  const k = e.key.toLowerCase(), blender = $("keymap").value === "blender";
  // A guest only looks: the view's keys, nothing that edits.
  if (guestRole && (e.ctrlKey || e.metaKey || e.altKey || (e.shiftKey && k !== "?") || !["f", "/", "home", "a", "escape", "1", "3", "7", "4", "5", "6", "?"].includes(k))) return;
  if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); return undo(); }
  if ((e.ctrlKey || e.metaKey) && k === "d" && !blender) { e.preventDefault(); return duplicate(); }
  if (e.ctrlKey || e.metaKey) return;
  if (e.altKey && k === "w") { e.preventDefault(); return setQuad(!quad); }
  if (e.altKey && k === "h") { remember(); model?.traverse((o) => (o.visible = true)); renderParts(); return; }
  if (e.shiftKey && k === "d" && blender) { e.preventDefault(); return duplicate(); }
  if (e.shiftKey && k === "s") { e.preventDefault(); return toggleSnap(); }
  const tools = blender ? { g: "translate", r: "rotate", s: "scale" } : { w: "translate", e: "rotate", r: "scale" };
  if (tools[k]) { e.preventDefault(); setMode(tools[k]); lastTool = true; return; }
  // X / Y / Z right after a tool's key lock its axis; in Blender X alone deletes.
  if (lockFromKey(k) && lastTool) { e.preventDefault(); lockAxis(lockFromKey(k)); return; }
  lastTool = false;
  const map = {
    f: () => $("frame").click(), "/": isolate, home: frameAll, a: frameAll, h: () => $("hidePart").click(),
    delete: remove, ...(blender ? { x: remove } : {}), escape: () => choose(null),
    f12: () => void viewPicture(), 1: () => view("front"), 3: () => view("right"), 7: () => view("top"), 4: () => shade("wire"), 5: () => shade("solid"), 6: () => shade("material"), "?": showKeys,
  };
  if (map[k]) { e.preventDefault(); map[k](); }
});
document.querySelectorAll(".phonebar [data-do]").forEach((b) => (b.onclick = () => {
  const d = b.dataset.do, app = $("app");
  if (d === "parts" || d === "inspector") { const on = app.classList.contains(`sheet-${d}`); app.classList.remove("sheet-parts", "sheet-inspector"); if (!on) app.classList.add(`sheet-${d}`); }
  else ({ frame: () => $("frame").click(), undo, keep: keepVersion, add: () => addMenu(b), graph: toggleGraph })[d]();
}));

// ---------- the material graph (ui/material-graph.js): the chosen part's material as nodes, under the view ----------
let projectAsset = null; // the Unity / Unreal asset the model was opened from (the graph's Unity export goes next to it)
/** Opens or closes the material graph dock for the chosen part. */
async function toggleGraph() {
  if (matGraph.isOpen()) return matGraph.close();
  const op = await import("./open-from-project.js");
  op.setHebrew(he);
  $("app").classList.remove("sheet-parts", "sheet-inspector");
  $("app").classList.add("mat");
  $("matBtn").classList.add("on");
  $("matBtn").setAttribute("aria-pressed", "true");
  const mesh = chosen && (chosen.isMesh ? chosen : chosen.getObjectByProperty("isMesh", true));
  matGraph.open(mesh ?? null, {
    msg, busy, call: (m, p) => kesher.call(m, p), asset: () => projectAsset, saveToProject: op.saveToProject,
    partName: () => (chosen ? label(chosen) : ""),
    onClose: () => { $("app").classList.remove("mat"); $("matBtn").classList.remove("on"); $("matBtn").setAttribute("aria-pressed", "false"); },
  });
}
$("matBtn").onclick = () => void toggleGraph();

// ---------- ＋ Add (RESEARCH_LOG "Adding files and objects to the editors"): a model or a picture from the device,
// this chat or the bank, and Blender's Shift+A shapes, a light and a camera, at the middle of the view ----------
/** The scene to add into: the open model, or a new empty one. */
function ensureScene() {
  if (model) return model;
  model = new THREE.Group();
  model.name = T("scene", "Scene");
  scene.add(model);
  $("empty").hidden = true;
  return model;
}
/** A size that fits the view: about a fifth of what the camera sees. */
const fitSize = () => Math.max(0.05, camera.position.distanceTo(controls.target) * 0.2);
const ADDED = (label) => (he ? HE.added(label) : `Added: ${label}`);
function addShape(kind) {
  const u = fitSize();
  const geo = { cube: () => new THREE.BoxGeometry(u, u, u), sphere: () => new THREE.SphereGeometry(u / 2, 32, 16), cylinder: () => new THREE.CylinderGeometry(u / 2, u / 2, u, 32), cone: () => new THREE.ConeGeometry(u / 2, u, 32), plane: () => new THREE.PlaneGeometry(u * 2, u * 2).rotateX(-Math.PI / 2), torus: () => new THREE.TorusGeometry(u / 2, u / 6, 16, 48) }[kind]();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0xcfd3dc, roughness: 0.6 }));
  addAndSay(mesh, T(`a${kind[0].toUpperCase()}${kind.slice(1)}`, kind[0].toUpperCase() + kind.slice(1)));
}
function addAndSay(obj, label) {
  const root = ensureScene();
  remember();
  obj.name = label;
  root.add(obj);
  obj.position.copy(root.worldToLocal(controls.target.clone()));
  rebuild();
  choose(obj);
  stats();
  msg(ADDED(label));
}
/** A light (exported to GLB as a light) with a small bulb to click and move. */
function addLight() {
  const light = new THREE.PointLight(0xffffff, 3, 0, 2);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(fitSize() * 0.12, 16, 8), new THREE.MeshBasicMaterial({ color: 0xffe27a }));
  bulb.userData.generated = true;
  light.add(bulb);
  light.userData.icon = "💡";
  addAndSay(light, T("aLight", "Light"));
  light.position.y += fitSize();
}
/** A camera (exported to GLB as a camera) with its frustum drawn. */
function addCamera() {
  const cam = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 10);
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.4, 0.8).scale(fitSize() * 0.4, fitSize() * 0.4, fitSize() * 0.4), new THREE.MeshBasicMaterial({ color: 0x8fa2ff, wireframe: true }));
  body.userData.generated = true;
  cam.add(body);
  cam.userData.icon = "🎥";
  addAndSay(cam, T("aCamera", "Camera"));
  cam.position.z += fitSize() * 2;
}
/**
 * A reference picture (Blender's reference image): half see-through, standing behind the middle of the view, locked so
 * clicks go to the model, and left out of what is saved and exported.
 */
async function addReference(fileName, bytes) {
  const tex = await new THREE.TextureLoader().loadAsync(URL.createObjectURL(new Blob([bytes])));
  tex.colorSpace = THREE.SRGBColorSpace;
  const u = fitSize() * 4, a = tex.image.width / tex.image.height || 1;
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(a >= 1 ? u : u * a, a >= 1 ? u / a : u), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }));
  panel.userData.reference = true;
  panel.userData.locked = true;
  panel.userData.icon = "🖼";
  panel.renderOrder = -1;
  addAndSay(panel, `${T("aRef", "Reference")}: ${fileName.replace(/\.[^.]+$/, "")}`);
  panel.position.z -= fitSize() * 1.5;
  gizmo.detach();
}
/**
 * "Open from project" (ui/open-from-project.js): a model of a found Unity or Unreal project opened as the document (a
 * Unity prefab put together from its meshes, as the scene stand-in does), then "Save to project" writes it back as GLB.
 */
async function openProject() {
  const op = await import("./open-from-project.js");
  op.setHebrew(he);
  try {
    const got = await op.openFromProject(["model"]);
    if (!got) return;
    busy(T("loading", "Loading the model…"));
    try {
      if (got.prefab) loadUnityStandIn(got.prefab.objects, got.prefab.view);
      else await load(got.bytes, got.name);
      name = got.asset.path.split("/").pop().replace(/\.[^.]+$/, "");
      $("name").textContent = name;
      frame(model, (got.prefab && unityBounds(got.prefab.bounds)) || undefined);
      $("dims").hidden = false;
      stats();
      op.offerSave({ ...got.asset, prefab: !!got.prefab }, "glb", async () => (await glb()).arrayBuffer());
      projectAsset = { ...got.asset, prefab: !!got.prefab };
    } finally { busy(""); }
  } catch (e) { msg(e.message || String(e), true); }
}
/** A model or a picture's bytes, added: a model as it is, a picture on a flat panel in its proportions. */
async function addFile(fileName, bytes) {
  if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(fileName)) {
    const url = URL.createObjectURL(new Blob([bytes]));
    const tex = await new THREE.TextureLoader().loadAsync(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    const u = fitSize() * 2, a = tex.image.width / tex.image.height || 1;
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(a >= 1 ? u : u * a, a >= 1 ? u / a : u), new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.9 }));
    addAndSay(panel, fileName.replace(/\.[^.]+$/, ""));
    return;
  }
  if (!/\.(glb|gltf|fbx|obj|stl|ply)$/i.test(fileName)) throw new Error(T("notModel", "A model (GLB, GLTF, FBX, OBJ, STL, PLY) or a picture can be added here"));
  const shape = (await importModel([new File([bytes], fileName)], async () => bytes)).root;
  placeShape(shape, fileName);
}
/** A loaded object added to the scene: scaled to the view (a model in centimetres would be huge), standing on the point the view looks at. */
function placeShape(shape, fileName) {
  shape.traverse((o) => { if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone(); });
  // Scaled to the view (a model in centimetres would be huge), standing on the point the view looks at.
  const box = new THREE.Box3().setFromObject(shape);
  const s = box.getSize(new THREE.Vector3());
  const big = Math.max(s.x, s.y, s.z) || 1;
  const holder = new THREE.Group();
  const k = (fitSize() * 2.5) / big;
  shape.scale.multiplyScalar(k);
  shape.position.set(-(box.min.x + s.x / 2) * k, -box.min.y * k, -(box.min.z + s.z / 2) * k);
  holder.add(shape);
  addAndSay(holder, fileName.replace(/\.[^.]+$/, ""));
}
async function addFrom(from) {
  try {
    if (from === "device" || from === "reference") {
      for (const f of await pickDevice(from === "reference" ? "image/*" : ".glb,.gltf,.fbx,.obj,.stl,.ply,image/*")) {
        busy(T("loading", "Loading the model…"));
        // A reference stays here only (it is not part of the model); a model or a picture goes into the chat too.
        try { if (from === "reference") await addReference(f.name, await f.arrayBuffer()); else { const { bytes } = await uploadMedia(f); await addFile(f.name, bytes); } } finally { busy(""); }
      }
      return;
    }
    const it = await pickMedia(from, ["model", "image"]);
    if (!it) return;
    busy(T("loading", "Loading the model…"));
    try { const { bytes } = await takeMedia(it); await addFile(it.name, bytes); } finally { busy(""); }
  } catch (e) { msg(e.message, true); }
}
/**
 * A model from words, without the chat (Meshy's and Tripo's text-to-3D, as two steps): the picture model draws the
 * object alone on a plain background, then it becomes a model on this computer (makeModel).
 *
 * @param colours - Painted with its colours and materials (TRELLIS.2) instead of the shape only (Hunyuan3D 2).
 */
async function addFromWords(colours) {
  const words = window.prompt(T("wordsAsk", "What to make? (an old wooden chair…)"));
  if (!words?.trim()) return;
  // busy() counts its callers: one at a time here.
  let shown = false;
  const say = (t) => { if (shown) busy(""); shown = !!t; if (t) busy(t); };
  try {
    say(T("wordsDrawing", "Drawing the object… (a minute or two)"));
    const [url] = await kesher.call("image.generate", { prompt: `${words.trim()}, a single object, whole and centered, three-quarter view, plain white background, soft even studio light, no shadow, no text`, width: 1024, height: 1024 });
    if (!url) throw new Error("No picture came back.");
    const blob = dataUrlBlob(url);
    const { path } = await uploadMedia(new File([blob], `${words.trim().slice(0, 30).replace(/[^\p{L}\p{N}]+/gu, "-")}-${Date.now().toString(36)}.png`, { type: "image/png" }));
    await makeModel(path, colours, say);
  } catch (e) { msg(e.message || String(e), true); } finally { say(""); }
}
/** A model from a picture of one object (from the computer or the phone), with its colours. */
async function addFromPicture() {
  const [f] = await pickDevice("image/*", false);
  if (!f) return;
  let shown = false;
  const say = (t) => { if (shown) busy(""); shown = !!t; if (t) busy(t); };
  try {
    const { path } = await uploadMedia(f);
    await makeModel(path, true, say);
  } catch (e) { msg(e.message || String(e), true); } finally { say(""); }
}
/**
 * A picture in this chat turned into a model that lands in the view: with colours (TRELLIS.2, PBR) or the shape only
 * (Hunyuan3D 2). The first time, the model downloads after a yes (its size is shown).
 */
async function makeModel(path, colours, say) {
  if (!path) throw new Error(T("needChat", "Open the 3D editor from a chat to make a model here"));
  say(colours ? T("wordsPainting", "Building and painting the model… (several minutes, on your computer)") : T("wordsModelling", "Turning the picture into a model… (a few minutes, on your computer)"));
  let r = await kesher.call("model.fromPicture", { image: path, colours });
  if (r.needGb) {
    say("");
    const which = colours ? "TRELLIS.2" : "Hunyuan3D 2";
    if (!window.confirm(`${T("wordsDownload", "The 3D model is not on this computer yet. Download it now?")} (${which}, ${r.needGb} GB)`)) return msg(T("wordsPicKept", "The picture is in the chat's files; make the model later from it"));
    r = await kesher.call("model.fromPicture", { image: path, colours, download: true });
  }
  if (r.downloading) return msg(T("wordsDownloading", "The 3D model is downloading (see the downloads circle); try again when it is done. The picture is in the chat's files."));
  const bytes = await kesher.call("media.bytes", { id: `chat:${r.path}` });
  await addFile(r.path.split("/").pop(), bytes);
}
function addMenu(anchor) {
  openMenu(anchor, T("addAt", "Lands in the middle of the view, chosen"), [
    { icon: "💻", label: T("fromDevice", "From the computer / phone"), hint: T("dragToo", "drag in too"), run: () => addFrom("device") },
    { icon: "💬", label: T("fromChat", "From this chat's files"), run: () => addFrom("chat") },
    { icon: "🗂", label: T("fromBank", "From everything made"), run: () => addFrom("bank") },
    { icon: "🎮", label: T("fromProject", "From a game project"), hint: "Unity · Unreal", run: () => void openProject() },
    "-",
    ...["cube", "sphere", "cylinder", "cone", "plane", "torus"].map((k) => ({ icon: { cube: "⬛", sphere: "⚪", cylinder: "🛢", cone: "🔺", plane: "▭", torus: "◯" }[k], label: T(`a${k[0].toUpperCase()}${k.slice(1)}`, k[0].toUpperCase() + k.slice(1)), run: () => addShape(k) })),
    { icon: "💡", label: T("aLight", "Light"), run: addLight },
    { icon: "🎥", label: T("aCamera", "Camera"), run: addCamera },
    { icon: "🖼", label: T("aRef", "Reference picture"), hint: T("aRefHint", "behind the model, not exported"), run: () => addFrom("reference") },
    "-",
    { icon: "🎨", label: T("aWordsColour", "A model from words, with colours"), hint: T("aWordsColourHint", "TRELLIS.2, on your computer"), run: () => void addFromWords(true) },
    { icon: "✨", label: T("aWords", "A model from words, shape only"), hint: T("aWordsHint", "Hunyuan3D 2, faster"), run: () => void addFromWords(false) },
    { icon: "🖼", label: T("aFromPic", "A model from a picture, with colours"), hint: T("aFromPicHint", "one object in the picture"), run: () => void addFromPicture() },
  ]);
}
$("addBtn").onclick = () => addMenu($("addBtn"));
// ---------- open a file from the computer or the phone ----------
// Open… / Ctrl+O replace the scene with the file; a drop on an empty scene opens it, on a scene with a model adds to it
// (Spline, Blender). The files may come with their companions (a glTF's .bin and pictures, an OBJ's .mtl): picked together
// or dropped as a folder, they are found by name (model-resolve.js). A picture goes on the chosen part as its texture.
const L = (h, e) => (he ? h : e);
/** The chosen part's first mesh (a picture's texture goes there), when there is one. */
const chosenMesh = () => { let m = null; chosen?.traverse((o) => { if (!m && o.isMesh && !isGenerated(o)) m = o; }); return m; };
/** Puts a picture on the chosen part as the texture of the kind picked in the texture box. */
async function textureFromFile(file, ctx) {
  const mesh = chosenMesh();
  const bytes = await ctx.read(file);
  const dataUrl = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(new Error(L("התמונה לא נקראה", "The picture could not be read"))); r.readAsDataURL(new Blob([bytes], { type: file.type || "image/png" })); });
  remember();
  await setTexture(mesh, dataUrl, kind());
  msg(`${L("התמונה על החלק", "The picture is on the part")}: ${label(mesh)}`);
}
/** The units / up-axis bar after a format that does not say them. */
function showImportBar(r) {
  const bar = $("importBar");
  if (!NEEDS_OPTIONS.includes(r.format)) { bar.hidden = true; return; }
  const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
  const big = Math.max(size.x, size.y, size.z);
  $("impNote").textContent = L(`${r.format.toUpperCase()} לא אומר באיזה כיוון למעלה ובאיזו יחידה. אם המודל שוכב או ענק:`, `${r.format.toUpperCase()} does not say its up direction or unit. If the model lies down or is huge:`);
  $("impZl").textContent = L("Z למעלה → Y למעלה", "Z up → Y up");
  $("impUnitl").textContent = L("יחידות הקובץ", "File units");
  // STL and PLY usually come from CAD and scanners (Z up). The unit is guessed from the size (CAD and 3D-print STL are
  // in millimetres); the box is measured before any scaling, in the file's own numbers.
  $("impZ").checked = r.format === "stl" || r.format === "ply";
  $("impUnit").value = guessUnit(r.format, big / (r.root.scale.x || 1));
  const apply = () => { applyImportOptions(r.root, { zUp: $("impZ").checked, unit: $("impUnit").value }); const box = new THREE.Box3().setFromObject(model); grid.position.y = box.min.y; frame(model); };
  $("impZ").onchange = $("impUnit").onchange = apply;
  $("impClose").onclick = () => (bar.hidden = true);
  bar.hidden = false;
  apply();
}
/** Opens the files as the scene: a model with its companions, or a picture on the chosen part. */
async function openFiles(files, ctx) {
  if (guestRole) return;
  const pictures = files.filter((f) => kindOfName(f.name) === "image");
  if (pictures.length === files.length) {
    // Only pictures: a texture on the chosen part, else a flat panel in the scene.
    for (const f of pictures) {
      if (chosenMesh()) await textureFromFile(f, ctx);
      else { const bytes = await ctx.read(f); await addFile(f.name, bytes); }
    }
    return;
  }
  busy(L("טוען את המודל…", "Loading the model…"));
  try {
    const r = await importModel(files, ctx.read);
    if (!r) throw new Error(L("לא נמצא מודל בין הקבצים", "No model among the files"));
    const wrap = new THREE.Group();
    wrap.add(r.root);
    setModel(wrap);
    undoStack.length = 0; $("undo").disabled = true;
    name = r.name;
    $("name").textContent = name;
    showImportBar(r);
    frame(model);
    stats();
    if (r.missing.length) msg(`${L("חסרים קבצים שהמודל צריך", "Files this model needs were not found")}: ${[...new Set(r.missing)].slice(0, 4).join(", ")}. ${L("בחר אותם יחד עם המודל, או גרור את התיקייה שלו", "Pick them together with the model, or drop its folder")}`, true);
    else msg(`${L("נפתח", "Opened")}: ${r.name}`);
  } finally { busy(""); }
}
wireOpen({
  editor: "model-editor",
  kinds: ["model", "part", "image"],
  target: host,
  openBtn: $("openBtn"),
  recentBtn: $("recentBtn"),
  saveBtn: $("saveAsBtn"),
  hasWork: () => !!model && meshes.some((p) => !isGenerated(p.mesh)),
  canDrop: () => !guestRole,
  dropHint: () => L("GLB, glTF, FBX, OBJ, STL, PLY, או תמונה לטקסטורה. גרור תיקייה כדי להביא גם את הטקסטורות", "GLB, glTF, FBX, OBJ, STL, PLY, or a picture for a texture. Drop a folder to bring its textures too"),
  say: (text, error) => msg(text, error),
  onOpen: openFiles,
  // A drop on a scene that has a model adds the model to it, as before.
  onDrop: async (files, ctx) => {
    busy(L("טוען את המודל…", "Loading the model…"));
    try {
      const pics = files.filter((f) => kindOfName(f.name) === "image");
      if (pics.length === files.length && chosenMesh()) { for (const f of pics) await textureFromFile(f, ctx); return; }
      const r = await importModel(files, ctx.read);
      if (r) { placeShape(r.root, r.name); if (r.missing.length) msg(`${L("חסרים קבצים", "Files not found")}: ${[...new Set(r.missing)].slice(0, 4).join(", ")}`, true); return; }
      for (const f of pics) await addFile(f.name, await ctx.read(f));
    } finally { busy(""); }
  },
  onSave: async () => { if (model) await saveAs(await glb(), `${base()}.glb`); },
});
let busyCount = 0;
$("busyStop").onclick = () => kesher.call("model.parts.cancel").catch(() => undefined);
function busy(text) { busyCount = Math.max(0, busyCount + (text ? 1 : -1)); $("busy").hidden = busyCount <= 0; if (text) $("busyText").textContent = text; }
let msgTimer;
function msg(text, error) { const m = $("msg"); m.textContent = text; m.className = `status show${error ? " error" : ""}`; clearTimeout(msgTimer); msgTimer = setTimeout(() => (m.className = "status"), error ? 6000 : 3500); }
kesher.call("storage.get", { key: "keymap" }).then((v) => { if (v === "blender" || v === "maya") $("keymap").value = v; }).catch(() => undefined);
$("keymap").onchange = () => kesher.call("storage.set", { key: "keymap", value: $("keymap").value }).catch(() => undefined);
kesher.call("info").then((i) => {
  he = i.locale === "he";
  setHebrew(he);
  setOpenHebrew(he);
  matGraph.setHebrew(he);
  if (he) { document.documentElement.dir = "rtl"; document.querySelectorAll("[data-t]").forEach((el) => (el.textContent = T(el.dataset.t, el.textContent))); document.querySelectorAll("[data-tp]").forEach((el) => (el.placeholder = T(el.dataset.tp, el.placeholder))); document.querySelectorAll("[data-ta]").forEach((el) => el.setAttribute("aria-label", T(el.dataset.ta, el.getAttribute("aria-label")))); }
}).catch(() => undefined);
open();
