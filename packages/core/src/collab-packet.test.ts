import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPatch, checkPacket, packetPathProblem, textHash } from "./collab-packet.js";

const base = "a\nb\nc\n";
const good = () => ({
  from: "Dana",
  project: "Boss Rush",
  note: "moved the door",
  changes: [
    { kind: "patch", path: "Assets/Scripts/Door.cs", base: textHash(base), edits: [{ line: 2, remove: 1, add: ["B", "B2"] }] },
    { kind: "op", engine: "unity", scene: "Assets/Scenes/Main.unity", op: "move", target: "Door", value: { x: 1, y: 0, z: 2.5 } },
    { kind: "file", path: "Assets/Art/wall.png", sha256: "a".repeat(64), bytes: 1200 },
  ],
});

test("a good packet passes and comes out rebuilt without extra fields", () => {
  const p = good() as Record<string, unknown>;
  p.extra = "x";
  const r = checkPacket(p);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.packet.changes.length, 3);
    assert.equal("extra" in r.packet, false);
  }
});

test("bad paths are refused: absolute, escaping, backslash, drive, engine folders, programs", () => {
  for (const p of ["/etc/passwd", "../x.cs", "Assets/../../x.cs", "Assets\\a.cs", "C:/a.cs", "Library/a.cs", "Assets/Plugins/a.cs", "Assets/a.exe", "Assets/a.dll", "run.sh", "Assets//a.cs", ""])
    assert.ok(packetPathProblem(p), p);
  assert.equal(packetPathProblem("Assets/Scripts/Door.cs"), undefined);
});

test("oversize, unknown kinds, odd hashes, personal text and duplicate paths are refused", () => {
  const withChange = (c: unknown) => checkPacket({ ...good(), changes: [c] });
  assert.equal(withChange({ kind: "file", path: "Assets/a.png", sha256: "b".repeat(64), bytes: 60 * 1024 * 1024 }).ok, false);
  assert.equal(withChange({ kind: "run", cmd: "calc" }).ok, false);
  assert.equal(withChange({ kind: "patch", path: "Assets/a.cs", base: "xyz", edits: [{ line: 1, remove: 0, add: [] }] }).ok, false);
  assert.equal(withChange({ kind: "patch", path: "Assets/a.cs", base: "a".repeat(64), edits: [{ line: 1, remove: 0, add: ["x\ny"] }] }).ok, false);
  assert.equal(withChange({ kind: "op", engine: "unity", scene: "Assets/S.unity", op: "move", target: "D", value: { path: "C:\\Users\\x" } }).ok, false);
  assert.equal(checkPacket({ ...good(), note: "mail me a@b.com" }).ok, false);
  assert.equal(checkPacket({ ...good(), from: "../x" }).ok, false);
  assert.equal(checkPacket({ ...good(), changes: [] }).ok, false);
  const dup = good();
  dup.changes.push(dup.changes[2]!);
  assert.equal(checkPacket(dup).ok, false);
  assert.equal(checkPacket(null).ok, false);
  assert.equal(checkPacket({ ...good(), changes: Array(201).fill(good().changes[2]) }).ok, false);
});

test("a patch with the matching base applies; a changed file is a clash; bad edits are refused", () => {
  const patch = good().changes[0] as Parameters<typeof applyPatch>[1];
  const r = applyPatch(base, patch);
  assert.deepEqual(r, { ok: true, text: "a\nB\nB2\nc\n" });
  assert.deepEqual(applyPatch(base + "d\n", patch), { ok: false, reason: "clash" });
  const far = { ...patch, edits: [{ line: 50, remove: 1, add: [] }] };
  assert.deepEqual(applyPatch(base, far), { ok: false, reason: "bad-edit" });
  const overlap = { ...patch, edits: [{ line: 1, remove: 2, add: [] }, { line: 2, remove: 1, add: ["z"] }] };
  assert.deepEqual(applyPatch(base, overlap), { ok: false, reason: "bad-edit" });
});

test("a patch keeps the file's CRLF line endings", () => {
  const crlf = "a\r\nb\r\n";
  const patch = { kind: "patch" as const, path: "Assets/a.cs", base: textHash(crlf), edits: [{ line: 1, remove: 1, add: ["A"] }] };
  assert.deepEqual(applyPatch(crlf, patch), { ok: true, text: "A\r\nb\r\n" });
});

test("the chat tool checks a packet read-only and says why one is refused", async () => {
  const { collabPacketTools } = await import("./collab-packet.js");
  const run = (packet: string) => collabPacketTools()[0]!.run({ packet }, {} as never);
  const ok = await run(JSON.stringify(good()));
  assert.match(ok.output, /^OK: 3 changes from Dana/);
  const no = await run(JSON.stringify({ ...good(), changes: [{ kind: "file", path: "../a.png", sha256: "a".repeat(64), bytes: 1 }] }));
  assert.equal(no.isError, true);
  assert.match(no.output, /project/);
  assert.equal((await run("{")).isError, true);
});
