const fs = require("fs");
const s = fs.readFileSync("apps/kesherd/crates/kesher-core/src/engine_build_tools_2.rs", "utf8");
const m = [...s.matchAll(/text\("((?:[^"\\]|\\.)*)"\)/g)];
m.slice(0, 8).forEach((x) => {
  console.log(x[1].slice(0, 50), "| codes:", [...x[1]].map((c) => c.codePointAt(0)).join(","));
});
