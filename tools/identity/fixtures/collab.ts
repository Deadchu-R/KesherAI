/** Golden fixtures of collab-locks.ts and shared-chat.ts for port/collab.rs (K44). Made up. */
import { LockBook, lockKeyProblem, ownerColor } from "../../../packages/core/src/collab-locks.js";
import { canReply, guestLabelName, guestMessage, guestTag, ReplyLimit, updateReplies } from "../../../packages/core/src/shared-chat.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const keys = ["", "a.tscn", "scenes/a.tscn#Player", "a#b#c", "a.tscn#", "a.tscn# x", "a.tscn#x y", "a.tscn#" + "o".repeat(121), "/a", "a\\b", "c:x", "a//b", "../a", "./a", "a/.git/x", "a/Library/x.unity", "kesherai.tscn", ".kesher", "a/x.PY", "a/x.pyc", ".env", "k.key", "a\tb", "a".repeat(261), "a".repeat(301), "שלום/סצנה.tscn", "x#😀"];
for (const key of keys) add("key", { key }, lockKeyProblem(key));
for (const owner of ["", "Owner", "Dana", "רועי", "😀x", "z".repeat(60)]) add("color", { owner }, ownerColor(owner));

type Step = { op: string; now: number; key?: string; owner?: string; ttl?: number; override?: boolean; text?: string };
const run = (steps: Step[]) => {
  let now = 0;
  const book = new LockBook(() => now);
  return steps.map((s) => {
    now = s.now;
    if (s.op === "take") return book.take(s.key!, s.owner!, s.ttl, s.override);
    if (s.op === "release") return book.release(s.key!, s.owner!, s.override);
    if (s.op === "releaseAll") return book.releaseAll(s.owner!);
    if (s.op === "canWrite") { const r = book.canWrite(s.key!, s.owner!); return r.ok ? null : r.heldBy; }
    if (s.op === "list") return book.list();
    if (s.op === "restore") return book.restore(s.text!);
    return book.snapshot();
  });
};
const books: Step[][] = [
  [
    { op: "take", now: 1000, key: "b.tscn", owner: "Dana" }, { op: "take", now: 1000, key: "a.tscn#n", owner: "Noa", ttl: 5 }, { op: "take", now: 1500, key: "b.tscn", owner: "Noa" },
    { op: "take", now: 1600, key: "b.tscn", owner: "Dana", ttl: 1e9 }, { op: "canWrite", now: 1600, key: "b.tscn#x", owner: "Noa" }, { op: "canWrite", now: 1600, key: "b.tscn#x", owner: "Dana" },
    { op: "list", now: 1700 }, { op: "release", now: 1700, key: "b.tscn", owner: "Noa" }, { op: "take", now: 1800, key: "b.tscn", owner: "Owner", override: true }, { op: "snapshot", now: 1800 },
    { op: "list", now: 2000 }, { op: "release", now: 2000, key: "b.tscn", owner: "x", override: true }, { op: "release", now: 2000, key: "b.tscn", owner: "Owner" },
    { op: "take", now: 3000, key: "c", owner: "bad@x" }, { op: "take", now: 3000, key: "c", owner: "a/b" }, { op: "take", now: 3000, key: "..", owner: "Dana" },
    { op: "take", now: 3000, key: "c", owner: "Dana", ttl: 2500.9 }, { op: "take", now: 3000, key: "d", owner: "Dana" }, { op: "releaseAll", now: 3000, owner: "Dana" }, { op: "list", now: 3000 },
  ],
  [
    { op: "restore", now: 1000, text: "nonsense" }, { op: "restore", now: 1000, text: '{"locks":5}' },
    { op: "restore", now: 1000, text: JSON.stringify({ v: 1, locks: [{ key: "a", owner: "Dana", color: 9, takenAt: 1, expiresAt: 2000 }, { key: "b", owner: "Dana", takenAt: 1, expiresAt: 999 }, { key: "c", owner: "Dana", takenAt: 1, expiresAt: 700_000 }, { key: "/d", owner: "Dana", takenAt: 1, expiresAt: 2000 }, { key: "e", owner: "@", takenAt: 1, expiresAt: 2000 }, { key: "f", owner: "Dana", takenAt: "1", expiresAt: 2000 }, null, { key: "a", owner: "Noa", takenAt: 3, expiresAt: 2000 }] }) },
    { op: "snapshot", now: 1000 },
  ],
];
for (const steps of books) add("book", { steps }, run(steps));

const now = Date.parse("2026-12-25T10:00:00.000Z");
const later = "2026-12-26T10:00:00.000Z";
const past = "2026-12-24T10:00:00.000Z";
const replies = { on: true, until: null as string | null, tools: false, perMinute: 6, muted: ["m"] };
const asks: Array<[boolean, string | null, unknown, string, string, string, string | null]> = [
  [true, later, replies, "g", "p", "edit", "p"], [true, null, replies, "g", "p", "edit", null], [true, null, replies, "g", "p", "edit", "q"], [false, null, null, "g", "p", "edit", "p"],
  [true, null, null, "g", "p", "edit", "p"], [true, null, { ...replies, on: false }, "g", "p", "edit", "p"], [true, past, replies, "g", "p", "edit", "p"], [true, later, { ...replies, until: past }, "g", "p", "edit", "p"],
  [true, "garbled", replies, "g", "p", "edit", "p"], [true, later, replies, "g", "p", "read", "p"], [true, later, replies, "m", "p", "edit", "p"],
];
for (const [shared, expiresAt, r, id, project, role, chatProject] of asks) {
  const share = shared ? { expiresAt, ...(r ? { replies: r as never } : {}) } : undefined;
  const answer = canReply({ share, guest: { id, projectId: project, role: role as never }, chatProjectId: chatProject, now });
  add("canReply", { shared, expiresAt, replies: r, id, project, role, chatProject, now }, answer.ok ? null : answer.why);
}
const bodies = [{}, { on: true }, { on: "yes" }, { tools: 1 }, { on: true, tools: true }, { on: false, tools: true }, { perMinute: 2 }, { perMinute: "12" }, { perMinute: 3 }, { perMinute: null }, { hours: 0 }, { hours: 1 }, { hours: "24" }, { hours: 168 }, { hours: 2 }, { hours: null }, { hours: true }, { hours: "" }];
for (const body of bodies) for (const [old, expiresAt] of [[null, null], [replies, "2026-12-25T11:30:00.000Z"]] as const)
  add("update", { body, replies: old, expiresAt, now }, updateReplies(old ?? undefined, body, expiresAt, now));

const limit = new ReplyLimit();
const times = [1000, 2000, 3000, 30_000, 61_000, 61_500, 62_000, 200_000];
add("limit", { times }, times.map((t) => limit.take("g", 2, t)));
for (const device of ["", "device-1", "מכשיר"]) add("tag", { device }, guestTag(device));
const messages: Array<[string, string, string | null]> = [
  ["Dana", "", "3f9a"], ["Dana", "  hi\r\nthere\r  ", "3f9a"], ["[D]a:n#a\n", "[Attached: C] [x] [a\nb:] [" + "l".repeat(60) + ":] [" + "l".repeat(61) + ":]", null], ["", "@helper a@b.co @x @😀a @_1 (@ab) \n@שם", "zz-12AB34cd99"],
  ["n".repeat(50), "[[a:", "abcd"], ["😀".repeat(30), "x".repeat(4100), null], ["  ", "[:", ""],
];
for (const [name, text, tag] of messages) add("message", { name, text, tag }, [guestMessage(name, text, tag ?? undefined), guestLabelName(name, tag ?? undefined)]);
writeGolden("collab", cases);
