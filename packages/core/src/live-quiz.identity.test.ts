/**
 * Identity fixtures for the Rust port of live-quiz.ts (apps/kesherd/crates/kesher-core/tests/live_quiz.rs): each case
 * is a list of calls with what the TypeScript answered. Made-up data only; random tokens are replaced by the ones the
 * Rust test's fake source gives (the n-th token is sixteen bytes of n).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { advance, answer, board, closeRoom, createRoom, getRoom, hostView, join, livePage, playerView, type LiveRoom } from "./live-quiz.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

type Step = Record<string, unknown> & { op: string };

const plain = { q: "2+2?", options: ["3", "4"], answer: 1, explain: "" };
const qs = [plain, { q: "open", options: [], answer: -1, explain: "" }, { q: "1+1?", options: ["2", "5"], answer: 0, explain: "two" }];
const hebrew = [
  { q: "מהו העצם הארוך בגוף? \"ירך\" <b>", options: ["זרוע", "ירך", "שוק 🦵"], answer: 1, explain: "עצם הירך\nהיא הארוכה" },
  { q: "כמה חוליות צוואר?", options: ["5", "7"], answer: 1, explain: "" },
];

const create = (questions: unknown[] = qs, more: Partial<Step> = {}): Step => ({ op: "create", title: "Physio", questions, seconds: 20, now: 1000, ...more });
const get = (room: number | string, now = 1000): Step => ({ op: "get", room, now });
const close = (room: number | string): Step => ({ op: "close", room });
const next = (room: number, now = 2000): Step => ({ op: "advance", room, now });
const enter = (name: string, room = 0): Step => ({ op: "join", room, name });
/** `pid` is the number of a join in this case, or a literal id. A number JSON cannot hold is given as text. */
const pick = (pid: number | string, qi: number | string, choice: number | string, now = 2000, room = 0): Step => ({ op: "answer", room, pid, qi, choice, now });
const scores = (room = 0): Step => ({ op: "board", room });
const view = (pid: number | string | null, now = 2000, room = 0): Step => ({ op: "player", room, pid, now });
const host = (now = 2000, room = 0): Step => ({ op: "host", room, now });
const page = (token: number | string, nonce: string): Step => ({ op: "page", token, nonce });

const scripts: Array<[string, Step[]]> = [
  ["the game of the TypeScript test", [
    create(), get(0), enter(" Dana<b> "), enter("Noa"), pick(0, 0, 1, 1000), next(0), view(0), pick(0, 0, 1), pick(0, 0, 0, 2100),
    pick(1, 0, 1, 12_000), scores(), next(0), view(1), host(), next(0, 30_000), pick(1, 1, 0, 55_000), view(null, 30_000),
    host(30_000), next(0), view(0), next(0), view(0), view(1), host(), next(0), scores(), get(0, 1000 + 4 * 3600_000), get("../x"),
  ]],
  ["no questions", [create([]), create([qs[1]]), create([{ ...plain, options: ["only"] }]), create([{ ...plain, answer: -1 }])]],
  ["hebrew", [
    create(hebrew, { title: "בוחן אנטומיה \"א\"" }), enter("  דנה\u0007\t כהן  "), enter("<<>>שלומי 🎓"), next(0), view(0, 2500),
    pick(0, 0, 1, 2500), view(0, 2600), view(1, 2600), host(2600), next(0), view(0), host(), next(0), view(1), next(0), view(1), host(),
  ]],
  ["names", [
    create(), enter(""), enter("   "), enter("<>\u0000\u001f"), enter("\u00a0\ufeff\u3000"), enter("\u0085x\u007f"), enter("a".repeat(30)),
    enter("abcdefghijklmnopqrstuvw xyz"), enter("a".repeat(23) + "😀"), enter("same"), enter("same"), enter("null"), host(),
  ]],
  ["a full room", [create(), ...Array.from({ length: 61 }, (_, i) => enter(`player ${i}`)), enter(""), next(0), view(60), view(59), host(), next(0), view(0), host()]],
  ["refused answers", [
    create(), enter("A"), pick(0, 0, 1), next(0), pick("nobody", 0, 1), pick("", 0, 1), pick(0, 1, 1), pick(0, -1, 1), pick(0, 0.5, 1),
    pick(0, "NaN", 1), pick(0, 0, "NaN"), pick(0, 0, "Infinity"), pick(0, 0, 0.5), pick(0, 0, -1), pick(0, 0, 2), pick(0, 0, 1, 23_501),
    view(0, 23_501), pick(0, 0, 1, 23_500), view(0, 99_000), next(0), pick(0, 0, 1), next(0), next(0), next(0), pick(0, 1, 0),
  ]],
  ["scores by speed", [
    create(qs, { seconds: 7 }), enter("a"), enter("b"), enter("c"), enter("d"), enter("e"), next(0), pick(0, 0, 1, 1500), pick(1, 0, 1, 2007),
    pick(2, 0, 1, 5503), pick(3, 0, 0, 2000), pick(4, 0, "-0", 2000), view(3, 2001), view(3, 8999), view(3, 9001), scores(),
    next(0), view(4), next(0, 10_000), pick(4, 1, 0, 17_000), pick(3, 1, 0, 18_500), scores(), host(),
  ]],
  ["seconds and title", [
    ...[0, -3, 4.4, 4.5, 5.5, 119.5, 1000, 33.3, "NaN", "Infinity"].map((seconds) => create(qs, { seconds })),
    create(qs, { title: "" }), create(qs, { title: "ת".repeat(121) }), create(qs, { title: "a".repeat(119) + "😀" }),
  ]],
  ["at most forty questions", [create([qs[1], ...Array.from({ length: 45 }, (_, i) => ({ ...plain, q: `q${i}` }))]), next(0), view(null)]],
  ["five rooms", [create(), create(), create(), create(), create(), get(0), create(), get(0), get(1), get(5), create(), get(1), get(2)]],
  ["closing", [create(), create(), close(0), close(0), close("nothing"), get(0), get(1), create(), create(), create(), create(), get(1)]],
  ["expiry", [
    create(), create(qs, { now: 5000 }), get(0, 1000 + 3 * 3600_000), get(0, 1001 + 3 * 3600_000), get(0, 1000), get(1, 1000),
    create(qs, { now: 6000 + 3 * 3600_000 }), get(1, 1000),
  ]],
  ["tokens that are not tokens", [create(), get(""), get("short"), get("a".repeat(8)), get("a".repeat(41)), get("abcdefgh\n"), get("אבגדהוזחט"), get("../../etc"), get("abcd efgh")]],
  ["pages", [create(), page(0, "bm9uY2U="), page("", ""), page("\"</script>\\\n\u2028אבג", "n\"n")]],
];

