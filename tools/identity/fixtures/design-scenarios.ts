/** Golden fixtures of reading design scenarios, for tests/design_scenarios.rs (SD5.5). All made up. */
import { parseScenarioFile, parseScenarios, resolveTimes } from "../../../packages/core/src/design-scenarios.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
let seed = 47;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const some = <T>(f: () => T, max: number, min = 0): T[] => Array.from({ length: min + rand(max - min + 1) }, f);
const add = (fn: string, i: unknown, o: unknown) => cases.push({ fn, i, o });
type Any = Record<string, unknown>;
/** Each member most of the time. */
const maybe = (o: Any): Any => Object.fromEntries(Object.entries(o).filter(() => rand(2)));

const time = () => ({ [one(["$ago", "$agoMs", "$in", "$inMs"])]: one(["40m", "5s", "2h", "3d", "1.5s", "0.0001s", "90m", "0d"]) });
const data = (): unknown => one([1, "x", null, true, [time(), 2], { at: time(), n: 1 }, time(), { $ago: 5 }, { $ago: "1m", more: 1 }, { z: 1, "10": time(), "2": [] }]);
const mock = () => ({ url: one(["**/api/x", "u"]), ...maybe({ method: one(["GET", "DELETE"]), status: one([100, 200, 599]), json: data(), body: "b", bodyBase64: "QQ==", contentType: "text/plain", delayMs: one([0, 60000]), abort: true }) });
const sel = () => one([".a", "#b", "button"]);
const step = (): unknown => one([{ click: sel(), ...maybe({ optional: true, force: false }) }, { wait: sel() }, { waitMs: one([0, 10000]) }, { fill: sel(), value: one(["", "v"]) }, { hover: sel() }, { scroll: sel() }, { top: sel() }, { select: sel() }, { local: { key: "a.b-c", value: "" } }]);
const hub = (): Any => maybe({
  signedIn: false, owner: { name: "n", when: time() }, setup: { allowedEmail: true, googleClientId: false }, device: { name: "d", extra: 1 },
  pcs: some(() => ({ id: "pc_1", name: "PC", ...maybe({ online: false, kind: "claude-chat", away: maybe({ update: "1.2.3" }), junk: 1 }) }), 2),
  tasks: [{ at: time(), t: "x" }], agents: some(() => ({ pc: "p", runId: "r-1", ...maybe({ state: { at: time() }, events: [{ at: time() }] }) }), 2),
  boards: some(() => ({ pc: "p", ...maybe({ items: [{ a: time() }], doneTotal: 3 }) }), 2), quotas: some(() => ({ pc: "p", ...maybe({ items: [{ a: time() }] }) }), 2),
  claudeWork: some(() => ({ pc: "p", ...maybe({ sessions: [{ a: time() }], running: [{}] }) }), 1), taskChat: [{ at: time() }], push: true,
});
const native = () => ({ running: true, recordedMs: one([0, 36000000]), tag: one(["ideas", "study"]), ...maybe({ paused: true, silenced: true, pieces: 3, level: 100 }) });
const socket = () => ({ path: "/api/browser/live", messages: some(() => one<unknown>([{ json: { a: time() } }, { base64: "QUJD" }]), 2) });
const board = (hubFile: boolean): Any => {
  const target = rand(4) === 0 ? one(["app", "hub"]) : undefined;
  const isHub = (target ?? (hubFile ? "hub" : "app")) === "hub";
  return {
    id: one(["Home", "Games-2", "B", "Chat", "X1"]), title: one(["לוח", "Title"]), route: isHub ? one(["#settings", "#", "/connect?a=1"]) : one(["#/games", "#/"]),
    ...(target ? { target } : {}),
    ...maybe({
      titleEn: "En", hub: hub(), viewports: one([["desktop"], ["phone"], ["phone", "desktop"], ["desktop", "desktop"]]), locale: one(["he", "en"]), height: one<unknown>([200, 6000, { desktop: 900 }, { phone: 1000 }, {}, { desktop: 300, phone: 400, other: 1 }]),
      fullPage: true, shot: one<unknown>([".s", { desktop: ".d" }, { phone: ".p" }, {}]), mocks: some(mock, 2), steps: some(step, 3), phoneSteps: some(step, 2), nativeRec: native(), ws: some(socket, 2), unknownKey: 1,
    }),
  };
};
const file = (): Any => {
  const hubFile = rand(4) === 0;
  return {
    group: one(["משחקים", "G"]), boards: some(() => board(hubFile), 3, 1),
    ...(hubFile ? { target: "hub" } : maybe({ target: "app" })),
    ...maybe({ now: one(["2026-11-20T10:00:00Z", "2024-02-29T23:59:59.5Z", "2026-01-31T00:00:00.123456Z"]), hub: hub(), mocks: some(mock, 2), extra: {} }),
  };
};

