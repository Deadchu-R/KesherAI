/**
 * Checks that need no network or device, run before a release: every app part has the same version, and the browser
 * extension's manifest is ready for the Chrome, Edge and Firefox stores.
 *
 * Usage: pnpm release:check   (exit code 1 when something is wrong)
 */
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkSecurityWiring } from "../packages/shared/src/audit-check.js";
import { checkCommitIdentities, checkExtensionManifest, checkPersonalData, checkVersions, scanDue, type ExtensionManifest, type TrackedFile } from "../packages/shared/src/release-check.js";

const root = resolve(import.meta.dirname, "..");

/** Reads a JSON file under the repo root. */
async function json<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(resolve(root, path), "utf8")) as T;
}

const parts = ["package.json", "apps/desktop/package.json", "apps/web/package.json", "packages/agent/package.json", "packages/core/package.json"];
const versions: Record<string, string | undefined> = {};
for (const p of parts) versions[p] = (await json<{ version?: string }>(p)).version;

/** Tracked text files (git ls-files), skipping binaries and anything over 2 MB. */
async function trackedFiles(): Promise<TrackedFile[]> {
  const list = execFileSync("git", ["ls-files", "-z"], { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString("utf8").split("\0").filter(Boolean);
  const out: TrackedFile[] = [];
  for (const path of list) {
    if (!/\.(ts|tsx|js|mjs|cjs|json|md|html|css|yml|yaml|cmd|ps1|sh|toml|txt|kt|xml|gradle)$/i.test(path)) continue;
    try {
      const text = await readFile(resolve(root, path), "utf8");
      if (text.length < 2_000_000) out.push({ path, text });
    } catch {
      // A tracked file that is gone from the working folder is not a finding here.
    }
  }
  return out;
}

/** Author and committer addresses of every commit; empty when this is not a git checkout. */
function commitAddresses(): string[] {
  try {
    return execFileSync("git", ["log", "--format=%ae%n%ce"], { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString("utf8").split("\n");
  } catch {
    return [];
  }
}

/** Commit subjects, newest first (the last 300 are plenty to find the last scan); empty when this is not a git checkout. */
function commitSubjects(): string[] {
  try {
    return execFileSync("git", ["log", "-n", "300", "--format=%s"], { cwd: root, maxBuffer: 8 * 1024 * 1024 }).toString("utf8").split("\n");
  } catch {
    return [];
  }
}

const extDir = "apps/browser-extension";
const findings = [
  ...checkVersions(versions),
  ...checkPersonalData(await trackedFiles()),
  ...checkCommitIdentities(commitAddresses()),
  ...checkSecurityWiring(await readFile(resolve(root, ".github/workflows/ci.yml"), "utf8")),
  ...checkExtensionManifest(await json<ExtensionManifest>(`${extDir}/manifest.json`), await readdir(resolve(root, extDir))),
];
for (const f of findings) console.log(`✗ [${f.check}] ${f.message}`);
if (findings.length === 0) console.log("✓ versions agree; the extension manifest is ready for the stores; no personal data in git");
// The scan rule is a reminder, not a blocker: an urgent fix may still ship before the scan.
const scan = scanDue(commitSubjects());
console.log(scan.due
  ? `! [scan] ${scan.releases} releases since the last security scan: run the security and performance scan now`
  : `✓ ${scan.releases} release(s) since the last security scan${scan.found ? "" : " (none found in the last 300 commits)"}; the next is due at 5`);
// The interface check is a reminder too (it needs the web build and a browser, so it is not run from here).
console.log("i [ui] before a release, after the web build: pnpm ui:check:all (ui-check, overflow-check, ui-overflow-check; he/en, 390 and 1280 px)");
process.exitCode = findings.length ? 1 : 0;
