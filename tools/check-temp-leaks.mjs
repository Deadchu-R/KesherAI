/**
 * CI: runs a command (the test suite) and fails when the OS temp folder grew with KesherAI-looking leftovers,
 * listing them. The tests' own preload (test-tmp.mjs) names the leaking test file; this is the whole-run check.
 *
 *   node tools/check-temp-leaks.mjs pnpm test
 *   node tools/check-temp-leaks.mjs --scan     (agents' after-task check: lists KesherAI leftovers now, never deletes)
 */
/* global process, console */
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { isKesherLooking, leakedNames, listNames } from "./temp-leaks.mjs";

const dir = tmpdir();
const args = process.argv.slice(2);
if (args[0] === "--scan") {
  const left = listNames(dir).filter((n) => isKesherLooking(n) && !/^kesher-test-/.test(n));
  console.log(left.length ? `leftovers in the temp folder (${left.length}): ${left.slice(0, 20).join(", ")}` : "no KesherAI leftovers in the temp folder");
  process.exit(left.length ? 1 : 0);
}
if (!args.length) {
  console.error("usage: node tools/check-temp-leaks.mjs <command…> | --scan");
  process.exit(2);
}
const before = listNames(dir);
const run = spawnSync(args[0], args.slice(1), { stdio: "inherit", shell: process.platform === "win32" });
const leaked = leakedNames(before, listNames(dir));
if (leaked.length) console.error(`TEMP LEAK: the run left ${leaked.length} KesherAI item(s) in ${dir}: ${leaked.slice(0, 20).join(", ")}`);
process.exit(run.status || (leaked.length ? 1 : 0));
