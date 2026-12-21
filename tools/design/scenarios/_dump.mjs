import fs from "node:fs";
const d = JSON.parse(fs.readFileSync("tools/design/scenarios/plugin-updates.json", "utf8"));
for (const id of ["ChatPluginUpdatesCard", "PluginUpdatesInChatCard", "PluginUpdatesSurfaceDone"]) {
  const b = d.boards.find((x) => x.id === id);
  console.log("===== " + id + " =====");
  console.log(JSON.stringify(b, null, 2));
  console.log();
}
