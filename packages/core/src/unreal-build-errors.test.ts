import { test } from "node:test";
import assert from "node:assert/strict";
import { formatUbtDiagnostics, parseUbtDiagnostics, relativeToProject, ubtDiagnosticObjects } from "./unreal-build-errors.js";

const LOG = [
  "Building MyGameEditor...",
  "2>C:\\Work\\Proj\\Source\\MyGame\\MyActor.cpp(12,5): error C2065: 'Foo': undeclared identifier",
  "C:\\Work\\Proj\\Source\\MyGame\\MyActor.cpp(12,5): error C2065: 'Foo': undeclared identifier",
  "C:\\Work\\Proj\\Source\\MyGame\\MyActor.h(7): warning C4100: 'x': unreferenced parameter",
  "MyActor.cpp.obj : error LNK2019: unresolved external symbol \"void __cdecl Bar(void)\" referenced in function Baz",
  "LINK : fatal error LNK1181: cannot open input file 'x.lib'",
  "/home/u/Proj/Source/MyGame/Other.cpp:30:9: error: use of undeclared identifier 'Qux' [-Wfoo]",
  "C:\\Work\\Proj\\Source\\MyGame\\Hdr.h(3): Error: Unknown type 'FBar'",
  "Total execution time: 4.5 seconds",
].join("\r\n");

test("parseUbtDiagnostics: compiler, linker, clang and header-tool errors become structured objects", () => {
  const d = parseUbtDiagnostics(LOG);
  assert.equal(d.length, 6);
  assert.deepEqual(d[0], { severity: "error", file: "C:\\Work\\Proj\\Source\\MyGame\\MyActor.cpp", line: 12, column: 5, code: "C2065", message: "'Foo': undeclared identifier" });
  const link = d.find((x) => x.code === "LNK2019");
  assert.equal(link?.line, 0);
  assert.equal(link?.file, "MyActor.cpp.obj");
  assert.equal(d.find((x) => x.code === "LNK1181")?.file, "");
  const clang = d.find((x) => x.file.endsWith("Other.cpp"));
  assert.deepEqual([clang?.line, clang?.column, clang?.message], [30, 9, "use of undeclared identifier 'Qux'"]);
  assert.equal(d.find((x) => x.file.endsWith("Hdr.h"))?.message, "Unknown type 'FBar'");
  // Errors come before warnings, and the repeated line is listed once.
  assert.equal(d[d.length - 1]?.severity, "warning");
});

test("parseUbtDiagnostics: respects max and ignores plain output", () => {
  assert.deepEqual(parseUbtDiagnostics("Building...\nTotal execution time: 1 s"), []);
  assert.equal(parseUbtDiagnostics(LOG, 2).length, 2);
});

test("formatUbtDiagnostics: short project paths, no computer folders", () => {
  const lines = formatUbtDiagnostics(parseUbtDiagnostics(LOG));
  assert.equal(lines[0], "Source/MyGame/MyActor.cpp(12,5) C2065: 'Foo': undeclared identifier");
  assert.ok(lines.some((l) => l.startsWith("link LNK1181")));
  assert.ok(!lines.join("\n").includes("Work"));
  assert.equal(relativeToProject("D:\\a\\Plugins\\X\\y.cpp"), "Plugins/X/y.cpp");
  });

  test("ubtDiagnosticObjects: file, line, column, code, message objects, null where missing", () => {
    const objs = ubtDiagnosticObjects(parseUbtDiagnostics(LOG).filter((d) => d.severity === "error"));
    assert.equal(objs.length, 5);
    const first = objs[0];
    assert.deepEqual(Object.keys(first), ["file", "line", "column", "code", "message"]);
    assert.equal(first.file, "C:\\Work\\Proj\\Source\\MyGame\\MyActor.cpp");
    assert.equal(first.line, 12);
    assert.equal(first.column, 5);
    assert.equal(first.code, "C2065");
    assert.match(first.message, /undeclared identifier/);
    const obj2019 = objs.find((o) => o.code === "LNK2019");
    assert.ok(obj2019);
    assert.equal(obj2019.file, "MyActor.cpp.obj");
    assert.equal(obj2019.line, null);
    assert.equal(obj2019.column, null);
    const obj1181 = objs.find((o) => o.code === "LNK1181");
    assert.ok(obj1181);
    assert.equal(obj1181.file, null);
    assert.equal(obj1181.line, null);
    const uht = objs.find((o) => o.code === "UnrealHeaderTool");
    assert.ok(uht);
    assert.equal(uht.line, 3);
    assert.equal(uht.column, null);
    assert.equal(uht.code, "UnrealHeaderTool");
    // The agent's view: parseable JSON with the same five keys everywhere.
    assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(objs))[0]), ["file", "line", "column", "code", "message"]);
  });
