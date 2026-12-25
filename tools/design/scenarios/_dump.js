import fs from "node:fs";
const d = JSON.parse(fs.readFileSync("tools/design/scenarios/figma-comments.json", "utf8"));
for (const b of d.boards) {
  const body = b.mocks[0].body;
  const i = body.indexOf("</style>");
  console.log("=== " + b.id + " | " + b.title + " | " + b.route);
  console.log(body.slice(i + 8, i + 2600));
  console.log();
}
