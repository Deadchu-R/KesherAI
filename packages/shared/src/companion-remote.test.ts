import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkCompanionCmd,
  CompanionNonces,
  CompanionRateLimit,
  COMPANION_ACTIONS,
  COMPANION_ACTION_COMMAND,
  COMPANION_CMD_LIFE_MS,
  COMPANION_MAX_AHEAD_MS,
  COMPANION_RATE_MAX,
  generateCompanionKeys,
  importCompanionKeys,
  makeCompanionCmd,
  nextPollDelay,
  openCompanionEnvelope,
  parseCompanionCmd,
  parseCompanionResult,
  pinPhones,
  POLL_FAIL_MAX_MS,
  POLL_IDLE_MAX_MS,
  POLL_MIN_MS,
  sealCompanionBody,
} from "./companion-remote.js";
import { generateHubKeys, openEnvelope, sealMessage } from "./hub-crypto.js";
import { parseSealedBody } from "./hub-protocol.js";

const NOW = 1_800_000_000_000;

test("every allowed action maps to a Companion command, and only those parse", () => {
  for (const a of COMPANION_ACTIONS) assert.ok(COMPANION_ACTION_COMMAND[a]);
  const ok = makeCompanionCmd("companion-open", "abc123", NOW);
  assert.deepEqual(parseCompanionCmd(ok), ok);
  for (const bad of [null, {}, { ...ok, action: "companion-format-disk" }, { ...ok, action: "stop" }, { ...ok, cmdId: "has space" }, { ...ok, exp: "soon" }, { ...ok, type: "command" }]) {
    assert.equal(parseCompanionCmd(bad), null);
  }
});

test("a result body is shortened and checked", () => {
  const r = parseCompanionResult({ type: "companion_result", cmdId: "a1", ok: true, he: "א".repeat(500), en: "x" });
  assert.equal(r?.he.length, 200);
  assert.equal(parseCompanionResult({ type: "companion_result", cmdId: "bad id", ok: true }), null);
});

test("expiry: past and far-future expiries are refused", () => {
  const n = new CompanionNonces();
  const l = new CompanionRateLimit();
  assert.equal(checkCompanionCmd(makeCompanionCmd("companion-open", "a1", NOW), NOW + 1000, n, l), null);
  assert.equal(checkCompanionCmd({ ...makeCompanionCmd("companion-open", "a2", NOW), exp: NOW - 1 }, NOW, n, l), "expired");
  assert.equal(checkCompanionCmd(makeCompanionCmd("companion-open", "a3", NOW), NOW + COMPANION_CMD_LIFE_MS + 1, n, l), "expired");
  assert.equal(checkCompanionCmd({ ...makeCompanionCmd("companion-open", "a4", NOW), exp: NOW + COMPANION_MAX_AHEAD_MS + 1 }, NOW, n, l), "too-far");
});

test("replay: the same command id runs once, also after a save and reload", () => {
  const n = new CompanionNonces();
  const l = new CompanionRateLimit();
  const c = makeCompanionCmd("companion-repair", "r1", NOW);
  assert.equal(checkCompanionCmd(c, NOW, n, l), null);
  assert.equal(checkCompanionCmd(c, NOW + 5, n, l), "replay");
  const again = new CompanionNonces(n.snapshot());
  assert.equal(checkCompanionCmd(c, NOW + 10, again, new CompanionRateLimit()), "replay");
  // After it expired the id is forgotten (and an expired command is refused anyway).
  assert.equal(again.first("r1", NOW + 1, NOW + COMPANION_CMD_LIFE_MS + 10), true);
});

test("a refused command is not remembered or counted", () => {
  const n = new CompanionNonces();
  const l = new CompanionRateLimit(1, 1000);
  assert.equal(checkCompanionCmd({ ...makeCompanionCmd("companion-open", "e1", NOW), exp: NOW - 5 }, NOW, n, l), "expired");
  assert.equal(checkCompanionCmd(makeCompanionCmd("companion-open", "e1", NOW), NOW, n, l), null);
});

