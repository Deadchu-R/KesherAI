import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// The components import ui/Button, which imports a stylesheet node cannot load.
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { resumeLine } = await import("./ResumeCard");
const { stuckRecentLine } = await import("./settings/StuckStopRecent");

test("a stop for no progress: today shows the time only, another day its date, and what happened next", () => {
  const at = new Date(2026, 11, 11, 3, 7).getTime();
  const r = { kind: "chat" as const, ref: "c1", title: "Fix the build", minutes: 15, outcome: "waits" as const, at };
  assert.match(stuckRecentLine(r, at + 60_000), /^03:07 · .*"Fix the build" · 15 .* · /);
  assert.match(stuckRecentLine({ ...r, outcome: "requeue" }, at + 2 * 86_400_000), /^11\.12 03:07 · /);
});

test("the Continue card keeps the stuck detail and words it for the user", () => {
  const line = resumeLine({ kind: "chat", detail: "Stopped: no progress for 15 min", auto: false });
  assert.match(line, /(Stopped: no progress for 15 min|נעצר: אין התקדמות 15 דק׳)/);
});
