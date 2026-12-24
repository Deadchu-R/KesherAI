import assert from "node:assert/strict";
import { test } from "node:test";
import {
  baseType, bracketProblems, chainBefore, close, declaredType, membersAfter,
  missingUsings, ownMembers, projectTypes, setProjectTypes, suggestAt,
} from "./csharp-suggest";

test("declaredType: reads an attributed field and infers a local from GetComponent", () => {
  const text = [
    "// Movement state",
    '[Header("Movement")]',
    "private UnityEngine.Vector3[] points;",
    "var target = gameObject.GetComponent<Transform>();",
  ].join("\r\n");
  assert.equal(declaredType(text, "points"), "UnityEngine.Vector3[]");
  assert.equal(declaredType(text, "target"), "Transform");
  assert.equal(declaredType("", "points"), undefined);
});

test("declaredType: ignores declarations in line comments", { todo: "The declaration regex scans comment text" }, () => {
  const text = "// GameObject actor;\r\nTransform actor;";
  assert.equal(declaredType(text, "actor"), "Transform");
});

test("baseType: removes namespaces, generic arguments, or array brackets", () => {
  assert.equal(baseType("System.Collections.Generic.List<UnityEngine.Vector3>"), "List");
  assert.equal(baseType("UnityEngine.Vector3[]"), "Vector3");
  assert.equal(baseType("Transform"), "Transform");
  assert.equal(baseType(""), "");
});

test("membersAfter: resolves instance chains and filters static members", () => {
  const text = '// Owner\r\nstring caption = "Player";\r\nGameObject actor;';
  const instance = membersAfter(text, "actor.transform");
  assert.ok(instance);
  assert.equal(instance.statics, false);
  assert.deepEqual(instance.members.find((member) => member.name === "position"), {
    name: "position", kind: "prop", type: "Vector3",
  });

  const statics = membersAfter("", "Vector3");
  assert.ok(statics);
  assert.equal(statics.statics, true);
  assert.equal(statics.members.some((member) => member.name === "zero"), true);
  assert.equal(statics.members.some((member) => member.name === "x"), false);
  assert.equal(membersAfter("", ""), undefined);
  assert.equal(membersAfter("", "actor.transform"), undefined);
});

test("chainBefore: extracts the receiver before a dot and a partial member name", () => {
  assert.equal(chainBefore("GetComponent<Transform>().position.ma"), "GetComponent<Transform>().position");
  assert.equal(chainBefore('Trace("player"); /* comment */ actor.'), "actor");
  assert.equal(chainBefore("actor.\r\n"), undefined);
  assert.equal(chainBefore('Trace("actor.");'), undefined);
  assert.equal(chainBefore(""), undefined);
});

test("ownMembers: finds fields and methods in a CRLF script", () => {
  const text = [
    "// private int ignored;",
    'private string caption = "private int fake;";',
    "private void Move(float speed) {",
    "}",
  ].join("\r\n");
  assert.deepEqual(ownMembers(text), [
    { name: "caption", kind: "field", detail: "string" },
    { name: "Move", kind: "method", detail: "void Move(float speed)" },
  ]);
  assert.deepEqual(ownMembers(""), []);
});

test("ownMembers: ignores fields in block comments", { todo: "The member regex scans block comment lines" }, () => {
  assert.deepEqual(ownMembers("/*\r\nprivate int hidden;\r\n*/"), []);
});

test("bracketProblems: skips comments and quoted brackets and reports source offsets", () => {
  const text = [
    "{",
    '  Log("]"); /* ( */',
    "  char marker = '}'; // [",
    ")",
  ].join("\r\n");
  assert.deepEqual(bracketProblems(text), [
    { index: text.length - 1, message: '")" closes nothing here' },
    { index: 0, message: '"{" is never closed' },
  ]);
  assert.deepEqual(bracketProblems("{ Log(items[0]); } // unmatched ["), []);
  assert.deepEqual(bracketProblems(""), []);
});

