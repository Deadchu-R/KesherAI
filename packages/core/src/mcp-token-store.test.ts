import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWriter, diskIsNewer, TokenRefreshGate } from "./mcp-token-store.js";

/** A service that rotates refresh tokens: each works once, a spent one is refused. */
function rotatingService() {
  let n = 1;
  const valid = new Set(["r1"]);
  return {
    calls: 0,
    refused: 0,
    async refresh(token: string): Promise<{ access: string; refresh: string }> {
      this.calls++;
      await new Promise((r) => setTimeout(r, 20));
      if (!valid.delete(token)) {
        this.refused++;
        throw new Error("invalid_grant");
      }
      n++;
      valid.add(`r${n}`);
      return { access: `a${n}`, refresh: `r${n}` };
    },
  };
}

test("token refresh gate: concurrent callers share one refresh, the rotated token is saved before anyone goes on", async () => {
  const service = rotatingService();
  const gate = new TokenRefreshGate();
  let saved = { access: "a1", refresh: "r1" };
  let disk = { ...saved };
  const order: string[] = [];
  const renew = async () => {
    const t = await service.refresh(saved.refresh);
    saved = t;
    await new Promise((r) => setTimeout(r, 10));
    disk = { ...t };
    order.push("saved");
    return true;
  };
  const callers = Array.from({ length: 10 }, (_, i) =>
    gate.refresh("hub", { current: () => saved.access, stale: "a1", renew }).then((ok) => {
      order.push(`caller ${i}`);
      assert.equal(disk.refresh, "r2", "the rotated token is on disk before a caller goes on");
      return ok;
    }),
  );
  assert.deepEqual(await Promise.all(callers), Array(10).fill(true));
  assert.equal(service.calls, 1);
  assert.equal(service.refused, 0);
  assert.equal(order[0], "saved");
  assert.equal(gate.running, 0);
  // A late caller whose 401 came with the old access token: someone renewed meanwhile, so no refresh.
  assert.equal(await gate.refresh("hub", { current: () => saved.access, stale: "a1", renew }), true);
  assert.equal(service.calls, 1);
  // A real 401 on the current token refreshes again, with the rotated refresh token.
  assert.equal(await gate.refresh("hub", { current: () => saved.access, stale: "a2", renew }), true);
  assert.deepEqual([service.calls, service.refused, saved.refresh], [2, 0, "r3"]);
});

test("token refresh gate: servers refresh on their own; a failed refresh is shared and the next try runs again", async () => {
  const gate = new TokenRefreshGate();
  let runs = 0;
  const slow = (ok: boolean) => async () => {
    runs++;
    await new Promise((r) => setTimeout(r, 10));
    if (!ok) throw new Error("down");
    return true;
  };
  const [x, y] = await Promise.all([gate.refresh("a", { current: () => "t", renew: slow(true) }), gate.refresh("b", { current: () => "t", renew: slow(true) })]);
  assert.deepEqual([x, y, runs], [true, true, 2]);
  const failing = [gate.refresh("a", { current: () => "t", renew: slow(false) }), gate.refresh("a", { current: () => "t", renew: slow(false) })];
  for (const p of failing) await assert.rejects(p, /down/);
  assert.equal(runs, 3);
  assert.equal(await gate.refresh("a", { current: () => "t", renew: slow(true) }), true);
  assert.equal(runs, 4);
});

test("diskIsNewer: only a different refresh token that lasts longer wins", () => {
  assert.equal(diskIsNewer({ refreshToken: "r1", expiresAt: 100 }, { refreshToken: "r2", expiresAt: 200 }), true);
  assert.equal(diskIsNewer({ refreshToken: "r1", expiresAt: 100 }, { refreshToken: "r1", expiresAt: 200 }), false);
  assert.equal(diskIsNewer({ refreshToken: "r2", expiresAt: 200 }, { refreshToken: "r1", expiresAt: 100 }), false, "an older copy on disk is not taken");
  assert.equal(diskIsNewer({ refreshToken: "r1" }, undefined), false);
  assert.equal(diskIsNewer({ refreshToken: "r1" }, { expiresAt: 500 }), false);
});

test("atomicWriter: saves at once end with the last one, whole, and leave no temporary files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-token-store-"));
  const file = join(dir, "sub", "mcp-auth.json");
  const write = atomicWriter(file);
  const texts = Array.from({ length: 20 }, (_, i) => JSON.stringify({ v: 2, n: i, pad: "x".repeat(5000 - i * 100) }));
  await Promise.all(texts.map((t) => write(t)));
  assert.equal(await readFile(file, "utf8"), texts[texts.length - 1]);
  assert.deepEqual(await readdir(join(dir, "sub")), ["mcp-auth.json"]);
});
