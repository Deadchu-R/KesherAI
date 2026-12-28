import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";

const nsh = readFileSync(new URL("../build/installer.nsh", import.meta.url), "utf8");

/** The body of one NSIS macro. */
function macro(text: string, name: string): string {
  const m = new RegExp(`^!macro ${name}\\b.*\\r?\\n([\\s\\S]*?)^!macroend`, "m").exec(text);
  assert.ok(m, `no macro ${name}`);
  return m[1]!;
}

test("the installer closes the app first, then a leftover kesherd.exe of this user", () => {
  const body = macro(nsh, "customCheckAppRunning");
  const app = body.indexOf("!insertmacro _CHECK_APP_RUNNING");
  const kill = body.search(/taskkill \/f \/im kesherd\.exe \/fi "USERNAME eq %USERNAME%"/);
  assert.ok(app >= 0 && kill > app, body);
});

test("an update leaves the background kesherd running; only an uninstall ends it", () => {
  assert.doesNotMatch(macro(nsh, "customCheckAppRunning"), /kesherd-bg/);
  assert.match(macro(nsh, "customUnInstall"), /\$\{ifNot\} \$\{isUpdated\}\s+nsExec::Exec `[^`]*taskkill \/f \/t \/im kesherd-bg\.exe \/fi "USERNAME eq %USERNAME%"`/);
});

test("electron-builder's templates still have what installer.nsh builds on", () => {
  // electron-builder is the desktop app's dependency; app-builder-lib is electron-builder's.
  const builder = createRequire(import.meta.url).resolve("electron-builder/package.json");
  const lib = dirname(createRequire(builder).resolve("app-builder-lib/package.json"));
  const check = readFileSync(join(lib, "templates", "nsis", "include", "allowOnlyOneInstallerInstance.nsh"), "utf8");
  assert.match(macro(check, "CHECK_APP_RUNNING"), /!insertmacro customCheckAppRunning/);
  for (const name of ["_CHECK_APP_RUNNING", "FIND_PROCESS"]) macro(check, name);
  // Exactly what a customCheckAppRunning switches off, and customHeader has to add back.
  const skipped = /!ifmacrondef customCheckAppRunning\r?\n([\s\S]*?)!endif/.exec(check)?.[1] ?? "";
  const lines = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(lines(macro(nsh, "customHeader")), lines(skipped));
});
