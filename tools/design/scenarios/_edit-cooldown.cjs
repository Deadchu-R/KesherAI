const fs = require("fs");
const path = "tools/design/scenarios/cooldown-handoff.json";
const text = fs.readFileSync(path, "utf8");
const lines = text.split("\n");

const T = {
  hiddenHe: "קירור והמשימה עובדת (טאב מוסתר): אותו מראה בדיוק, ה-poller של /api/cooldown מושהה בלי בקשות רקע וחוזר מיד כשחוזרים",
  hiddenEn: "Cooldown and the task works (tab hidden): the exact same look, the /api/cooldown poller pauses with no background requests and resumes at once on return",
  workingHe: "Claude בקירור והמודל המקומי עובד: פס 🌙 עם המשימה ו\"פרטים\", ובכרטיס עובד / בוצע / חסום / חזר ל-Claude (ליד לוח ההשעיה: ישן מול חדש - המראה לא השתנה)",
  workingEn: "Claude cooling down, local model working: 🌙 banner with task + Details; card: Working / Done / Blocked / Back to… (next to pause board: old vs new)",
  availableEn: "Claude available: no banner; card: “Claude is available”, “Claude cools down for…” (1h, 5h, 1d, 3d), today 2/6 (poller pauses when hidden)",
  loadingEn: "Self-work while the cooldown state is read: no card or banner until the first answer (no skeleton); rest of the page as usual (poller pauses when tab hidden)",
  errorEn: "Server with no cooldown hand-off (worker or older PC in remote): /api/cooldown fails, so no card/banner and no error (poller pauses when hidden)",
  englishHe: "קירור באנגלית: \"Running on the local model because Claude is cooling down until …\", \"When Claude cools down\" ו-\"Claude is back\"",
  englishEn: "Cooldown in English: \"Running on the local model because Claude is cooling down until …\", \"When Claude cools down\" and \"Claude is back\"",
};
for (const [k, v] of Object.entries(T)) console.log(k, v.length, v.length > 160 ? "OVER" : "OK");
if (Object.values(T).some((v) => v.length > 160)) process.exit(2);

function boardStart(idIdx) {
  for (let i = idIdx; i >= 0; i--) if (lines[i].trim() === "{") return i;
  throw new Error("board start not found");
}
function boardEnd(start) {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    for (const ch of line) {
      if (esc) { esc = false; continue; }
      if (ch === "\\") { esc = true; continue; }
      if (ch === '"') inStr = !inStr;
      else if (!inStr && ch === "{") depth++;
      else if (!inStr && ch === "}") { depth--; if (depth === 0) return i; }
    }
  }
  throw new Error("board end not found");
}
function findBoard(id) {
  const idIdx = lines.findIndex((l) => l.includes(`"id": "${id}"`));
  if (idIdx < 0) throw new Error("board not found: " + id);
  const start = boardStart(idIdx);
  return { idIdx, start, end: boardEnd(start) };
}
function setField(range, key, value) {
  for (let i = range.start; i <= range.end; i++) {
    const m = lines[i].match(/^(\s*)"titleEn?":\s/);
    if (m && lines[i].includes(`"${key}":`)) {
      lines[i] = `${m[1]}"${key}": ${JSON.stringify(value)},`;
      return;
    }
  }
  throw new Error(key + " not found in range");
}

if (lines.some((l) => l.includes('"id": "CooldownHandoffHiddenPause"'))) {
  console.log("HiddenPause already exists — nothing to do");
  process.exit(0);
}

const working = findBoard("CooldownHandoffWorking");
const clone = lines.slice(working.start, working.end + 1).map((l) => {
  if (l.includes('"id": "CooldownHandoffWorking"')) return l.replace("CooldownHandoffWorking", "CooldownHandoffHiddenPause");
  if (l.includes('"titleEn":')) return l.match(/^(\s*)/)[1] + `"titleEn": ${JSON.stringify(T.hiddenEn)},`;
  if (l.includes('"title":')) return l.match(/^(\s*)/)[1] + `"title": ${JSON.stringify(T.hiddenHe)},`;
  return l;
});
if (!clone[clone.length - 1].trim().endsWith(",")) clone[clone.length - 1] += ",";
lines.splice(working.end + 1, 0, ...clone);

function setById(id, key, value) {
  const idIdx = lines.findIndex((l) => l.includes(`"id": "${id}"`));
  const start = boardStart(idIdx), end = boardEnd(start);
  for (let i = start; i <= end; i++) {
    if (lines[i].includes(`"${key}":`)) {
      lines[i] = lines[i].match(/^(\s*)/)[1] + `"${key}": ${JSON.stringify(value)},`;
      return;
    }
  }
  throw new Error(id + "/" + key + " not found");
}
setById("CooldownHandoffWorking", "title", T.workingHe);
setById("CooldownHandoffWorking", "titleEn", T.workingEn);
setById("CooldownHandoffAvailable", "titleEn", T.availableEn);
setById("CooldownHandoffLoading", "titleEn", T.loadingEn);
setById("CooldownHandoffError", "titleEn", T.errorEn);
setById("CooldownHandoffEnglish", "title", T.englishHe);
setById("CooldownHandoffEnglish", "titleEn", T.englishEn);

const out = lines.join("\n");
const j = JSON.parse(out);
console.log("boards:", j.boards.map((b) => b.id).join(", "));
let bad = false;
for (const b of j.boards) {
  const over = b.title.length > 160 || (b.titleEn || "").length > 160;
  if (over) bad = true;
  console.log(b.id, b.title.length, (b.titleEn || "").length, over ? "OVER" : "OK");
}
const w = j.boards.find((b) => b.id === "CooldownHandoffWorking");
const h = j.boards.find((b) => b.id === "CooldownHandoffHiddenPause");
console.log("mocks equal:", JSON.stringify(w.mocks) === JSON.stringify(h.mocks));
console.log("steps equal:", JSON.stringify(w.steps) === JSON.stringify(h.steps));
console.log("route/height/viewports/locale equal:", w.route === h.route && JSON.stringify(w.height) === JSON.stringify(h.height) && JSON.stringify(w.viewports) === JSON.stringify(h.viewports) && w.locale === h.locale);
if (bad) process.exit(2);
fs.writeFileSync(path, out, "utf8");
console.log("WRITTEN");
