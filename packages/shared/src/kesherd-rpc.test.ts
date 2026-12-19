import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { KESHERD_ROUTES, KESHERD_RPC_TYPES, KESHERD_RPC_VERSION, buildKesherdOpenApi } from "./kesherd-rpc.js";

const file = fileURLToPath(new URL("../../../docs/rpc/kesherd-v1.openapi.json", import.meta.url));

test("every route refers to a known schema", () => {
  for (const r of KESHERD_ROUTES) {
    for (const n of [r.request, r.response]) {
      if (!n || n === "sse") continue;
      assert.ok(KESHERD_RPC_TYPES[n.replace(/\[\]$/, "")], `${r.path}: unknown type ${n}`);
    }
  }
  assert.match(KESHERD_RPC_VERSION, /^\d+\.\d+\.\d+$/);
});

test("the committed OpenAPI file matches the schema (KESHER_UPDATE_RPC=1 rewrites it)", () => {
  const want = JSON.stringify(buildKesherdOpenApi(), null, 2) + "\n";
  if (process.env.KESHER_UPDATE_RPC === "1" || !existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, want);
  }
  assert.equal(readFileSync(file, "utf8").replace(/\r\n/g, "\n"), want);
});
