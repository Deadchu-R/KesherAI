import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const src = new URL(".", import.meta.url);
const note = new URL("../../../docs/security/RUST_FRONT_REVIEW.md", import.meta.url);

/** The checks a handler or a hook makes itself, which stay with the app when a request is passed on to it (gate 5). */
const OWN_CHECKS = /\b(isLocalRequest|pairedDeviceOf|pairedDeviceIdOf)\(/g;

/** Each file under src that makes such a check, with how many times. */
function found(): string[] {
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .map((f) => f.replaceAll("\\", "/"))
    // request-origin.ts is where the checks are written.
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "request-origin.ts")
    .flatMap((f) => {
      const code = readFileSync(new URL(f, src), "utf8").split("\n").filter((line) => !/^\s*(\/\/|\/?\*)/.test(line));
      const n = code.join("\n").match(OWN_CHECKS)?.length ?? 0;
      return n ? [`${f} (${n})`] : [];
    })
    .sort();
}

test("the review note lists every check a route makes itself", () => {
  const listed = [...readFileSync(note, "utf8").matchAll(/^- `([\w./-]+\.ts)` \((\d+)\)\r?$/gm)].map((m) => `${m[1]} (${m[2]})`).sort();
  assert.deepEqual(listed, found(), "update the list in docs/security/RUST_FRONT_REVIEW.md, and check how the new or changed route behaves behind kesherd");
});
