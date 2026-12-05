const fs = require("fs");
const root = "node_modules/.pnpm/@vitejs+plugin-react@4.7.0__e56bb8867d8b3b69e3f928b459787cc3/node_modules/@vitejs/plugin-react";
console.log("dist:", fs.readdirSync(root + "/dist").join(", "));
const t = fs.readFileSync(root + "/dist/index.d.ts", "utf8");
const i = t.indexOf("Options");
console.log(t.slice(Math.max(0, i - 100), i + 1400));