/** Runs the calls against the TypeScript and returns them with each answer. */
function run(name: string, steps: Step[]) {
  const rooms: LiveRoom[] = [];
  const pids: string[] = [];
  const real: Array<[string, string]> = [];
  const fake = (made: string) => {
    const stand = Buffer.alloc(16, real.length + 1).toString("base64url");
    real.push([made, stand]);
  };
  const token = (v: unknown) => (typeof v === "number" ? rooms[v]!.token : String(v));
  const pid = (v: unknown) => (typeof v === "number" ? (pids[v] ?? "") : String(v));
  const of = (s: Step) => rooms[s.room as number]!;
  const state = (r: LiveRoom) => ({ stage: r.stage, qi: r.qi, openedAt: r.openedAt });
  const call = (s: Step): unknown => {
    const now = s.now as number;
    switch (s.op) {
      case "create": {
        const r = createRoom(s.title as string, s.questions as typeof qs, Number(s.seconds), now);
        rooms.push(r);
        fake(r.token);
        return { token: r.token, title: r.title, questions: r.questions.map((q) => q.q), ...state(r), seconds: r.seconds, createdAt: r.createdAt };
      }
      case "get":
        return getRoom(token(s.room), now) !== undefined;
      case "close":
        closeRoom(token(s.room));
        return null;
      case "advance":
        return state(advance(of(s), now));
      case "join": {
        const made = join(of(s), s.name as string);
        pids.push(made);
        fake(made);
        return made;
      }
      case "answer":
        return answer(of(s), pid(s.pid), Number(s.qi), Number(s.choice), now);
      case "board":
        return board(of(s));
      case "player":
        return playerView(of(s), s.pid === null ? undefined : pid(s.pid), now);
      case "host":
        return hostView(of(s), now);
      default:
        return livePage(token(s.token), s.nonce as string);
    }
  };
  const out = steps.map((s) => {
    let result: unknown;
    try {
      result = call(s);
    } catch (e) {
      const { message, statusCode } = e as Error & { statusCode: number };
      result = { error: message, status: statusCode };
    }
    let text = JSON.stringify(result);
    for (const [made, stand] of real) text = text.replaceAll(made, stand);
    return { ...s, out: JSON.parse(text) as unknown };
  });
  // The rooms live in the module: leave none for the next case.
  for (const r of rooms) closeRoom(r.token);
  return { name, steps: out };
}

/** A cut through an emoji leaves half a pair here and U+FFFD in the Rust port, whose text cannot hold the half. */
const wellFormed = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value, (_key, v: unknown) => (typeof v === "string" ? v.replace(/\p{Surrogate}/gu, "\ufffd") : v)));

test("live quiz: the recorded calls", () => {
  const cases = scripts.map(([name, steps]) => wellFormed(run(name, steps)));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("live_quiz", cases);
  assert.deepEqual(readGolden("live_quiz").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
