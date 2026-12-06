import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "../../../packages/core/src/test-util.js";
import { LogBuffer } from "./log-buffer.js";

test("lines are written in the background in order, a burst at once, and what is left on flushSync", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "kesher-log-")), "main.log");
  const log = new LogBuffer(file, 20, 3);
  log.push("a\n");
  assert.equal(await readFile(file, "utf8").catch(() => ""), "", "nothing written synchronously");
  await waitFor(async () => (await readFile(file, "utf8").catch(() => "")) !== ""); // polled: a fixed sleep is too short on a slow runner
  assert.equal(await readFile(file, "utf8"), "a\n");
  log.push("b\n");
  log.push("c\n");
  log.push("d\n");
  await log.flush();
  assert.equal(await readFile(file, "utf8"), "a\nb\nc\nd\n", "a burst of maxLines goes out at once");
  log.push("exit 0\n");
  log.flushSync();
  assert.equal(await readFile(file, "utf8"), "a\nb\nc\nd\nexit 0\n");
});
