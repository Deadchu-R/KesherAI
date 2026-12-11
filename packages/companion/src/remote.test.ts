import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { generateHubKeys, openEnvelope, sealMessage } from "../../shared/src/hub-crypto.js";
import { makeCompanionCmd, type CompanionEnvelope } from "./companion-remote.js";
import { waitFor } from "../../core/src/test-util.js";
import { CompanionRemote, cleanHubAddress } from "./remote.js";

const NOW = 1_800_000_000_000;

test("the Companion's copy of companion-remote.ts equals the shared file", async () => {
  assert.equal(await readFile(join(import.meta.dirname, "companion-remote.ts"), "utf8"), await readFile(join(import.meta.dirname, "../../shared/src/companion-remote.ts"), "utf8"));
});

test("hub addresses: https only, no credentials", () => {
  assert.equal(cleanHubAddress("https://hub.example.workers.dev/"), "https://hub.example.workers.dev");
  assert.equal(cleanHubAddress("http://hub.example.com"), undefined);
  assert.equal(cleanHubAddress("https://u:p@hub.example.com"), undefined);
  assert.equal(cleanHubAddress("http://127.0.0.1:8787"), "http://127.0.0.1:8787");
});

/** A tiny pretend hub: pairing, the poll queue, and what the Companion sent back. */
function fakeHub(phoneId: string, phonePublic: string) {
  const hub = { queue: [] as CompanionEnvelope[], got: [] as CompanionEnvelope[], acked: [] as string[], companionKey: "", deviceId: "comp1" };
  const f = (async (url: string, init: { body: string }) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body) as { publicKey?: string; ack?: string[]; out?: CompanionEnvelope[] };
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (path === "/api/pair/start") return (hub.companionKey = body.publicKey!), json({ code: "ABC-123", pollSecret: "s", expiresIn: 300 });
    if (path === "/api/pair/poll") return json({ status: "paired", deviceId: hub.deviceId, token: "kh_tok" });
    if (path === "/api/companion/poll") {
      hub.acked.push(...(body.ack ?? []));
      hub.got.push(...(body.out ?? []));
      const envs = hub.queue.filter((e) => !hub.acked.includes(e.id));
      return json({ envs, phones: [{ id: phoneId, publicKey: phonePublic }], rotateDue: false });
    }
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { hub, f };
}

test("pair, then a sealed command runs once, is answered sealed, and a replay does nothing", async () => {
  const phone = await generateHubKeys(true);
  const { hub, f } = fakeHub("phone1", phone.publicKey);
  const dir = mkdtempSync(join(tmpdir(), "kesher-remote-"));
  const file = join(dir, "companion-hub.json");
  const ran: string[] = [];
  const now = NOW;
  const r = new CompanionRemote({ file, defaultUrl: async () => "https://hub.example.workers.dev", fetch: f, now: () => now, run: async (n) => (ran.push(n), { ok: true, say: { he: "הופעל", en: "Started" } }) });
  const p = await r.pair();
  assert.equal(p.code, "ABC-123");
  assert.match(p.fingerprint, /^\d{3} \d{3}$/);
  // The pairing finishes in the background and is saved just after: polled, not a fixed sleep.
  await waitFor(async () => r.status().linked && (await stat(file).then(() => true, () => false)));
  assert.equal(r.status().linked, true);
  assert.equal((await stat(file)).mode & 0o077 && process.platform !== "win32" ? "open" : "private", "private");
  r.stop();

  const env = await sealMessage({ from: "phone1", to: "comp1", kind: "companion_cmd" }, makeCompanionCmd("companion-open", "cmd1", now), phone.privateKey, hub.companionKey);
  hub.queue.push(env as unknown as CompanionEnvelope);
  // The pairing's own first poll may still hold the busy flag (pollOnce answers false then): try again until it takes.
  let got = false;
  await waitFor(async () => (got = await r.pollOnce()));
  assert.equal(got, true);
  assert.deepEqual(ran, ["start"]);
  assert.equal(hub.got.length, 1);
  const body = await openEnvelope(hub.got[0] as never, phone.privateKey, hub.companionKey);
  assert.deepEqual(body, { type: "companion_result", cmdId: "cmd1", ok: true, he: "הופעל", en: "Started" });
  // The hub hands the same envelope again (a replay): acknowledged, not run.
  hub.acked.length = 0;
  hub.got.length = 0;
  await r.pollOnce();
  assert.deepEqual(ran, ["start"]);
  const second = await openEnvelope(hub.got[0] as never, phone.privateKey, hub.companionKey);
  assert.equal((second as { ok: boolean }).ok, false);
  r.stop();
});

