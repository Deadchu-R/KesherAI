import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  godotEditDiff,
  parseUnityBefore,
  unityAddComponentDiff,
  unityCreateDiff,
  unityModifyDiff,
  unrealMaterialDiff,
  type UnityBefore,
  type UnrealSlots,
} from "./scene-diff-build.js";
import type { SceneUndo } from "@kesher/shared";
import type { SceneChange } from "./unity-edit-tools.js";

const FIXTURE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../apps/kesherd/crates/kesher-core/tests/fixtures/scene_diff_build.jsonl",
);

interface FixtureCase {
  fn: string;
  in: Record<string, unknown>;
  out: unknown;
}

const fromJsonBefore = (v: unknown): Array<UnityBefore | undefined> | undefined =>
  Array.isArray(v) ? v.map((x) => (x === null ? undefined : (x as UnityBefore))) : undefined;

test("scene_diff_build fixture matches TypeScript output byte-for-byte", () => {
  const lines = readFileSync(FIXTURE, "utf8").trimEnd().split("\n");
  assert.ok(lines.length > 0);
  for (const [i, line] of lines.entries()) {
    const c = JSON.parse(line) as FixtureCase;
    let actual: unknown;
    switch (c.fn) {
      case "parseUnityBefore":
        actual = parseUnityBefore(c.in.text as string, c.in.count as number) ?? null;
        break;
      case "unityModifyDiff":
        actual = unityModifyDiff(
          c.in.changes as SceneChange[],
          fromJsonBefore(c.in.before),
          c.in.scene as string | undefined,
        );
        break;
      case "unityCreateDiff":
        actual = unityCreateDiff(c.in);
        break;
      case "unityAddComponentDiff":
        actual = unityAddComponentDiff(c.in);
        break;
      case "godotEditDiff":
        actual = godotEditDiff(
          c.in.ops as Array<Record<string, unknown>>,
          c.in.current as Record<string, Record<string, unknown> | undefined>,
          c.in.scene as string | undefined,
        );
        break;
      case "unrealMaterialDiff":
        actual = unrealMaterialDiff(
          c.in as {
            level: string;
            actor: string;
            actorClass?: string;
            component: string;
            slot: string;
            material: string;
            slots?: UnrealSlots[];
            undo: SceneUndo;
          },
        );
        break;
      default:
        assert.fail(`line ${i + 1}: unknown fn ${c.fn}`);
    }
    const normOut = c.fn === "parseUnityBefore" && Array.isArray(actual)
      ? actual.map((x) => (x === undefined ? null : x))
      : actual;
    assert.equal(JSON.stringify(normOut), JSON.stringify(c.out), `line ${i + 1} (${c.fn})`);
  }
});
