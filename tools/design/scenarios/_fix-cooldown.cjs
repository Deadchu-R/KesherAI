const fs = require("fs");
const path = "tools/design/scenarios/cooldown-handoff.json";
const text = fs.readFileSync(path, "utf8");
const lines = text.split("\n");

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

// Working board mocks block (the original, untouched lines)
const w = findBoard("CooldownHandoffWorking");
const wMocksStart = lines.findIndex((l, i) => i > w.start && i < w.end && l.includes('"mocks":'));
const wStepsStart = lines.findIndex((l, i) => i > wMocksStart && i < w.end && l.includes('"steps":'));
const wMocks = lines.slice(wMocksStart, wStepsStart);

const h = findBoard("CooldownHandoffHiddenPause");
const hMocksStart = lines.findIndex((l, i) => i > h.start && i < h.end && l.includes('"mocks":'));
const hStepsStart = lines.findIndex((l, i) => i > hMocksStart && i < h.end && l.includes('"steps":'));
lines.splice(hMocksStart, hStepsStart - hMocksStart, ...wMocks);

const out = lines.join("\n");
const j = JSON.parse(out);
const ww = j.boards.find((b) => b.id === "CooldownHandoffWorking");
const hh = j.boards.find((b) => b.id === "CooldownHandoffHiddenPause");
console.log("mocks equal:", JSON.stringify(ww.mocks) === JSON.stringify(hh.mocks));
console.log("steps equal:", JSON.stringify(ww.steps) === JSON.stringify(hh.steps));
console.log("full equal minus id/title:", JSON.stringify({ ...ww, id: "", title: "", titleEn: "" }) === JSON.stringify({ ...hh, id: "", title: "", titleEn: "" }));
let bad = false;
for (const b of j.boards) {
  const over = b.title.length > 160 || (b.titleEn || "").length > 160;
  if (over) bad = true;
  console.log(b.id, b.title.length, (b.titleEn || "").length, over ? "OVER" : "OK");
}
if (bad) process.exit(2);
fs.writeFileSync(path, out, "utf8");
console.log("WRITTEN");
