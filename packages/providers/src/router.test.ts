import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { routeRequest } from "./router.js";

describe("routeRequest", () => {
  test("Hebrew text routes to hebrew even with an image attached", () => {
    assert.equal(
      routeRequest({ text: "שלום עולם", parts: [{ type: "image" }] }),
      "hebrew",
    );
  });

  test("image attachment without Hebrew routes to vision", () => {
    assert.equal(routeRequest({ text: "what is this?", parts: [{ type: "image" }] }), "vision");
  });

  test("fenced code block routes to code", () => {
    assert.equal(routeRequest({ text: "here:\n```ts\nconsole.log(1);\n```" }), "code");
  });

  test("explicit deep_offline hint wins over plain chat text", () => {
    assert.equal(routeRequest({ text: "summarise this paper", taskHint: "deep_offline" }), "deep_offline");
  });

  test("plain English text without signals falls back to chat", () => {
    assert.equal(routeRequest({ text: "hello there" }), "chat");
  });

  test("empty input falls back to chat", () => {
    assert.equal(routeRequest({}), "chat");
  });
});