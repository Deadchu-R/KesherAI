import { readFileSync, readdirSync } from "node:fs";
import { parseScenarios } from "../../../packages/core/src/design-scenarios.js";

const dir = "tools/design/scenarios";
const files = readdirSync(dir)
  .filter((x) => x.endsWith(".json"))
  .map((f) => ({ name: f, text: readFileSync(`${dir}/${f}`, "utf8") }));
const res = parseScenarios(files);
console.log("errors:", res.errors.length);
for (const e of res.errors) console.log("  ", e);
console.log("total jobs:", res.jobs.length);
const mine = res.jobs.filter((j) => j.file === "agent-overlay-bar.json");
console.log("agent-overlay-bar jobs:", mine.length);
for (const j of mine) console.log("  ", j.name, j.viewport, j.width + "x" + j.height, j.locale, j.route);
// title length check (task rule: <=160 chars)
for (const f of files) {
  const parsed = JSON.parse(f.text);
  for (const b of parsed.boards || []) {
    for (const k of ["title", "titleEn"]) {
      const v = b[k];
      if (typeof v === "string" && v.length > 160) console.log("TOO LONG", f.name, b.id, k, v.length);
    }
  }
}
process.exit(res.errors.length ? 1 : 0);
