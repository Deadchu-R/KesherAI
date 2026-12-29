/**
 * Decision 4, gates 2 to 4 (docs/RUST_DECISIONS.md): what the TypeScript refuses of a hub message, recorded for
 * `apps/kesherd/crates/kesher-core/tests/hub_accept.rs`: replayed ids (`ReplayGuard`), old queries and asks
 * (`connectorQueryStale`, `taskChatStale`) and a relay envelope's recipient and channel (`HubClient.fromRelay`).
 * Made-up ids and times only. `packages/core/src/hub-accept.scenarios.test.ts` holds it to the TypeScript.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/hub-accept.ts`.
 */
import { ReplayGuard } from "../../../packages/shared/src/hub-crypto.js";
import { connectorQueryStale } from "../../../packages/shared/src/hub-connector.js";
import { taskChatStale } from "../../../packages/shared/src/hub-task-chat.js";
import { HubClient } from "../../../packages/core/src/hub-client.js";
import { writeGolden } from "../golden.mjs";

const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const cases: unknown[] = [];

const guard = new ReplayGuard();
for (const [id, ttl, at] of [["a", 60, 0], ["a", 60, 1000], ["b", 1800, 2000], ["a", 60, 59_000], ["b", 60, 100_000], ["c", 60, 100_000], ["c", 604_800, 101_000], ["a", 60, 200_000]] as const)
  cases.push({ fn: "first", id, ttl, now: T0 + at, out: guard.first(id, ttl, T0 + at) });

for (const off of [undefined, -T0, 0, 1, -1, 299_999, -299_999, 300_000, -300_000, 300_001, -300_001, 86_400_000]) {
  const at = off === undefined ? undefined : T0 + off;
  cases.push({ fn: "stale", kind: "connector_query", ...(at === undefined ? {} : { at }), now: T0, out: connectorQueryStale({ at: at as number }, T0) !== undefined });
  cases.push({ fn: "stale", kind: "taskchat", ...(at === undefined ? {} : { at }), now: T0, out: taskChatStale(at as number, T0) });
}

const fromRelay = (HubClient.prototype as unknown as { fromRelay: (this: unknown, kind: string, env: object, channel: string) => Promise<void> }).fromRelay;
for (const [to, from, channel] of [
  ["pc", "phone", "phone"],
  ["pc", "phone", "tablet"],
  ["pc", "phone", null],
  ["laptop", "phone", "phone"],
  ["pc", "tablet", "phone"],
  ["pc", "hub", "phone"],
  ["pc", "pc", "pc"],
  ["", "phone", "phone"],
] as const) {
  let passed = false;
  const self = { s: { deviceId: "pc" }, peerOf: new Map(channel ? [["ch", channel]] : []), countRelay: () => undefined, onEnvelope: async () => void (passed = true) };
  await fromRelay.call(self, "ably", { to, from }, "ch");
  cases.push({ fn: "fromRelay", own: "pc", to, from, channel, out: passed });
}

writeGolden("hub-accept", cases);
