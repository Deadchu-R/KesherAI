/**
 * The age rule of a phone's command (`commandStale` of hub-protocol.ts), recorded for
 * `apps/kesherd/crates/kesher-core/tests/hub_accept.rs`. Made-up times only.
 * `packages/core/src/hub-command-time.scenarios.test.ts` holds it to the TypeScript.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/hub-command-time.ts`.
 */
import { commandStale, parseSealedBody } from "../../../packages/shared/src/hub-protocol.js";
import { writeGolden } from "../golden.mjs";

const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const bodies = {
  command: { type: "command", commandId: "k1", action: "inbox-run", taskId: "t1" },
  approval_answer: { type: "approval_answer", requestId: "r1", conversationId: "c1", decision: "allow" },
  cancel: { type: "cancel", taskId: "t1" },
} as const;
const times: unknown[] = [undefined, null, "soon", 0, -1, T0, T0 - 1_800_000, T0 - 2_100_000, T0 - 2_100_001, T0 + 300_000, T0 + 300_001, T0 - 86_400_000];

const cases = Object.entries(bodies).flatMap(([kind, body]) =>
  times.map((at) => {
    const sent = at === undefined ? body : { ...body, at };
    const read = parseSealedBody(sent, kind as keyof typeof bodies) as { at?: number };
    return { kind, body: JSON.stringify(sent), now: T0, out: commandStale(read.at, T0) };
  }),
);

writeGolden("hub-command-time", cases);
