const fs = require("fs");
const d = JSON.parse(fs.readFileSync("tools/design/scenarios/phone-redesign.json", "utf8"));
for (const b of d.boards) {
  console.log("=== " + b.id + " | " + b.title + " | viewports: " + b.viewports.join(",") + " | height: " + b.height);
  const body = b.mocks[0].body;
  console.log(body.slice(body.indexOf("<body>")));
  console.log();
}
