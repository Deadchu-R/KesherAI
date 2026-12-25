import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanShortcut } from "./menu-shortcuts.js";

test("a valid shortcut passes through cleaned", () => {
  const got = cleanShortcut({ id: "docs", label: "  My   Docs  ", icon: "📄", href: "  #/docs  " });
  assert.deepEqual(got, { id: "docs", label: "My Docs", icon: "📄", href: "#/docs" });
});

test("a web address passes, http and https", () => {
  assert.ok(!("error" in cleanShortcut({ label: "Example", href: "https://example.com/a?b=1" })));
  assert.ok(!("error" in cleanShortcut({ label: "Example", href: "http://example.com" })));
});

test("a missing or empty label is an error", () => {
  assert.ok("error" in cleanShortcut({ href: "#/models" }));
  assert.ok("error" in cleanShortcut({ label: "", href: "#/models" }));
  assert.ok("error" in cleanShortcut({ label: "   ", href: "#/models" }));
});

test("a missing or empty href is an error", () => {
  assert.ok("error" in cleanShortcut({ label: "Models" }));
  assert.ok("error" in cleanShortcut({ label: "Models", href: "" }));
  assert.ok("error" in cleanShortcut({ label: "Models", href: "   " }));
});

test("only a KesherAI page or a web address is accepted", () => {
  assert.ok("error" in cleanShortcut({ label: "x", href: "javascript:alert(1)" }));
  assert.ok("error" in cleanShortcut({ label: "x", href: "file:///C:/Windows" }));
  assert.ok("error" in cleanShortcut({ label: "x", href: "ftp://example.com" }));
  assert.ok("error" in cleanShortcut({ label: "x", href: "models" }));
  assert.ok("error" in cleanShortcut({ label: "x", href: "#models" }));
  assert.ok("error" in cleanShortcut({ label: "x", href: '#/a"><script>' }));
});

test("an overlong label is trimmed to 40 characters", () => {
  const got = cleanShortcut({ label: "a".repeat(50), href: "#/models" });
  assert.ok(!("error" in got));
  assert.equal(got.label.length, 40);
  assert.equal(got.label, "a".repeat(40));
});

test("an overlong web address is refused, one of exactly 500 passes", () => {
  const base = "https://example.com/";
  const at500 = base + "a".repeat(500 - base.length);
  assert.ok(!("error" in cleanShortcut({ label: "x", href: at500 })));
  assert.ok("error" in cleanShortcut({ label: "x", href: at500 + "a" }));
});

test("an icon is kept, trimmed to two characters, and dropped when blank", () => {
  const one = cleanShortcut({ label: "x", href: "#/models", icon: "🤖" });
  assert.ok(!("error" in one));
  assert.equal(one.icon, "🤖");
  const many = cleanShortcut({ label: "x", href: "#/models", icon: "🤖🚀⭐" });
  assert.ok(!("error" in many));
  assert.equal(many.icon, "🤖🚀");
  const blank = cleanShortcut({ label: "x", href: "#/models", icon: "   " });
  assert.ok(!("error" in blank));
  assert.ok(!("icon" in blank));
});

test("a valid image is kept, anything else is dropped", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const kept = cleanShortcut({ label: "x", href: "#/models", image: png });
  assert.ok(!("error" in kept));
  assert.equal(kept.image, png);
  for (const image of ["data:text/plain;base64,aGk=", "data:image/png;base64,not base64!", "https://example.com/icon.png", 42]) {
    const got = cleanShortcut({ label: "x", href: "#/models", image: image as string });
    assert.ok(!("error" in got));
    assert.ok(!("image" in got), String(image));
  }
});

test("an overlong image is dropped", () => {
  const image = "data:image/png;base64," + "A".repeat(70_001);
  const got = cleanShortcut({ label: "x", href: "#/models", image });
  assert.ok(!("error" in got));
  assert.ok(!("image" in got));
});

test("a valid id is kept, an invalid one is replaced with a new one", () => {
  const kept = cleanShortcut({ id: "my-shortcut_1", label: "x", href: "#/models" });
  assert.ok(!("error" in kept));
  assert.equal(kept.id, "my-shortcut_1");
  for (const id of ["", "has space", "a".repeat(41), "bad/id"]) {
    const got = cleanShortcut({ id, label: "x", href: "#/models" });
    assert.ok(!("error" in got));
    assert.notEqual(got.id, id);
    assert.match(got.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  }
});
