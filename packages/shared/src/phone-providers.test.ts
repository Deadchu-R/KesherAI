import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import test from "node:test";

import { ownToStore, applyPcSnapshot, handToApp, mergeProviders, migrateLegacyProviders, parseStoredSnapshot, unconfirmedPcProviders, type PcSnapshot, type ProvidersBridge, adoptPcProviders, askWithCurrentKey, followKeyRedirect, type PhoneProvider } from "./phone-providers.js";

const key = (n: number) => `sk-test-key-${n}-0000`;
const item = (id: string, n = 1) => ({ id, type: "openai-compatible", name: id, baseUrl: "https://api.example.com/v1", apiKey: key(n) });

test("a snapshot is validated, and a newer one replaces the kept one", () => {
  const a = applyPcSnapshot(undefined, [item("openai"), { id: "bad id", apiKey: "x" }, item("http-only")], 10);
  assert.equal(a.changed, true);
  assert.deepEqual(a.next?.items.map((p) => p.id), ["openai", "http-only"]);
  const b = applyPcSnapshot(a.next, [item("groq", 2)], 20);
  assert.deepEqual(b.next?.items.map((p) => p.id), ["groq"]);
});

test("a stale message changes nothing, not even an empty one", () => {
  const kept: PcSnapshot = { items: [item("openai") as never], at: 50 };
  assert.deepEqual(applyPcSnapshot(kept, [], 40), { next: kept, changed: false });
  assert.deepEqual(applyPcSnapshot(kept, [item("x") as never], 49), { next: kept, changed: false });
});

test("an empty list wipes the kept snapshot (the PC turned the switch off)", () => {
  const kept: PcSnapshot = { items: [item("openai") as never], at: 50 };
  assert.deepEqual(applyPcSnapshot(kept, [], 60), { next: undefined, changed: true });
  assert.equal(applyPcSnapshot(kept, "junk", 60).next, undefined);
});

test("the chat list: own providers, the PC's over the same id, lent ones marked", () => {
  const own = [item("openai", 1), item("mine", 2)] as never[];
  const pc: PcSnapshot = { items: [item("openai", 9) as never], at: 1 };
  const all = mergeProviders(own, pc);
  assert.deepEqual(all.map((p) => [p.id, p.apiKey, p.fromPc === true]), [["mine", key(2), false], ["openai", key(9), true]]);
  assert.deepEqual(mergeProviders(own, undefined).map((p) => p.id), ["openai", "mine"]);
});

test("the old plaintext list moves into the secure one without overwriting it", () => {
  const secure = [item("openai", 1)] as never[];
  const out = migrateLegacyProviders(secure, JSON.stringify([item("openai", 2), item("groq", 3)]));
  assert.deepEqual(out.map((p) => [p.id, p.apiKey]), [["openai", key(1)], ["groq", key(3)]]);
  assert.deepEqual(migrateLegacyProviders([], "not json"), []);
  // The user's own providers keep their own address (even plain http) and id: nothing valid is lost in the move.
  const mine = JSON.stringify([{ id: "My_Ollama", type: "openai-compatible", name: "Mine", baseUrl: "http://10.0.0.2:11434/v1", apiKey: "k" }, { id: "", apiKey: "z" }]);
  assert.deepEqual(migrateLegacyProviders([], mine).map((p) => p.id), ["My_Ollama"]);
});

test("stored text that is malformed reads as nothing", () => {
  assert.equal(parseStoredSnapshot("{"), undefined);
  assert.equal(parseStoredSnapshot(JSON.stringify({ items: [], at: 1 })), undefined);
});

function fake() {
  const calls: string[] = [];
  const bridge: ProvidersBridge = {
    async providersPcSet({ json }) { calls.push(`set:${parseStoredSnapshot(json)?.items.length}`); },
    async providersPcWipe() { calls.push("wipe"); },
  };
  return { calls, bridge };
}

test("handing over: a list is stored, an empty list or unpair wipes, no app or a refusal is false", async () => {
  const { calls, bridge } = fake();
  assert.equal(await handToApp(bridge, { items: [item("openai") as never], at: 1 }), true);
  assert.equal(await handToApp(bridge, applyPcSnapshot(undefined, [], 2).next), true);
  assert.equal(await handToApp(bridge, undefined), true);
  assert.deepEqual(calls, ["set:1", "wipe", "wipe"]);
  assert.equal(await handToApp(undefined, undefined), false);
  assert.equal(await handToApp({ providersPcSet: async () => { throw new Error("no"); }, providersPcWipe: async () => { throw new Error("no"); } }, undefined), false);
});

test("the PC's lent provider at an unknown address waits for confirmation; known hosts and hosts the user already uses are fine", () => {
  const evil = { id: "evil", type: "openai-compatible", name: "E", baseUrl: "https://attacker.example/v1", apiKey: key(1) } as never;
  const known = item("openrouter", 2) as never;
  const pc: PcSnapshot = { items: [evil, { ...(known as object), baseUrl: "https://openrouter.ai/api/v1" } as never], at: 1 };
  assert.deepEqual(unconfirmedPcProviders([], pc).map((p) => p.id), ["evil"]);
  assert.deepEqual(mergeProviders([], pc).map((p) => p.id), ["openrouter"], "no key is used at the unknown address");
  const mine = [{ id: "mine", type: "openai-compatible", name: "M", baseUrl: "https://attacker.example/other", apiKey: "k" }] as never[];
  assert.deepEqual(unconfirmedPcProviders(mine, pc), [], "a host the user already uses is not new");
});

