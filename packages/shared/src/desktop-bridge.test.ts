import { test } from "node:test";
import assert from "node:assert/strict";
import { ApprovalGate, encodeSse, fingerprintMatches, pairingUri, parseAgUiEvent, parsePairingUri, pruneUiTree, type UiNode } from "./desktop-bridge.js";

const fp = "ab".repeat(32);
const offer = { host: "192.168.1.20", port: 47801, certSha256: fp, code: "K7Q2X9PZ", expiresAt: 1_000_000 };

test("pairing: the QR URI round-trips and pins the certificate", () => {
  const uri = pairingUri(offer);
  assert.match(uri, /^kesher-daemon:\/\/pair\?/);
  const r = parsePairingUri(uri, 999_999);
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.offer, offer);
  assert.ok(fingerprintMatches(fp, "AB:".repeat(31) + "AB"));
  assert.equal(fingerprintMatches(fp, "cd".repeat(32)), false);
  assert.equal(fingerprintMatches("", ""), false);
});

test("pairing: expired, foreign and broken QR codes are refused", () => {
  assert.deepEqual(parsePairingUri(pairingUri(offer), 1_000_000), { ok: false, why: "expired" });
  assert.deepEqual(parsePairingUri("https://example.com", 0), { ok: false, why: "not-pairing" });
  assert.deepEqual(parsePairingUri(pairingUri(offer).replace("v=1", "v=9"), 0), { ok: false, why: "version" });
  assert.deepEqual(parsePairingUri(pairingUri(offer).replace(`fp=${fp}`, "fp=zz"), 0), { ok: false, why: "bad-field" });
  assert.throws(() => pairingUri({ ...offer, code: "abc" }));
  assert.throws(() => pairingUri({ ...offer, port: 0 }));
});

test("pruneUiTree: hidden nodes go, empty wrappers lift their children, long text is cut", () => {
  const root: UiNode = {
    id: "w", role: "window", name: "Notes",
    children: [
      { id: "p1", role: "pane", children: [{ id: "b1", role: "button", name: "Save", bounds: [0, 0, 40, 20] }] },
      { id: "b2", role: "button", name: "Hidden", bounds: [0, 0, 0, 0] },
      { id: "t1", role: "text", text: "x".repeat(300) },
      { id: "off", role: "button", name: "Away", offscreen: true },
    ],
  };
  const { tree, kept, dropped } = pruneUiTree(root, { maxDepth: 10, maxNodes: 50, maxText: 20 });
  assert.ok(tree);
  assert.deepEqual(tree?.children?.map((c) => c.id), ["b1", "t1"]);
  assert.equal(tree?.children?.[1]?.text?.length, 20);
  assert.equal(kept, 3);
  assert.equal(dropped, 3);
});

test("pruneUiTree: maxNodes caps the tree and the count stays true", () => {
  const root: UiNode = { id: "r", role: "pane", children: Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, role: "button", name: `B${i}` })) };
  const { tree, kept } = pruneUiTree(root, { maxDepth: 5, maxNodes: 4, maxText: 50 });
  assert.equal(tree?.children?.length, 4);
  assert.equal(kept, 5);
});

test("AG-UI events: SSE framing and parsing", () => {
  const sse = encodeSse({ type: "RUN_STARTED", threadId: "t", runId: "r" });
  assert.equal(sse, 'event: RUN_STARTED\ndata: {"type":"RUN_STARTED","threadId":"t","runId":"r"}\n\n');
  assert.equal(parseAgUiEvent('{"type":"RUN_ERROR","message":"x"}')?.type, "RUN_ERROR");
  assert.equal(parseAgUiEvent('{"type":"EVIL"}'), null);
  assert.equal(parseAgUiEvent("not json"), null);
});

test("ApprovalGate: safe actions run, risky ones wait for one server-side approval", () => {
  const gate = new ApprovalGate(1000);
  assert.deepEqual(gate.propose({ kind: "click", nodeId: "b1" }, 0), { status: "run" });
  const p = gate.propose({ kind: "type", nodeId: "e1", text: "hello" }, 0);
  assert.equal(p.status, "interrupt");
  if (p.status !== "interrupt") return;
  const id = p.interrupt.id;
  assert.equal(gate.take(id, 1), null, "not approved yet");
  assert.equal(gate.waiting(1), 1);
  assert.ok(gate.resolve(id, true, 2));
  assert.equal(gate.resolve(id, false, 3), false, "answered once");
  assert.deepEqual(gate.take(id, 4), { kind: "type", nodeId: "e1", text: "hello" });
  assert.equal(gate.take(id, 5), null, "runs once");
});

test("ApprovalGate: denied and expired actions never run", () => {
  const gate = new ApprovalGate(1000);
  const a = gate.propose({ kind: "launch", app: "cmd" }, 0);
  const b = gate.propose({ kind: "key", key: "Enter" }, 0);
  if (a.status !== "interrupt" || b.status !== "interrupt") return assert.fail("expected interrupts");
  assert.ok(gate.resolve(a.interrupt.id, false, 1));
  assert.equal(gate.take(a.interrupt.id, 2), null);
  assert.equal(gate.resolve(b.interrupt.id, true, 1000), false, "too late");
  assert.equal(gate.take(b.interrupt.id, 1001), null);
});
