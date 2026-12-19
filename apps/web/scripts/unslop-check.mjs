// Report-only "AI slop" score of the web app's sources (see unslop.ts), next to the overflow checks:
// node --import tsx apps/web/scripts/unslop-check.mjs [--json] [--min 18]
// Exits 1 only when --min is given and the total is below it.
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { detect, formatReport } from "./unslop.ts";

const root = fileURLToPath(new URL("../src", import.meta.url));
const files = [];
const walk = dir => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(css|tsx?)$/.test(entry.name)) {
      files.push({ path: relative(root, full).split("\\").join("/"), text: readFileSync(full, "utf8") });
    }
  }
};
walk(root);
const report = detect(files);
const args = process.argv.slice(2);
if (args.includes("--json")) console.log(JSON.stringify(report, null, 1));
else console.log(formatReport(report));
const minAt = args.indexOf("--min");
if (minAt >= 0 && report.total < Number(args[minAt + 1])) process.exitCode = 1;
