/** The cases lead_session.rs and night_lead_watchdog.rs replay. Made-up data only. `KESHER_GOLDEN_WRITE=1` writes. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { LeadSession } from "./lead-session.js";
import { NightLeadWatchdog, inNightWindow } from "./night-lead-watchdog.js";
import { setUiLang } from "./ui-lang.js";

process.env.TZ = "UTC";
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 14, 1, 0, 0);
const sets = [[], ["AGENTS.md", "docs/HANDOFF.md"], ["CLAUDE.md", "docs/HANDOFF.md", "docs/WORK_LIST.md"]];

async function session(root: string, n: number, start: string | null, files: number, wakeError: string | null, lang: "he" | "en", ops: Array<Record<string, unknown>>): Promise<unknown> {
  setUiLang(lang);
  const file = join(root, `s${n}.json`);
  if (start !== null) writeFileSync(file, start);
  let calls: unknown[] = [];
  let draining = false;
  let clock = T0;
  const d = new LeadSession({
    file, now: () => clock, hasFile: (p) => sets[files]!.includes(p), draining: () => draining,
    post: (t) => calls.push(["post", t]), notify: (t) => calls.push(["notify", t]),
    wake: async (p) => { calls.push(["wake", p]); if (wakeError !== null) throw new Error(wakeError); },
  });
  const steps = [];
  for (const o of ops) {
    calls = [];
    clock = T0 + (o.at as number) * MIN;
    draining = o.draining === true;
    let value: unknown = null;
    if (o.op === "seen") d.seen();
    else if (o.op === "tick") value = await d.tick().catch(() => "broken");
    else if (o.op === "close") value = await d.beforeRestart(o.reason as string, o.version as string | undefined).then((x) => x !== undefined, () => "broken");
    else if (o.op === "restart") value = await d.restart("go").then(() => true, () => false);
    else value = d.hold(o.since === undefined ? undefined : T0 + (o.since as number) * MIN);
    steps.push({ ...o, value, calls, last: d.last() ?? null, file: existsSync(file) ? readFileSync(file, "utf8") : null });
  }
  return { fn: "session", start, files, wakeError, english: lang === "en", started: T0, steps };
}

async function watchdog(root: string, n: number, start: string | null, wakeError: string | null, lang: "he" | "en", ops: Array<{ at: number; seen: number | null; enabled?: boolean }>): Promise<unknown> {
  setUiLang(lang);
  const file = join(root, `w${n}.json`);
  if (start !== null) writeFileSync(file, start);
  let calls: unknown[] = [];
  let o = ops[0]!;
  const dog = new NightLeadWatchdog({
    file, now: () => T0 + o.at * MIN, lastSeen: () => (o.seen === null ? undefined : T0 + o.seen * MIN), enabled: () => o.enabled !== false,
    notify: (t) => calls.push(["notify", t]), hasFile: (p) => sets[1]!.includes(p),
    wake: async (p) => { calls.push(["wake", p]); if (wakeError !== null) throw new Error(wakeError); },
  });
  const steps = [];
  for (o of ops) {
    calls = [];
    const value = await dog.tick().then((x) => x ?? null, () => "broken");
    await (dog as unknown as { saving?: Promise<void> }).saving;
    steps.push({ ...o, value, calls, file: existsSync(file) ? readFileSync(file, "utf8") : null });
  }
  return { fn: "watchdog", start, wakeError, english: lang === "en", t0: T0, steps };
}

async function cases(): Promise<unknown[]> {
  const root = mkdtempSync(join(tmpdir(), "kl-"));
  try {
    const out: unknown[] = [];
    const note = (at: number, extra: Record<string, unknown> = {}) => JSON.stringify({ at: T0 + at * MIN, lastSeen: T0 + at * MIN, reason: "update", ...extra });
    out.push(await session(root, 1, null, 2, null, "he", [
      { op: "hold", at: 0 }, { op: "seen", at: 0 }, { op: "hold", at: 19, since: 0 }, { op: "hold", at: 20 }, { op: "hold", at: 1, since: -119 }, { op: "tick", at: 1, draining: true }, { op: "tick", at: 2, draining: true },
      { op: "tick", at: 3 }, { op: "tick", at: 4, draining: true }, { op: "close", at: 5, reason: "update", version: "0.9.1" }, { op: "close", at: 60, reason: "shutdown" }, { op: "restart", at: 61 },
    ]));
    out.push(await session(root, 2, note(-5, { version: "1.2" }), 1, null, "he", [{ op: "tick", at: 1 }, { op: "tick", at: 11 }, { op: "tick", at: 12 }]));
    out.push(await session(root, 3, note(-5), 0, "no runner ".repeat(30), "en", [{ op: "tick", at: 11 }, { op: "tick", at: 12 }]));
    out.push(await session(root, 4, note(-5, { reason: "restart" }), 2, null, "en", [{ op: "seen", at: 1 }, { op: "tick", at: 2 }]));
    out.push(await session(root, 5, note(-400), 2, null, "he", [{ op: "tick", at: 1 }]));
    out.push(await session(root, 6, note(-5, { reason: "x".repeat(60), version: "v".repeat(60) }), 2, "boom", "he", [{ op: "tick", at: 11 }, { op: "restart", at: 12 }]));
    out.push(await session(root, 7, "{broken", 2, null, "he", [{ op: "tick", at: 1 }]));
    out.push(await session(root, 8, '{"at":"1"}', 2, null, "he", [{ op: "tick", at: 30 }, { op: "close", at: 31, reason: "update" }]));
    const old = JSON.stringify([{ at: 1, extra: true }, { nope: 1 }, null, ...Array.from({ length: 52 }, (_, i) => ({ at: i }))]);
    out.push(await watchdog(root, 1, null, null, "he", [{ at: 600, seen: 0 }, { at: 60, seen: null }, { at: 60, seen: 0, enabled: false }, { at: 60, seen: -29 }, { at: 60, seen: -30 }, { at: 182, seen: 0 }]));
    out.push(await watchdog(root, 2, old, "spawn failed ".repeat(30), "en", [{ at: 120, seen: 0 }]));
    out.push(await watchdog(root, 3, "{broken", "", "en", [{ at: 120, seen: 0 }]));
    out.push(await watchdog(root, 4, "{}", "", "he", [{ at: 120, seen: 0 }]));
    const windows = [];
    for (let h = 0; h < 24; h++) windows.push([h, inNightWindow(new Date(Date.UTC(2026, 11, 14, h, 30)))]);
    out.push({ fn: "window", day: Date.UTC(2026, 11, 14), windows });
    return out;
  } finally {
    setUiLang("he");
    rmSync(root, { recursive: true, force: true });
  }
}

test("lead session and night watchdog Rust identity", async () => {
  const c = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("lead_session", c);
  assert.deepEqual(readGolden("lead_session").map((x) => JSON.stringify(x)), c.map((x) => JSON.stringify(x)));
});
