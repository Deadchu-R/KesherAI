import { spawn } from "node:child_process";
const files = ["packages/shared/src/cluster-choice.test.ts", "packages/shared/src/cluster-status.test.ts", "packages/core/src/server.test.ts"];
const args = ["--conditions=source", "--import", "tsx", "--import", "./tools/test-tmp.mjs", "--test", "--test-force-exit", ...files];
const runs = Array.from({ length: 8 }, () => new Promise((res) => {
  let out = "";
  const p = spawn(process.execPath, args, { cwd: process.cwd() });
  p.stdout.on("data", (d) => (out += d));
  p.stderr.on("data", (d) => (out += d));
  p.on("close", (code) => res({ code, out }));
}));
for (const r of await Promise.all(runs)) {
  console.log("exit", r.code);
  if (r.code) console.log(r.out.split("\n").filter((l) => /not ok|Error|error:|timed|ECONN|EADDR/.test(l)).slice(0, 15).join("\n"));
}
