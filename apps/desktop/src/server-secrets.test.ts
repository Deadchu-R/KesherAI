import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { blobsIn, hybridBox, keySeal, keyUnseal, OS_STORE_LIMIT, osSealUsable, sealedBlobs } from "./server-secrets.js";
import { revive, wantSeparateProcess } from "./server-protocol.js";
import { autoUpdateOnce, type AutoUpdateState } from "./auto-update.js";

test("the server key seals and opens; another key or a changed text fails", () => {
  const key = randomBytes(32);
  const sealed = keySeal(key, "sk-secret");
  assert.match(sealed, /^k1:/);
  assert.notEqual(keySeal(key, "sk-secret"), sealed, "a new nonce each time");
  assert.equal(keyUnseal(key, sealed), "sk-secret");
  assert.throws(() => keyUnseal(randomBytes(32), sealed));
  assert.throws(() => keyUnseal(key, `${sealed.slice(0, -4)}AAAA`));
});

test("envelope: a 4,096-byte secret seals and opens; the system store only ever gets the small key (no error 1783)", () => {
  // A system store with Credential Manager's limit: a bigger blob fails the way Windows does (error 1783).
  const store = new Map<string, string>();
  const osPut = (name: string, blob: string) => {
    if (Buffer.byteLength(blob) > OS_STORE_LIMIT) throw new Error("1783: The stub received bad data.");
    store.set(name, blob);
  };
  const payload = randomBytes(3072).toString("base64"); // 4,096 bytes
  assert.equal(Buffer.byteLength(payload), 4096);
  assert.throws(() => osPut("whole", payload), /1783/, "the payload itself would not fit");
  const key = randomBytes(32);
  osPut("server-key", key.toString("base64"));
  const sealed = hybridBox({ key: Buffer.from(store.get("server-key") ?? "", "base64"), legacyUnseal: () => { throw new Error("no"); } }).seal(payload);
  assert.equal(keyUnseal(key, sealed), payload);
});

test("system sealing: refused when missing, and on Linux without a real keyring (basic_text)", () => {
  assert.equal(osSealUsable({ platform: "win32", available: true }), true);
  assert.equal(osSealUsable({ platform: "darwin", available: true }), true);
  assert.equal(osSealUsable({ platform: "win32", available: false }), false);
  assert.equal(osSealUsable({ platform: "linux", available: true, backend: "gnome_libsecret" }), true);
  assert.equal(osSealUsable({ platform: "linux", available: true, backend: "kwallet5" }), true);
  assert.equal(osSealUsable({ platform: "linux", available: true, backend: "basic_text" }), false);
  assert.equal(osSealUsable({ platform: "linux", available: true, backend: "unknown" }), false);
  assert.equal(osSealUsable({ platform: "linux", available: true }), false);
});

test("server process box: seals with the key, opens both kinds; an unknown old text throws", () => {
  const key = randomBytes(32);
  const opened = new Map([["OLDBLOB", "old-secret"]]);
  const box = hybridBox({ key, legacyUnseal: (t) => { const p = opened.get(t); if (p === undefined) throw new Error("no"); return p; } });
  const s = box.seal("new-secret");
  assert.match(s, /^k1:/);
  assert.equal(box.unseal(s), "new-secret");
  assert.equal(box.unseal("OLDBLOB"), "old-secret");
  assert.throws(() => box.unseal("OTHER"));
});

test("window process box: keeps sealing the old way, and opens what the server process sealed", () => {
  const key = randomBytes(32);
  const legacy = { seal: (t: string) => `L(${t})`, unseal: (t: string) => t.slice(2, -1) };
  const box = hybridBox({ key, legacySeal: legacy.seal, legacyUnseal: legacy.unseal });
  assert.equal(box.seal("a"), "L(a)");
  assert.equal(box.unseal("L(a)"), "a");
  assert.equal(box.unseal(keySeal(key, "from-server")), "from-server");
  assert.throws(() => hybridBox({ legacyUnseal: legacy.unseal }).unseal(keySeal(key, "x")), /server key/);
});

test("old sealed texts are found in the files that hold secrets, not the server key's", async () => {
  const files: Record<string, string> = {
    [join("/d", "config.json")]: JSON.stringify({ a: "enc:v1:QUJDREVGR0hJSktMTU5PUA==", b: "enc:v1:k1:AAAA", c: "plain" }),
    [join("/d", "mcp-auth.json")]: JSON.stringify({ v: 2, sealed: "enc:v1:WllYV1ZVVFNSUVBPTk1MSw==" }),
    [join("/d", "extensions", "x", "extension.json")]: JSON.stringify({ sealed: { k: "enc:v1:QUJDREVGR0hJSktMTU5PUA==" } }),
  };
  const blobs = await sealedBlobs("/d", async (f) => {
    const t = files[f];
    if (t === undefined) throw new Error("missing");
    return t;
  }, async (d) => (d === join("/d", "extensions") ? ["x"] : []));
  assert.deepEqual(blobs.sort(), ["QUJDREVGR0hJSktMTU5PUA==", "WllYV1ZVVFNSUVBPTk1MSw=="]);
  assert.deepEqual(blobsIn("nothing here"), []);
});

test("revive turns copied Uint8Arrays back into Buffers, a few levels deep", () => {
  const v = revive({ png: new Uint8Array([1, 2]), list: [{ image: new Uint8Array([3]) }], n: 1 });
  assert.ok(Buffer.isBuffer(v.png));
  assert.ok(Buffer.isBuffer(v.list[0]!.image));
  assert.equal(v.n, 1);
  assert.equal(revive(undefined), undefined);
});

test("separate process: on by default, off by the setting or the one-run switch", () => {
  assert.equal(wantSeparateProcess(undefined, {}), true);
  assert.equal(wantSeparateProcess({ server: { separateProcess: true } }, {}), true);
  assert.equal(wantSeparateProcess({ server: { separateProcess: false } }, {}), false);
  assert.equal(wantSeparateProcess({}, { KESHER_SERVER_INPROCESS: "1" }), false);
});

test("auto update: a new version is downloaded with auto set during it; nothing when one waits", async () => {
  let running = false;
  let autoDuringApply: boolean | undefined;
  const state: AutoUpdateState = { auto: false, notes: [] };
  const updater = {
    status: () => ({ running }),
    check: async () => ({ newCommits: [{ subject: "Faster" }], latestVersion: "0.6.999" }),
    apply: async () => {
      autoDuringApply = state.auto;
      running = true;
      setTimeout(() => (running = false), 5);
      return {};
    },
  };
  await autoUpdateOnce(updater, state, () => false, (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 2))));
  assert.equal(autoDuringApply, true);
  assert.equal(state.auto, false);
  assert.equal(state.latestSeen, "0.6.999");
  assert.deepEqual(state.notes, ["Faster"]);
  let checked = false;
  await autoUpdateOnce({ ...updater, check: async () => ((checked = true), { newCommits: [] }) }, state, () => true);
  assert.equal(checked, false);
});
