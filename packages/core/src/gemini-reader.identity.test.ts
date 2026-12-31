import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  deliveredSince, MATCHER_VERSION, MAX_AGENT_CHATS, MAX_CHATS_PER_RUN, MAX_DOC_TEXT,
  MAX_PROBES_PER_RUN, MAX_TASKS, MAX_TEXT, MIN_TEXT, READER_DEFAULTS, SCAN_CHATS,
} from "./gemini-reader.js";

test("gemini reader: Rust identity fixture", () => {
  const deliveries = [
    { name: "delivered after last read", req: { connectorAt: 2000 }, readAt: 1000 },
    { name: "delivered before first read", req: { connectorAt: 2000 } },
    { name: "read after delivery", req: { connectorAt: 2000 }, readAt: 3000 },
    { name: "no connector delivery", req: {}, readAt: 1000 },
    { name: "unknown request" },
    { name: "read at delivery", req: { connectorAt: 2000 }, readAt: 2000 },
    { name: "zero delivery timestamp", req: { connectorAt: 0 } },
    { name: "zero read timestamp", req: { connectorAt: 0 }, readAt: 0 },
    { name: "fractional timestamps", req: { connectorAt: 1.75 }, readAt: 1.5 },
    { name: "empty request string", req: "", readAt: 1000 },
    { name: "Hebrew request string", req: "דוח מחקר", readAt: 1000 },
  ];
  const cases = [
    { kind: "defaults", result: READER_DEFAULTS },
    {
      kind: "limits",
      result: { MAX_TEXT, MAX_DOC_TEXT, MATCHER_VERSION, MAX_CHATS_PER_RUN, MAX_AGENT_CHATS, MIN_TEXT, MAX_TASKS, SCAN_CHATS, MAX_PROBES_PER_RUN },
    },
    ...deliveries.map(({ name, req, readAt }) => ({
      kind: "deliveredSince", name, req, readAt,
      // The string inputs exercise the runtime lookup on a request of the wrong type.
      result: typeof req === "string" ? Reflect.apply(deliveredSince, undefined, [req, readAt]) : deliveredSince(req, readAt),
    })),
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("gemini_reader", cases);
  assert.deepEqual(readGolden("gemini_reader").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
