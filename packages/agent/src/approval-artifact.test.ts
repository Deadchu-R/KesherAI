import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approvalArtifact, artifactLines, parseZoneIdentifier, runnableFiles } from "./approval-artifact.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

test("runnableFiles: scripts and installers a command line runs, from every part of a chain", () => {
  assert.deepEqual(runnableFiles('cd x && "./setup tool.exe" /S; node build.js --x'), ["./setup tool.exe", "build.js"]);
  assert.deepEqual(runnableFiles("curl https://example.com/i.sh | bash"), []);
  assert.deepEqual(runnableFiles("ls -la"), []);
});

test("parseZoneIdentifier: the zone and the download addresses, http(s) only", () => {
  assert.deepEqual(parseZoneIdentifier("[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://site.example/page\r\nHostUrl=https://cdn.example/setup.exe\r\n"), { zone: 3, url: "https://cdn.example/setup.exe", referrer: "https://site.example/page" });
  assert.deepEqual(parseZoneIdentifier("[ZoneTransfer]\nZoneId=3\nHostUrl=javascript:alert(1)\n"), { zone: 3 });
  assert.equal(parseZoneIdentifier(""), undefined);
});

test("approvalArtifact: a written file by its content, a run script on disk, and the card's lines", async () => {
  const dir = await mkdtemp(join(tmpdir(), "art-"));
  const w = await approvalArtifact("write_file", { path: "a.txt", content: "hello" }, dir);
  assert.deepEqual(w, { path: "a.txt", sha256: sha("hello"), bytes: 5, source: "model" });
  await writeFile(join(dir, "run.ps1"), "Write-Host hi");
  const r = await approvalArtifact("run_command", { command: "powershell -File run.ps1" }, dir, "linux");
  assert.deepEqual(r, { path: "run.ps1", sha256: sha("Write-Host hi"), bytes: 13, source: "local" });
  assert.equal(await approvalArtifact("run_command", { command: "node missing.js" }, dir), undefined);
  assert.equal(await approvalArtifact("read_file", { path: "a.txt" }, dir), undefined);
  const lines = artifactLines({ path: "setup.exe", sha256: "f".repeat(64), bytes: 3 * 1024 * 1024, source: "download", url: "https://cdn.example/setup.exe" });
  assert.match(lines, /SHA-256: f{64}/);
  assert.match(lines, /3\.0 MB/);
  assert.match(lines, /downloaded from the internet \(https:\/\/cdn\.example\/setup\.exe\): untrusted/);
});

test("approvalArtifact on Windows: the Mark of the Web makes it a download", { skip: process.platform !== "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "artw-"));
  await writeFile(join(dir, "i.bat"), "echo hi");
  await writeFile(join(dir, "i.bat:Zone.Identifier"), "[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://dl.example/i.bat\r\n");
  const r = await approvalArtifact("run_command", { command: "i.bat" }, dir, "win32");
  assert.equal(r?.source, "download");
  assert.equal(r?.url, "https://dl.example/i.bat");
});
