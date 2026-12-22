const fs = require("fs");
const d = JSON.parse(fs.readFileSync("tools/design/scenarios/plugin-updates.json", "utf8"));
console.log("top keys:", Object.keys(d));
console.log("boards is array:", Array.isArray(d.boards), "count:", d.boards && d.boards.length);
if (d.boards && d.boards.length) {
  console.log("first board keys:", Object.keys(d.boards[0]));
  console.log("first board:", JSON.stringify(d.boards[0]).slice(0, 2000));
}
