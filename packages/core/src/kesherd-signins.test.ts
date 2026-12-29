import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useSecretBox } from "./config.js";
import { fileSecretBox } from "./secret-file.js";
import { readAuthStore, writeAuthStore, type SavedAuth } from "./mcp.js";
import { handOverSignIns, signedOut, stopSignIns, takeBackSignIns, type SignInStore } from "./kesherd-signins.js";

const signIn = (n: number, at = 1): SavedAuth => ({ accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresAt: n * 1000, tokenEndpoint: "https://as.example/token", clientId: "c", resource: "https://a.example/mcp", at });

/** A made-up kesherd that holds `changes` until each is said to be sealed. */
function fake(changes: Array<{ id: string; version: number; at: number | null; signIn: SavedAuth | null }> = []) {
  const sent: Array<Record<string, unknown>> = [];
  return {
    sent,
    link: async (command: Record<string, unknown>) => {
      sent.push(command);
      return command.op === "changes" ? { ok: true, changes } : { ok: true };
    },
  };
}

function app(signIns: Record<string, SavedAuth>): SignInStore & { file: string } {
  const store = {
    file: writeAuthStore({ signIns, clientSecrets: {} }),
    all: () => readAuthStore(store.file).signIns,
    put: async (id: string, value: SavedAuth | undefined) => {
      const next = store.all();
      if (value) next[id] = value;
      else delete next[id];
      store.file = writeAuthStore({ signIns: next, clientSecrets: {} });
    },
  };
  return store;
}

test("hands over, takes back a rotated token into the sealed file as it was, and says sealed only after", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-signins-"));
  useSecretBox(fileSecretBox(join(dir, "key")));
  try {
    const store = app({ a: signIn(1) });
    const k = fake([{ id: "a", version: 7, at: 1, signIn: signIn(2) }]);
    await handOverSignIns(k.link, store);
    assert.deepEqual(k.sent[0], { op: "hand", signIns: { a: signIn(1) } });
    assert.equal(await takeBackSignIns(k.link, store), 1);
    assert.deepEqual(k.sent.at(-1), { op: "sealed", id: "a", version: 7 });
    // The same file format an older release reads: sealed, no token in it.
    assert.equal(JSON.parse(store.file).v, 2);
    assert.ok(!store.file.includes("refresh-2"));
    assert.equal(store.all().a!.refreshToken, "refresh-2");

    const failing = { ...app({ a: signIn(1) }), put: async () => Promise.reject(new Error("disk full")) };
    const k2 = fake([{ id: "a", version: 8, at: 1, signIn: signIn(2) }]);
    await assert.rejects(takeBackSignIns(k2.link, failing));
    assert.ok(!k2.sent.some((c) => c.op === "sealed"), "asked again next time");
  } finally {
    useSecretBox(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("a change of a sign-in the app no longer has is dropped; a refused one is forgotten; a newer copy stays", async () => {
  const store = app({ again: signIn(5, 2), lost: signIn(1), newer: signIn(9) });
  const k = fake([
    { id: "gone", version: 1, at: 1, signIn: signIn(2) },
    { id: "again", version: 2, at: 1, signIn: null },
    { id: "lost", version: 3, at: 1, signIn: null },
    { id: "newer", version: 4, at: 1, signIn: signIn(2) },
  ]);
  assert.equal(await takeBackSignIns(k.link, store), 1);
  assert.deepEqual(Object.keys(store.all()).sort(), ["again", "newer"]);
  assert.equal(store.all().newer!.refreshToken, "refresh-9");
  assert.equal(k.sent.filter((c) => c.op === "sealed").length, 4);
});

test("Stop takes back first and stops even when that fails; a sign-out is told", async () => {
  const k = fake();
  await stopSignIns(k.link, app({}));
  assert.deepEqual(k.sent.map((c) => c.op), ["changes", "stop"]);
  const sent: unknown[] = [];
  await stopSignIns(async (c) => {
    sent.push(c.op);
    if (c.op === "changes") throw new Error("closed");
    return {};
  }, app({}));
  assert.deepEqual(sent, ["changes", "stop"]);
  await signedOut(k.link, "a");
  assert.deepEqual(k.sent.at(-1), { op: "signOut", id: "a" });
});