test("bracketProblems: ignores brackets in multiline verbatim strings", { todo: "The quoted-text scan stops at the newline" }, () => {
  assert.deepEqual(bracketProblems('string sample = @"first line\r\n]";'), []);
});

test("missingUsings: reports the first code use after comments and strings in CRLF text", () => {
  const text = [
    "// HashSet<int> ignored;",
    'string caption = "HashSet<int>";',
    "HashSet<int> ids;",
    "Queue<int> pending;",
  ].join("\r\n");
  assert.deepEqual(missingUsings(text), [
    { index: text.indexOf("HashSet<int> ids"), type: "HashSet", ns: "System.Collections.Generic" },
  ]);
  assert.deepEqual(missingUsings("using System.Collections.Generic;\r\n" + text), []);
  assert.deepEqual(missingUsings(""), []);
});

test("missingUsings: ignores types in block comments", { todo: "The using check only strips line comments and quoted strings" }, () => {
  assert.deepEqual(missingUsings("/*\r\nHashSet<int> ignored;\r\n*/"), []);
});

test("close: allows at most two edits, ignoring case", () => {
  assert.equal(close("TRANSFRM", "Transform"), true);
  assert.equal(close("cat", "dog"), false);
  assert.equal(close("", "ab"), true);
  assert.equal(close("", "abc"), false);
  assert.equal(close("", ""), true);
  assert.equal(close('// "x"\r\n', '// "X"\n'), true);
});

test("suggestAt: offers global suggestions for an empty file and at the start of a script", () => {
  const keyword = { label: "return", kind: "keyword", insert: "return" };
  assert.deepEqual(suggestAt("", 0).find((item) => item.label === "return"), keyword);
  const text = '// Try "Debug."\r\nprivate int score;\r\nDebug.';
  const suggestions = suggestAt(text, 0);
  assert.deepEqual(suggestions.find((item) => item.label === "return"), keyword);
  assert.deepEqual(suggestions.find((item) => item.label === "score"), {
    label: "score", kind: "field", detail: "int", insert: "score",
  });
  assert.equal(suggestions.some((item) => item.label === "Log"), false);
});

test("suggestAt: offers members at an interior cursor and at the end of a CRLF script", () => {
  const text = '// Vector3.\r\nstring caption = "Time.";\r\nDebug.Log\r\ntransform.position.';
  const debug = suggestAt(text, text.indexOf("Debug.Log") + "Debug.Lo".length);
  assert.deepEqual(debug.find((item) => item.label === "Log"), {
    label: "Log", kind: "method", detail: "Log(object message)", insert: "Log(",
  });
  assert.deepEqual(debug.find((item) => item.label === "Break"), {
    label: "Break", kind: "method", detail: "Break()", insert: "Break()",
  });
  const position = suggestAt(text, text.length);
  assert.deepEqual(position.find((item) => item.label === "x"), {
    label: "x", kind: "prop", detail: "float", insert: "x",
  });
  assert.equal(position.some((item) => item.label === "zero"), false);
  assert.deepEqual(suggestAt("unknown.", "unknown.".length), []);
});

test("suggestAt: offers Unity attribute snippets inside an attribute", () => {
  assert.deepEqual(suggestAt("[He", 3).find((item) => item.label === "Header"), {
    label: "Header", kind: "snippet", doc: "A bold title above the next fields in the Inspector", insert: 'Header("$1")',
  });
});

test("setProjectTypes: replaces and clears the project's class suggestions", () => {
  const originalTypes = projectTypes;
  try {
    setProjectTypes(["PatrolRoute"]);
    assert.deepEqual(projectTypes, ["PatrolRoute"]);
    assert.deepEqual(suggestAt("", 0).find((item) => item.label === "PatrolRoute"), {
      label: "PatrolRoute", kind: "class", detail: "Script in this project", insert: "PatrolRoute",
    });
    setProjectTypes([]);
    assert.deepEqual(projectTypes, []);
    assert.equal(suggestAt("", 0).some((item) => item.label === "PatrolRoute"), false);
  } finally {
    setProjectTypes(originalTypes);
  }
});