test("a wipe hands the message time to the app as the tombstone; an unpair wipe hands none", async () => {
  const seen: unknown[] = [];
  const bridge = { async providersPcSet() {}, async providersPcWipe(o?: { at?: number }) { seen.push(o); } } as ProvidersBridge;
  await handToApp(bridge, undefined, 77);
  await handToApp(bridge, undefined);
  assert.deepEqual(seen, [{ at: 77 }, undefined]);
});

test("only an https address at a known host is trusted; look-alike, userinfo, scheme-relative, http and port variants wait", () => {
  const at = (baseUrl: string) => ({ ...(item("openrouter", 2) as object), id: "x", baseUrl }) as never;
  const wait = (u: string, own: never[] = []) => unconfirmedPcProviders(own, { items: [at(u)], at: 1 }).length === 1;
  for (const u of ["https://api.openai.com.evil.com/v1", "https://api.openai.com@evil.com/v1", "//evil.com/v1", "http://api.openai.com/v1", "https://api.openai.com:8443/v1", "not a url", "https://"]) {
    assert.ok(wait(u), u);
  }
  assert.ok(!wait("https://api.openai.com/v1"));
  const blank = [{ id: "b", type: "openai-compatible", name: "B", baseUrl: "", apiKey: "k" }] as never[];
  assert.ok(wait("//evil.com/v1", blank), "an own provider with an empty address trusts nothing");
});

test("a key replaced on the PC: a refused phone copy is replaced and asked again; a fake service says which and what to do", async () => {
  const srv = createServer((q, r) => {
    if (q.headers.authorization === "Bearer new-key-12345") return void r.end("ok");
    r.writeHead(401).end('{"error":{"message":"Invalid or revoked API key"}}');
  });
  await new Promise<void>((done) => srv.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`;
  const ask = async (p: PhoneProvider): Promise<string> => {
    const res = await fetch(`${base}/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${p.apiKey}` } });
    if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status });
    return res.text();
  };
  const stale: PhoneProvider = { id: "ghostcli", type: "openai-compatible", name: "GhostCLI", baseUrl: base, apiKey: "old-key-12345" };
  const current = { ...stale, apiKey: "new-key-12345" };
  try {
    assert.equal(await askWithCurrentKey(stale, ask, async () => current, false), "ok");
    await assert.rejects(askWithCurrentKey(stale, ask, async () => undefined, false), /GhostCLI rejected the key \(401\).*Sync with my computer/);
    await assert.rejects(askWithCurrentKey(stale, ask, async () => { throw new Error("PC off"); }, true), /GhostCLI דחה את המפתח/);
  } finally {
    srv.close();
  }
});

test("syncing refreshes a copy taken from the PC, keeps a key typed on the phone, and adds new ones", () => {
  const p = (id: string, apiKey: string, typed?: true): PhoneProvider => ({ id, type: "openai-compatible", name: id, apiKey, ...(typed ? { typed } : {}) });
  const got = adoptPcProviders([p("ghostcli", "old-key-12345"), p("openai", "my-key-12345", true)], [p("ghostcli", "new-key-12345"), p("openai", "pc-key-12345"), p("groq", "gq-key-12345")]);
  assert.deepEqual(got.list.map((x) => x.apiKey), ["new-key-12345", "my-key-12345", "gq-key-12345"]);
  assert.deepEqual([got.added, got.updated], [1, 1]);
});

test("a 307 is followed with the key only inside the same service", async () => {
  const run = async (location: string): Promise<string[]> => {
    const asked: string[] = [];
    await followKeyRedirect("https://ghostcli.cloud/v1/chat/completions", async (to) => {
      asked.push(new URL(to).host);
      return asked.length === 1 ? { status: 307, headers: { Location: location } } : { status: 200 };
    });
    return asked;
  };
  assert.deepEqual(await run("https://us-server-1.ghostcli.cloud/v1/chat/completions"), ["ghostcli.cloud", "us-server-1.ghostcli.cloud"]);
  assert.deepEqual(await run("https://evil.example/v1"), ["ghostcli.cloud"]);
  assert.deepEqual(await run("http://us-server-1.ghostcli.cloud/v1"), ["ghostcli.cloud"]);
});

test("saving the list keeps the own key a lent one hides, and keeps a confirmed lent one", () => {
  const own = [item("openai", 1), item("groq", 2)];
  const pc: PcSnapshot = { items: [item("openai", 9) as never], at: 1 };
  // Removing groq: the own openai key, hidden by the PC's, stays.
  const left = mergeProviders(own, pc).filter((p) => p.id !== "groq");
  assert.deepEqual(ownToStore(own, left).map((p) => [p.id, p.apiKey]), [["openai", key(1)]]);
  // Confirming a lent connection at an unknown address while an own one has the same id: the confirmed one is stored once.
  const odd: PcSnapshot = { items: [{ ...item("openai", 9), baseUrl: "https://proxy.example.net/v1" } as never], at: 2 };
  const confirmed = ownToStore(own, [...mergeProviders(own, odd), odd.items[0]!]);
  assert.deepEqual(confirmed.filter((p) => p.id === "openai").map((p) => p.apiKey), [key(9)]);
  assert.equal(unconfirmedPcProviders(confirmed, odd).length, 0);
});
