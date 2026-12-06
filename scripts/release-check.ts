/**
 * Checks that need no network or device, run before a release: every app part has the same version, and the browser
 * extension's manifest is ready for the Chrome, Edge and Firefox stores.
 *
 * Usage: pnpm release:check   (exit code 1 when something is wrong)
 */
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { checkExtensionManifest, checkVersions, type ExtensionManifest } from "../packages/shared/src/release-check.js";

const root = resolve(import.meta.dirname, "..");

/** Reads a JSON file under the repo root. */
async function json<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(resolve(root, path), "utf8")) as T;
}

const parts = ["package.json", "apps/desktop/package.json", "apps/web/package.json", "packages/agent/package.json", "packages/core/package.json"];
const versions: Record<string, string | undefined> = {};
for (const p of parts) versions[p] = (await json<{ version?: string }>(p)).version;

const extDir = "apps/browser-extension";
const findings = [
  ...checkVersions(versions),
  ...checkExtensionManifest(await json<ExtensionManifest>(`${extDir}/manifest.json`), await readdir(resolve(root, extDir))),
];
for (const f of findings) console.log(`✗ [${f.check}] ${f.message}`);
if (findings.length === 0) console.log("✓ versions agree; the extension manifest is ready for the stores");
process.exitCode = findings.length ? 1 : 0;
