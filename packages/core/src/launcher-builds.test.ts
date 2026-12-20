import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { launcherRules, launchersRunning, recordLaunch } from "./launcher-builds.js";

test("launchers become light rules and match running apps", () => {
  assert.deepEqual(launcherRules(["C:\\Emu\\Vodka.exe"]), { vodka: "light" });
  assert.deepEqual(launchersRunning(["C:\\Emu\\Vodka.exe", "x.exe"], ["vodka"]), ["C:\\Emu\\Vodka.exe"]);
});

test("recordLaunch writes a build once and keeps the previous one after an update", () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-lb-"));
  const exe = join(dir, "emu.exe");
  const hist = join(dir, "h", "builds.jsonl");
  writeFileSync(exe, "v1");
  const a = recordLaunch(exe, hist);
  assert.ok(a && !a.previous);
  assert.equal(recordLaunch(exe, hist), null);
  writeFileSync(exe, "version two");
  utimesSync(exe, new Date(), new Date(Date.now() + 5000));
  const b = recordLaunch(exe, hist);
  assert.equal(b?.previous?.build, a.written.build);
  assert.equal(readFileSync(hist, "utf8").trim().split("\n").length, 2);
});
