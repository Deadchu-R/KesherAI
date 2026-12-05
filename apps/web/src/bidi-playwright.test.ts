/**
 * Bidirectional rendering, checked in a real browser: a Hebrew sentence that carries an English model name and an
 * English code path must lay out right-to-left with its full stop at the left end of the line, and an English sentence
 * must do the opposite. The DOM's text order is never wrong — only where the glyphs land is — so this drives Chrome
 * over the HTML the real RichText component renders, instead of reading attributes back out of it.
 *
 * Playwright's own Chromium is used when it has been downloaded; otherwise the Chrome installed on the machine
 * (`channel: "chrome"`), which is the normal state of a KesherAI install.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { test } from "node:test";
import { chromium, type Browser } from "playwright";
import { RichText } from "./RichText.js";

// The app's sources import React as a type only: its bundler compiles JSX with the automatic runtime, while `tsx`
// (the test runner) uses the classic one and calls `React.createElement`. Give the modules that global here, before
// anything is rendered.
(globalThis as { React?: typeof React }).React = React;

/** A Hebrew sentence with an English model name and an English code path inside it. */
const HE = "המודל qwen-image-2512-Q4_K_M.gguf נטען מקובץ src/app.ts.";
/** The same sentence in English: here the full stop belongs at the other end of the line. */
const EN = "The model qwen-image-2512-Q4_K_M.gguf loaded from src/app.ts.";

/** The English runs that must each sit in one isolated element, in either sentence. */
const RUNS = ["qwen-image-2512-Q4_K_M.gguf", "src/app.ts"];

/**
 * Playwright's own Chromium when it has been downloaded, otherwise the Chrome installed on this machine.
 *
 * @returns The options to launch a browser with.
 */
function launchOptions(): Parameters<typeof chromium.launch>[0] {
  try {
    if (existsSync(chromium.executablePath())) return {};
  } catch {
    // No bundled browser at all — fall through to the installed Chrome.
  }
  return { channel: "chrome" };
}

/** What the browser did with one message: its directions, where the full stop landed, and what is isolated. */
interface Layout {
  /** Direction of the message's own container (`.msg-text`). */
  containerDir: string;
  /** Direction of its first paragraph. */
  paragraphDir: string;
  /** Centre of the full stop that ends the sentence, in page pixels. */
  periodX: number;
  /** Centre of the whole line, in page pixels. */
  lineX: number;
  /** Every isolated run, as `ltr:` plus its text. */
  runs: string[];
  /** The paragraph's text in the logical order the model wrote it. */
  text: string;
}

/**
 * Render one message through the real RichText component and measure it in the browser.
 *
 * @param browser - A launched browser.
 * @param dir - The direction of the page around the message (the Hebrew UI is `rtl`, the English one `ltr`).
 * @param text - The message.
 * @returns What the browser did with it.
 */
async function layout(browser: Browser, dir: "rtl" | "ltr", text: string): Promise<Layout> {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    const html = renderToStaticMarkup(React.createElement(RichText, { text }));
    await page.setContent(`<div id="root" dir="${dir}"></div>`);
    await page.evaluate((markup: string) => {
      document.getElementById("root")!.innerHTML = markup;
    }, html);
    return await page.evaluate((): Layout => {
      const container = document.querySelector(".msg-text")!;
      const paragraph = container.querySelector("p")!;
      const line = document.createRange();
      line.selectNodeContents(paragraph);
      const rects = [...line.getClientRects()].filter((r) => r.width > 0);
      const left = Math.min(...rects.map((r) => r.left));
      const right = Math.max(...rects.map((r) => r.right));
      // The last non-empty text node ends the sentence, so its final "." is the character to watch.
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      let last: Text | null = null;
      let node: Node | null;
      while ((node = walker.nextNode())) if (node.textContent?.trim()) last = node as Text;
      const source = last!.textContent!;
      const at = source.lastIndexOf(".");
      const stop = document.createRange();
      stop.setStart(last!, at);
      stop.setEnd(last!, at + 1);
      const glyph = stop.getBoundingClientRect();
      return {
        containerDir: getComputedStyle(container).direction,
        paragraphDir: getComputedStyle(paragraph).direction,
        periodX: (glyph.left + glyph.right) / 2,
        lineX: (left + right) / 2,
        runs: [...paragraph.querySelectorAll("bdi")].map((b) => `${b.getAttribute("dir") ?? ""}:${b.textContent ?? ""}`),
        text: paragraph.textContent ?? "",
      };
    });
  } finally {
    await page.close();
  }
}

/**
 * Every English run of the sentence is isolated in one `<bdi dir="ltr">`, so the spaces and the full stop
 * around it cannot be pulled into the run.
 *
 * @param m - The measured layout.
 */
function assertIsolated(m: Layout): void {
  for (const run of RUNS) assert.ok(m.runs.includes(`ltr:${run}`), `isolated runs: ${m.runs.join(" | ")}`);
}

test("a Hebrew sentence with an English model name and code path renders right-to-left", async () => {
  const browser = await chromium.launch(launchOptions());
  try {
    const m = await layout(browser, "rtl", HE);
    assert.equal(m.containerDir, "rtl", "the message picks Hebrew, not the page's default");
    assert.equal(m.paragraphDir, "rtl", "the paragraph lays out right-to-left");
    assert.equal(m.text, HE, "the logical text the model wrote is unchanged");
    assertIsolated(m);
    assert.ok(m.periodX < m.lineX, `the full stop is at the left end of the line (stop ${m.periodX}, line ${m.lineX})`);
  } finally {
    await browser.close();
  }
});

test("the same Hebrew sentence picks Hebrew inside an English page, not the page's direction", async () => {
  const browser = await chromium.launch(launchOptions());
  try {
    const m = await layout(browser, "ltr", HE);
    assert.equal(m.containerDir, "rtl", "the message does not inherit the page's left-to-right direction");
    assert.equal(m.paragraphDir, "rtl", "the paragraph still lays out right-to-left");
    assertIsolated(m);
    assert.ok(m.periodX < m.lineX, `the full stop is at the left end of the line (stop ${m.periodX}, line ${m.lineX})`);
  } finally {
    await browser.close();
  }
});

test("an English sentence renders left-to-right with the full stop at the right end", async () => {
  const browser = await chromium.launch(launchOptions());
  try {
    const m = await layout(browser, "ltr", EN);
    assert.equal(m.containerDir, "ltr", "the message picks English");
    assert.equal(m.paragraphDir, "ltr", "the paragraph lays out left-to-right");
    assert.equal(m.text, EN, "the logical text the model wrote is unchanged");
    assert.ok(m.periodX > m.lineX, `the full stop is at the right end of the line (stop ${m.periodX}, line ${m.lineX})`);
  } finally {
    await browser.close();
  }
});