test("rate limit: at most N commands per window, then free again", () => {
  const n = new CompanionNonces();
  const l = new CompanionRateLimit();
  for (let i = 0; i < COMPANION_RATE_MAX; i++) assert.equal(checkCompanionCmd(makeCompanionCmd("companion-stop", `s${i}`, NOW), NOW + i, n, l), null);
  assert.equal(checkCompanionCmd(makeCompanionCmd("companion-stop", "sx", NOW), NOW + 100, n, l), "rate");
  assert.equal(checkCompanionCmd(makeCompanionCmd("companion-stop", "sy", NOW + 11 * 60_000), NOW + 11 * 60_000, n, l), null);
});

test("nonce memory stays small", () => {
  const n = new CompanionNonces([], 3);
  for (let i = 0; i < 10; i++) n.first(`n${i}`, NOW + 1000 + i, NOW);
  assert.equal(n.snapshot().length, 3);
});

test("poll backoff: short after activity, grows to a minute idle, doubles to ten minutes on failure", () => {
  assert.equal(nextPollDelay({ idle: 0, failures: 0 }, 0.5), POLL_MIN_MS);
  assert.ok(nextPollDelay({ idle: 3, failures: 0 }, 0.5) > POLL_MIN_MS);
  assert.equal(nextPollDelay({ idle: 99, failures: 0 }, 0.5), POLL_IDLE_MAX_MS);
  assert.equal(nextPollDelay({ idle: 0, failures: 1 }, 0.5), 30_000);
  assert.equal(nextPollDelay({ idle: 0, failures: 2 }, 0.5), 60_000);
  assert.equal(nextPollDelay({ idle: 0, failures: 50 }, 0.5), POLL_FAIL_MAX_MS);
  assert.ok(nextPollDelay({ idle: 0, failures: 0 }, 0) < nextPollDelay({ idle: 0, failures: 0 }, 1));
});

test("phone keys are pinned on first sight; a swapped or unlisted phone is not trusted", () => {
  const first = pinPhones([{ id: "p1", publicKey: "K1" }], {});
  assert.deepEqual(first.trusted, { p1: "K1" });
  const swapped = pinPhones([{ id: "p1", publicKey: "EVIL" }, { id: "p2", publicKey: "K2" }], first.pins);
  assert.deepEqual(swapped.trusted, { p2: "K2" });
  assert.deepEqual(swapped.changed, ["p1"]);
  assert.equal(swapped.pins.p1, "K1");
  assert.deepEqual(pinPhones([], swapped.pins).trusted, {});
});

test("sealing: the phone's hub-crypto envelope opens in the Companion, and the result opens on the phone", async () => {
  const phone = await generateHubKeys(true);
  const comp = await generateCompanionKeys();
  const cmd = makeCompanionCmd("companion-update", "c1", NOW);
  const env = await sealMessage({ from: "phone1", to: "comp1", kind: "companion_cmd" }, cmd, phone.privateKey, comp.publicKey);
  assert.equal(env.ttl, 300);
  assert.deepEqual(parseCompanionCmd(await openCompanionEnvelope(env, comp.privateKey, phone.publicKey)), cmd);
  // The hub (or anyone) cannot read, forge or redirect it.
  const other = await generateCompanionKeys();
  await assert.rejects(openCompanionEnvelope(env, other.privateKey, phone.publicKey));
  await assert.rejects(openCompanionEnvelope(env, comp.privateKey, other.publicKey));
  await assert.rejects(openCompanionEnvelope({ ...env, to: "comp2" }, comp.privateKey, phone.publicKey));
  await assert.rejects(openCompanionEnvelope({ ...env, id: "other" }, comp.privateKey, phone.publicKey));
  const result = { type: "companion_result" as const, cmdId: "c1", ok: true, he: "בוצע", en: "Done" };
  const back = await sealCompanionBody({ from: "comp1", to: "phone1", kind: "companion_result" }, result, comp.privateKey, phone.publicKey);
  assert.deepEqual(await openEnvelope(back as never, phone.privateKey, comp.publicKey), result);
});

test("the Companion's saved key loads again and the hub protocol accepts both bodies", async () => {
  const k = await generateCompanionKeys();
  assert.equal((await importCompanionKeys(k.jwk)).publicKey, k.publicKey);
  assert.deepEqual(parseSealedBody(makeCompanionCmd("companion-open", "z1", NOW), "companion_cmd"), makeCompanionCmd("companion-open", "z1", NOW));
  assert.equal(parseSealedBody(makeCompanionCmd("companion-open", "z1", NOW), "command"), null);
});
