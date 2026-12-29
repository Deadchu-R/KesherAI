/** The identity check of the imported cleaning rules' read in kesherd. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { importedRulesView, parseRulesFile, rulesFileOf, type ImportedFile } from "./disk-import-rules.js";
import { diskEnv } from "./disk-rules.js";
import { askKesherdFor } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("the imported cleaning rules: kesherd's answer equals the app's", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-rules "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const s = { config: { kesherd: { enabled: true } }, paths: { root: dir }, kesherd: { target: () => ({ url, token: TOKEN }) } } as never;
  const same = async (f: ImportedFile | null, what: string) => assert.equal(await askKesherdFor("/api/pc-health/disk/rules", s), JSON.stringify(importedRulesView(f)), what);

  await same(null, "nothing imported yet");
  const many = Array.from({ length: 120 }, (_, i) => `[App ${i} רועי "x" *]\nFileKey1=%LocalAppData%\\App${i}\\Cache|*.*\n`).join("");
  const bad = Array.from({ length: 60 }, (_, i) => `[No target ${i}]\nDetect=HKCU\\x\n`).join("");
  const r = parseRulesFile(many + bad, diskEnv());
  assert.ok(r.rules.length > 100 && r.skipped.length > 50, "both lists are cut");
  const f: ImportedFile = { at: new Date(0).toISOString(), name: "winapp2.ini", total: r.total, rules: r.rules, skipped: r.skipped };
  await writeFile(rulesFileOf(dir), JSON.stringify(f), "utf8");
  await same(f, "an imported list");
  await writeFile(rulesFileOf(dir), "null", "utf8");
  await same(null, "removed");
  // A half-written file is left to the app.
  await writeFile(rulesFileOf(dir), '{"at":', "utf8");
  assert.equal(await askKesherdFor("/api/pc-health/disk/rules", s), undefined);
});
