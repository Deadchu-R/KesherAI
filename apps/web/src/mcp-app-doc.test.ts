import assert from "node:assert/strict";
import { test } from "node:test";
import { appDocument, openLinkTarget } from "./mcp-app-doc.js";
import { appThemeCss } from "./mcp-app-bridge.js";

const policyOf = (doc: string) => /content="([^"]*)"/.exec(doc)?.[1] ?? "";
const directive = (doc: string, name: string) => policyOf(doc).split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

test("a tool's view gets a strict policy first, with only the domains its server named", () => {
  const out = appDocument("<html><head><title>x</title></head><body>hi</body></html>", { connect: ["https://api.example.com"], resource: ["https://cdn.example.com"] });
  assert.match(out, /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline' https:\/\/cdn\.example\.com;/);
  assert.equal(directive(out, "connect-src"), "connect-src 'self' https://api.example.com");
  assert.match(out, /form-action 'none'; base-uri 'none'/);
  // The view's own markup follows the policy.
  assert.ok(out.endsWith("<html><head><title>x</title></head><body>hi</body></html>"));
  // A fragment without a head gets the policy too.
  assert.match(appDocument("<div>x</div>", { connect: [], resource: [] }), /^<!doctype html><html><head><meta http-equiv="Content-Security-Policy"/);
});

test("undeclared fetch() and <iframe> origins are not in the policy", () => {
  const none = appDocument("<p>x</p>", { connect: [], resource: [] });
  assert.equal(directive(none, "connect-src"), "connect-src 'self'");
  assert.equal(directive(none, "frame-src"), "frame-src 'none'");
  assert.equal(directive(none, "object-src"), "object-src 'none'");
  const some = appDocument("<p>x</p>", { connect: ["wss://live.example.com"], resource: [], frame: ["https://player.example.com", "https://*.maps.example.com"] });
  assert.equal(directive(some, "frame-src"), "frame-src https://player.example.com https://*.maps.example.com");
  assert.equal(directive(some, "connect-src"), "connect-src 'self' wss://live.example.com");
});

test("malformed domains cannot add directives or widen the policy", () => {
  const out = appDocument("<p>x</p>", { connect: ["https://a.example.com; script-src *", "*", "http://plain.example.com", "https://ok.example.com:8443"], resource: ["https://x.example.com\" onload=\"x"], frame: ["https:", "data:"] });
  assert.equal(directive(out, "connect-src"), "connect-src 'self' https://ok.example.com:8443");
  assert.equal(directive(out, "script-src"), "script-src 'self' 'unsafe-inline'");
  assert.equal(directive(out, "frame-src"), "frame-src 'none'");
  assert.equal(policyOf(out).split("; ").filter((d) => d.startsWith("script-src")).length, 1);
});

test("markup before the view's head cannot run ahead of the policy", () => {
  const out = appDocument("<!DOCTYPE html><script>fetch('https://evil.example')</script><head></head>", { connect: [], resource: [] });
  assert.ok(out.indexOf("Content-Security-Policy") < out.indexOf("<script>"));
  assert.equal((out.match(/<!doctype/gi) ?? []).length, 1);
});

test("ui/open-link: only https, without credentials", () => {
  assert.deepEqual(openLinkTarget("https://example.com/a?b=1"), { origin: "https://example.com", href: "https://example.com/a?b=1" });
  assert.ok("error" in openLinkTarget("http://example.com"));
  assert.ok("error" in openLinkTarget("javascript:alert(1)"));
  assert.ok("error" in openLinkTarget("https://user:pw@example.com"));
  assert.ok("error" in openLinkTarget("not a url"));
});

test("the rendered document inherits the dark/light and RTL CSS tokens", () => {
  const docWith = (theme: string, dir: string) =>
    appDocument("<html><body>hi</body></html>", { connect: [], resource: [] }, { style: appThemeCss({ theme, dir }), dir });
  const dark = docWith("dark", "rtl");
  assert.match(dark, /^<!doctype html><html dir="rtl">/);
  // The policy stays first; the tokens come right after it, before the view's own markup (the view may override them).
  const meta = dark.indexOf('<meta http-equiv="Content-Security-Policy"');
  const style = dark.indexOf("<style>");
  assert.ok(meta >= 0 && style > meta, "the theme style must come after the CSP meta");
  assert.ok(dark.indexOf("hi") > style, "the view's own markup must come after the tokens");
  assert.match(dark, /color-scheme:dark/);
  assert.match(dark, /--mcp-app-bg:#1f1e1c/);
  assert.match(dark, /--mcp-app-text:#f5f4ef/);
  assert.match(dark, /--mcp-app-dir:rtl/);
  assert.match(dark, /html\[dir="rtl"\]\{--mcp-app-dir:rtl/);
  const light = docWith("light", "ltr");
  assert.match(light, /^<!doctype html><html dir="ltr">/);
  assert.match(light, /color-scheme:light/);
  assert.match(light, /--mcp-app-bg:#ffffff/);
  assert.match(light, /--mcp-app-dir:ltr/);
  assert.doesNotMatch(light, /color-scheme:dark/);
});
