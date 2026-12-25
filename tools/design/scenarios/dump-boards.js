import { readFileSync } from "node:fs";
const j = JSON.parse(readFileSync("tools/design/scenarios/welcome-consent.json", "utf8"));
for (const b of j.boards) {
  const body = b.mocks[0].body;
  const i = body.indexOf("</style>");
  const text = body.slice(i + 9).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  console.log("=== " + b.id);
  console.log(text);
  console.log();
}