const ODD: unknown[] = [null, true, 0, -1, 1.5, 199, 6001, 1e300, "", "x", "a b", "#/x", "no", "x".repeat(301), "ש".repeat(161), "😀".repeat(31), [], [1], {}, { a: 1 }, { $ago: "1x" }, { $in: "m" }, "2026-02-29T00:00:00Z", "2026-11-20T10:00Z", "2026-11-20", "GET ", "he", "=%"];
const KEYS = ["extra", "click", "wait", "json", "base64", "1", "id", "route", "desktop"];
/** Spoils a few places of a value. */
const spoil = (root: Any, times: number) => {
  for (let k = 0; k < times; k++) {
    let at: Any = root;
    for (let depth = 0; depth < 8; depth++) {
      const keys = Object.keys(at);
      if (!keys.length) break;
      const key = one(keys);
      const next = at[key];
      if (next && typeof next === "object" && rand(5)) {
        at = next as Any;
        continue;
      }
      const how = rand(8);
      if (how === 0) delete at[key];
      else if (how === 1 && !Array.isArray(at)) at[one(KEYS)] = one(ODD);
      else if (how === 2 && Array.isArray(at)) (at as unknown[]).push(...Array.from({ length: one([1, 3, 61]) }, () => next));
      else at[key] = one(ODD);
      break;
    }
  }
};
/** A record that a time token replaced fails the second check with zod's whole list; the port words that its own way. */
const read = (text: string) => {
  try {
    return { jobs: parseScenarioFile(text, "f.json"), error: null };
  } catch (e) {
    const error = (e as Error).message;
    return { jobs: null, error: error.startsWith("f.json: not valid JSON") ? "f.json: not valid JSON" : error };
  }
};
const made = (): string => {
  const f = file();
  if (rand(3)) spoil(f, one([1, 1, 1, 2, 4]));
  return rand(60) ? JSON.stringify(f) : one(["{", "", "[]", "null", "3", "\"s\""]);
};
// Numbers and keys as `JSON.parse` reads them.
const spelled = '{"group":"G","boards":[{"id":"N","title":"t","route":"#/","height":900.0,"mocks":[{"url":"u","status":2e2,"json":{"b":41.0,"10":1.50,"2":-0.0,"b":1e3}}]}]}';
add("file", spelled, read(spelled));
for (let n = 0; n < 450; n++) {
  const text = made();
  const got = read(text);
  if (!got.error?.startsWith("[")) add("file", text, got);
}
for (let n = 0; n < 30; n++) {
  const files = some(made, 3, 1).map((text, k) => ({ name: `f${k}.json`, text }));
  const got = parseScenarios(files);
  const errors = got.errors.map((e) => e.replace(/(not valid JSON).*$/s, "$1"));
  if (!errors.some((e) => e.startsWith("["))) add("files", files, { jobs: got.jobs, errors });
}
for (let n = 0; n < 60; n++) {
  const value = { a: data(), b: [data(), { c: data() }], d: rand(4) ? time() : { $agoMs: one(["1w", "", "5", "m", "999999999999d"]) } };
  let ok: unknown = null, error: string | null = null;
  try {
    ok = resolveTimes(value, 1_000_000_000_000);
  } catch (e) {
    error = (e as Error).message;
  }
  add("times", value, { ok, error });
}
writeGolden("design-scenarios", cases);
