import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import * as React from "react";
import { createElement, type ReactNode } from "react";
import { renderToPipeableStream, renderToString } from "react-dom/server";
import { lazyChat } from "./conversation/lazyChat";

// The shared Button is compiled without its own React import under the test runner, as in the other render tests.
(globalThis as { React?: unknown }).React = React;

function render(element: ReactNode): Promise<string> {
  return new Promise((resolve, reject) => {
    const output = new PassThrough();
    let html = "";
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => { html += chunk; });
    output.on("end", () => resolve(html));
    output.on("error", reject);
    const stream = renderToPipeableStream(element, {
      onAllReady: () => stream.pipe(output),
      onError: reject,
    });
  });
}

test("a card loader runs only when the card renders and preserves the surrounding chat", async () => {
  let loads = 0;
  const Card = lazyChat(async () => {
    loads++;
    return { default: ({ title }: { title: string }) => createElement("aside", null, title) };
  });
  const chat = (showCard: boolean) => createElement("main", null,
    createElement("p", null, "Transcript"),
    showCard && createElement(Card, { title: "Task plan" }),
    createElement("textarea", { "aria-label": "Compose" }),
  );

  const textOnly = await render(chat(false));
  assert.match(textOnly, /Transcript/);
  assert.match(textOnly, /Compose/);
  assert.equal(loads, 0);

  const pending = renderToString(chat(true));
  assert.match(pending, /chat-lazy-placeholder/);
  assert.match(pending, /Transcript/);
  assert.match(pending, /Compose/);
  const withCard = await render(chat(true));
  assert.match(withCard, /<aside>Task plan<\/aside>/);
  assert.doesNotMatch(withCard, /chat-lazy-placeholder/);
  assert.equal(loads, 1);
});

test("a failed card import leaves its text visible and offers a retry", async () => {
  const Card = lazyChat(async () => {
    throw new Error("Details of the import failure");
  }, ({ text }: { text: string }) => text);
  const html = await render(createElement(Card, { text: "Translated answer" }));
  assert.match(html, /Translated answer/);
  assert.match(html, /chat-lazy-error/);
  assert.match(html, /<button[^>]*>(?:Retry|נסה שוב)<\/button>/);
  assert.doesNotMatch(html, /Details of the import failure/);
});
