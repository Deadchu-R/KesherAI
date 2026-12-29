import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  FREE_PROVIDERS, FREE_PROVIDER_IDS, freeProvider, validAccountId, freeBaseUrl,
  paidModelReason, parseModelList, modelListUrl,
} from "./free-cloud-catalog.js";

const operations = {
  providers: () => FREE_PROVIDERS,
  providerIds: () => FREE_PROVIDER_IDS,
  freeProvider: (id: string) => freeProvider(id) ?? null,
  validAccountId: (id: string | null) => validAccountId(id ?? undefined),
  freeBaseUrl: (...args: Parameters<typeof freeBaseUrl>) => freeBaseUrl(...args) ?? null,
  paidModelReason: (...args: Parameters<typeof paidModelReason>) => paidModelReason(...args) ?? null,
  parseModelList,
  modelListUrl,
};

type Fixture = {
  [K in keyof typeof operations]: { fn: K; in: Parameters<(typeof operations)[K]>; out: unknown };
}[keyof typeof operations];

function evaluate(row: Fixture): unknown {
  switch (row.fn) {
    case "providers": return operations.providers();
    case "providerIds": return operations.providerIds();
    case "freeProvider": return operations.freeProvider(...row.in);
    case "validAccountId": return operations.validAccountId(...row.in);
    case "freeBaseUrl": return operations.freeBaseUrl(...row.in);
    case "paidModelReason": return operations.paidModelReason(...row.in);
    case "parseModelList": return operations.parseModelList(...row.in);
    case "modelListUrl": return operations.modelListUrl(...row.in);
  }
}

test("free cloud catalog matches the fixtures used by Rust", () => {
  const file = new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/free_cloud_catalog.jsonl", import.meta.url);
  for (const [index, line] of readFileSync(file, "utf8").trimEnd().split("\n").entries()) {
    const row = JSON.parse(line) as Fixture;
    assert.deepEqual(evaluate(row), row.out, `${row.fn} on line ${index + 1}`);
  }
});
