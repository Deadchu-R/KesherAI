/** The identity check of the imported cleaning rules' view read in kesherd. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_RULES_BYTES, rulesFileOf } from "./disk-import-rules.js";
import { askKesherdFor } from "./kesherd-port.js";
import { kesherdData } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("the imported rules' view: kesherd's answer equals the app's", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-rules "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  t.after(async () => {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const s = { config: { kesherd: { enabled: true } }, paths: { root: dir }, kesherd: { target: () => ({ url, token: TOKEN }) } } as never;
  const ask = () => askKesherdFor("/api/pc-health/disk/rules", s);

  assert.equal(await ask(), JSON.stringify({ imported: false, maxBytes: MAX_RULES_BYTES }), "no file yet");
  await writeFile(rulesFileOf(dir), "null", "utf8");
  assert.equal(await ask(), JSON.stringify({ imported: false, maxBytes: MAX_RULES_BYTES }), "cleared");

  const rules = Array.from({ length: 120 }, (_, i) => ({ id: `r${i}`, name: `כלל "${i}"`, source: "winapp2", targets: Array.from({ length: i % 4 }, (_, k) => ({ k })) }));
  const skipped = Array.from({ length: 60 }, (_, i) => ({ id: `s${i}`, reason: "no path" }));
  const file = { at: "2026-12-26T10:00:00.000Z", name: "רשימה (1)", total: 180, rules, skipped };
  await writeFile(rulesFileOf(dir), JSON.stringify(file), "utf8");
  const view = { imported: true, at: file.at, name: file.name, total: 180, count: 120, skipped: 60, skippedList: skipped.slice(0, 50), rules: rules.slice(0, 100).map((r) => ({ id: r.id, name: r.name, source: r.source, targets: r.targets.length })), maxBytes: MAX_RULES_BYTES };
  assert.equal(await ask(), JSON.stringify(view), "120 rules, 60 skipped");

  // Not what the app writes: kesherd leaves the answer to the app.
  await writeFile(rulesFileOf(dir), '{"rules":[', "utf8");
  assert.equal(await ask(), undefined);
});