test("a command from a key that is not the pinned phone's gets no answer and runs nothing", async () => {
  const phone = await generateHubKeys(true);
  const evil = await generateHubKeys(true);
  const { hub, f } = fakeHub("phone1", phone.publicKey);
  const dir = mkdtempSync(join(tmpdir(), "kesher-remote-"));
  const ran: string[] = [];
  const r = new CompanionRemote({ file: join(dir, "c.json"), defaultUrl: async () => "https://hub.example.workers.dev", fetch: f, now: () => NOW, run: async (n) => (ran.push(n), { ok: true, say: { he: "", en: "" } }) });
  await r.pair();
  await waitFor(() => r.status().linked); // the pairing finishes in the background; polled, not a fixed sleep
  r.stop();
  const forged = await sealMessage({ from: "phone1", to: "comp1", kind: "companion_cmd" }, makeCompanionCmd("companion-stop", "bad1", NOW), evil.privateKey, hub.companionKey);
  hub.queue.push(forged as unknown as CompanionEnvelope);
  await r.pollOnce();
  assert.deepEqual(ran, []);
  assert.equal(hub.got.length, 0);
});

test("the state is saved before a command runs, and the rate limit survives a restart of the Companion", async () => {
  const phone = await generateHubKeys(true);
  const { hub, f } = fakeHub("phone1", phone.publicKey);
  const dir = mkdtempSync(join(tmpdir(), "kesher-remote-"));
  const file = join(dir, "c.json");
  const ran: string[] = [];
  const savedBeforeRun: boolean[] = [];
  const make = () => new CompanionRemote({ file, defaultUrl: async () => "https://hub.example.workers.dev", fetch: f, now: () => NOW, run: async (n) => {
    const s = JSON.parse(await readFile(file, "utf8")) as { nonces: Array<[string, number]>; rate?: number[] };
    savedBeforeRun.push(s.nonces.length > ran.length && (s.rate?.length ?? 0) > ran.length);
    ran.push(n);
    return { ok: true, say: { he: "", en: "" } };
  } });
  const r = make();
  await r.pair();
  await waitFor(() => r.status().linked); // the pairing finishes in the background; polled, not a fixed sleep
  r.stop();
  const send = async (id: string) => hub.queue.push((await sealMessage({ from: "phone1", to: "comp1", kind: "companion_cmd" }, makeCompanionCmd("companion-restart", id, NOW), phone.privateKey, hub.companionKey)) as unknown as CompanionEnvelope);
  for (const id of ["a1", "a2", "a3", "a4", "a5", "a6"]) await send(id);
  // The pairing starts its own background poll only after its save, which can land after the stop above; while that
  // poll runs, pollOnce returns at once (busy). Poll until all six ran (two polls of five and one), then stop again.
  await waitFor(async () => {
    await r.pollOnce();
    return ran.length >= 6;
  });
  r.stop();
  assert.equal(ran.length, 6, "six commands fit in the window");
  assert.ok(savedBeforeRun.every(Boolean), "the replay memory and the rate count are on disk before each command runs");
  // The Companion restarts (a new object reads the file): the seventh command is still refused.
  const again = make();
  await again.load();
  hub.got.length = 0;
  await send("a7");
  await again.pollOnce();
  assert.equal(ran.length, 6);
  const answer = (await openEnvelope(hub.got[0] as never, phone.privateKey, hub.companionKey)) as { ok: boolean; en: string };
  assert.equal(answer.ok, false);
  assert.match(answer.en, /Too many commands/);
});
