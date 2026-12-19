import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findTypes, renderDocs, scanProject } from "./docs-generator.js";

test("C# classes, interfaces and their doc comments", () => {
  const src = [
    "namespace Game {",
    "  /// <summary>Moves the player.</summary>",
    "  [RequireComponent(typeof(Rigidbody))]",
    "  public sealed class PlayerMover : MonoBehaviour, IDamageable {",
    "    // class NotThis : Nope {",
    '    string s = "class Fake : X {";',
    "  }",
    "  public interface IDamageable { void Hit(int n); }",
    "  public class Pool<T> : Base<T> where T : class {",
    "  }",
    "}",
  ].join("\n");
  const types = findTypes("Assets/Player.cs", src);
  assert.deepEqual(
    types.map((t) => [t.name, t.kind, t.bases, t.line]),
    [
      ["PlayerMover", "class", ["MonoBehaviour", "IDamageable"], 4],
      ["IDamageable", "interface", [], 8],
      ["Pool", "class", ["Base"], 9],
    ],
  );
  assert.equal(types[0]!.doc, "Moves the player.");
});

test("C++ / Unreal: API macro, access words, forward declarations and enum class", () => {
  const src = [
    "class UStaticMesh;",
    "enum class EMode : uint8 { A, B };",
    "/**",
    " * A door that opens.",
    " */",
    "UCLASS()",
    "class MYGAME_API ADoor : public AActor, private IOpenable",
    "{",
    "};",
    "struct FSave final { int X; };",
  ].join("\n");
  const types = findTypes("Source/Door.h", src);
  assert.deepEqual(
    types.map((t) => [t.name, t.kind, t.bases]),
    [
      ["ADoor", "class", ["AActor", "IOpenable"]],
      ["FSave", "struct", []],
    ],
  );
  assert.equal(types[0]!.doc, "A door that opens.");
  assert.equal(types[0]!.line, 7);
});

test("renderDocs writes a Mermaid diagram and a table, in Hebrew or English", () => {
  const types = findTypes("a.cs", "/// Hits | things\nclass A : B {}\ninterface B {}");
  const en = renderDocs("My game", types);
  assert.match(en, /```mermaid\nclassDiagram/);
  assert.match(en, /B <\|-- A/);
  assert.match(en, /<<interface>> B/);
  assert.match(en, /\*\*A\*\*: Hits \\\| things/);
  assert.match(en, /`a\.cs:2`/);
  const he = renderDocs("המשחק", [], "he");
  assert.match(he, /לא נמצאו מחלקות/);
});

test("scanProject reads source files and skips engine output folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-docs-"));
  try {
    await mkdir(join(root, "Assets", "Scripts"), { recursive: true });
    await mkdir(join(root, "Library"), { recursive: true });
    await writeFile(join(root, "Assets", "Scripts", "Enemy.cs"), "public class Enemy : Unit {}");
    await writeFile(join(root, "Library", "Gen.cs"), "public class Generated {}");
    await writeFile(join(root, "Assets", "notes.txt"), "class NotCode {}");
    const types = await scanProject(root);
    assert.deepEqual(
      types.map((t) => [t.name, t.file]),
      [["Enemy", "Assets/Scripts/Enemy.cs"]],
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
