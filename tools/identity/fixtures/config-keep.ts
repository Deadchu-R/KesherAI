/** Golden cases for config_keep.rs (KS1.2): config-keep.ts and safe-json.ts. Made-up data only. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEPT_DEFAULTS, keepInstalledValues, type KeptDefault } from "../../../packages/core/src/config-keep.js";
import { isRecord, readJsonOr, writeJsonAtomic } from "../../../packages/core/src/safe-json.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

add("table", null, KEPT_DEFAULTS);

const own: KeptDefault[] = [
  { since: 1, path: ["a"], before: { deep: [1, "two"] } },
  { since: 1, path: ["b", "c", "d"], before: null },
  { since: 4, path: ["e"], before: 0.5 },
];
const files = [
  "{}",
  '{"defaultsKept":1}',
  '{"defaultsKept":2,"taskInbox":{}}',
  '{"defaultsKept":3}',
  '{"defaultsKept":99}',
  '{"defaultsKept":"3"}',
  '{"defaultsKept":1.5,"z":1}',
  '{"taskInbox":null,"privacy":[],"quickAsk":"on"}',
  '{"taskInbox":{"opencode":5,"autonomy":{"autoMerge":false},"baseCheck":""},"privacy":{"codeToTraining":null}}',
  '{"name":"מסמך","taskInbox":{"x":1e2,"2":"b","1":"a","x":3}}',
  '{"b":{"c":{}},"a":false}',
  '{"b":{"c":7}}',
];
for (const text of files) {
  for (const installed of [true, false]) {
    for (const [name, table] of [["kept", KEPT_DEFAULTS], ["own", own], ["none", []]] as const) {
      const stored = JSON.parse(text) as Record<string, unknown>;
      const changed = keepInstalledValues(stored, installed, table);
      add("keep", { text, installed, table: name === "own" ? own : name }, { changed, file: JSON.stringify(stored) });
    }
  }
}

const dir = mkdtempSync(join(tmpdir(), "kesher-keep-"));
const file = join(dir, "state.json");
const texts = ["", "{", "{}", '{"a":1,"a":2.50}', "[1,2]", "null", '"x"', "3", "\ufeff{}", ' {"10":1,"b":2,"2":3} \n', '{"a":1}x', "{'a':1}", "01", '{"e":1E3,"m":-0}'];
for (const text of texts) {
  writeFileSync(file, text);
  add("read", text, await readJsonOr(file, { fallback: true }, isRecord));
}
add("read", null, await readJsonOr(join(dir, "absent.json"), { fallback: true }, isRecord));
for (const value of [{}, [], null, "א\n\u0001", { b: 1e21, a: [null, true, -0, 1e-7] }]) {
  await writeJsonAtomic(file, value);
  add("write", value, { file: readFileSync(file, "utf8"), record: isRecord(value) });
}
rmSync(dir, { recursive: true, force: true });

writeGolden("config-keep", cases);
