import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ServerLinkConfirm } from "./ServerLinkConfirm";

// The component files use the JSX of the build (automatic); the test runner compiles them the classic way.
(globalThis as { React?: unknown }).React = React;

// ServerLinkConfirm measured in a real Chromium page with the app's own styles.css: a bottom sheet at 390 px, the same
// card as a centered dialog at 1280 px, and the in-chat card. Every run checks the acceptance itself — 44 x 44 px touch
// targets, at least 12 px between Reject and Approve, and no focus (and no autofocus) on Approve. Skipped where
// Playwright's Chromium cannot start.

const LINK = {
  host: "192.168.1.20:8765",
  endpoint: "https://192.168.1.20:8765/api?device=phone",
  sas: "SharedAccessSignature sr=192.168.1.20&sig=EXAMPLE&se=2026-12-12",
};

const styles = await readFile(new URL("./styles.css", import.meta.url), "utf8");

let chromium: typeof import("playwright").chromium | undefined;
try {
  ({ chromium } = await import("playwright"));
} catch {
  // No Playwright in this install; the tests below skip instead of failing.
}

/** The card rendered to HTML, shown in a page that carries the app's real stylesheet. */
function pageHtml(variant: "overlay" | "chat"): string {
  const body = renderToStaticMarkup(createElement(ServerLinkConfirm, { ...LINK, variant }));
  const head =
    '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    // The runner compiles with keepNames, and its __name helper exists only in Node — the page needs its own.
    "<script>globalThis.__name = (f) => f;</script>" +
    `<style>${styles}</style>`;
  return `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;
}

/** What the browser really laid out, in CSS pixels of the viewport. */
interface Shot {
  position: string;
  card: Box;
  approve: Box;
  reject: Box;
  gap: number;
  approveFocused: boolean;
  rejectAutofocus: boolean;
  approveAutofocus: boolean;
  ltr: number;
  disclosureLtr: number;
  title: string;
}

interface Box {
  w: number;
  h: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

let browser: import("playwright").Browser | undefined;

/** Where Playwright's own Chromium was never installed (`playwright install`), a system Chrome or Edge still runs the
 *  same pages — the same list scripts/ui-check.mjs uses. */
const systemChrome = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => !!p && existsSync(p));

/** A Chromium to measure in: Playwright's own, else the system Chrome/Edge, else nothing (the tests skip). */
async function launch(): Promise<import("playwright").Browser | undefined> {
  if (!chromium) return undefined;
  const own = await chromium.launch().catch(() => undefined);
  if (own) return own;
  if (!systemChrome) return undefined;
  return chromium.launch({ executablePath: systemChrome, args: ["--no-sandbox"] }).catch(() => undefined);
}

/** Opens the card in Chromium at one width and reads back its geometry and focus. */
async function measure(width: number, height: number, variant: "overlay" | "chat"): Promise<Shot | null> {
  browser ??= await launch();
  if (!browser) return null;
  const page = await browser.newPage({ viewport: { width, height } });
  try {
    await page.setContent(pageHtml(variant), { waitUntil: "load" });
    // A headless page is not focused, and Chromium only honours autofocus in a focused document.
    await page.bringToFront();
    return await page.evaluate(() => {
      const box = (sel: string): Box => {
        const b = document.querySelector(sel)!.getBoundingClientRect();
        return { w: b.width, h: b.height, left: b.left, right: b.right, top: b.top, bottom: b.bottom };
      };
      const approve = document.querySelector('[data-testid="server-link-approve"]') as HTMLButtonElement | null;
      const reject = document.querySelector('[data-testid="server-link-reject"]') as HTMLButtonElement | null;
      const root = document.querySelector(".slc-overlay, .slc-chat");
      const approveBox = box('[data-testid="server-link-approve"]');
      const rejectBox = box('[data-testid="server-link-reject"]');
      return {
        position: root ? getComputedStyle(root).position : "missing",
        card: box(".slc-card"),
        approve: approveBox,
        reject: rejectBox,
        gap: approveBox.left - rejectBox.right,
        approveFocused: document.activeElement === approve,
        rejectAutofocus: reject ? reject.hasAttribute("autofocus") : false,
        approveAutofocus: approve ? approve.hasAttribute("autofocus") : true,
        ltr: document.querySelectorAll('bdi[dir="ltr"]').length,
        disclosureLtr: document.querySelectorAll(".slc-disclosure bdi[dir='ltr']").length,
        title: document.querySelector(".slc-title")?.textContent ?? "",
      };
    });
  } finally {
    await page.close();
  }
}

/** The acceptance, on one rendered card: finger-size buttons, 12 px apart, Approve never focused. */
function assertFingers(s: Shot, where: string): void {
  assert.ok(s.approve.w >= 44, `${where}: Approve is ${s.approve.w}px wide, under 44`);
  assert.ok(s.approve.h >= 44, `${where}: Approve is ${s.approve.h}px tall, under 44`);
  assert.ok(s.reject.w >= 44, `${where}: Reject is ${s.reject.w}px wide, under 44`);
  assert.ok(s.reject.h >= 44, `${where}: Reject is ${s.reject.h}px tall, under 44`);
  assert.ok(s.gap >= 12, `${where}: the gap between Reject and Approve is ${s.gap}px, under 12`);
  assert.equal(s.rejectAutofocus, true, `${where}: the safe choice (Reject) carries the autofocus, not Approve`);
  assert.equal(s.approveFocused, false, `${where}: Approve must not hold the focus`);
  assert.equal(s.approveAutofocus, false, `${where}: Approve must not be autofocused`);
}

after(async () => {
  await browser?.close();
});

test("a 390 px phone: a bottom sheet with 44 px targets, 12 px apart, Approve not focused", async (t) => {
  const s = await measure(390, 844, "overlay");
  if (!s) return t.skip("Chromium is not available here");
  assert.equal(s.position, "fixed", "the sheet overlays the app");
  assert.ok(Math.abs(s.card.bottom - 844) <= 1, `the sheet sits at the bottom (its bottom is ${s.card.bottom})`);
  assert.ok(s.card.w <= 390, `the sheet fits the phone (${s.card.w}px wide)`);
  assertFingers(s, "phone");
  assert.equal(s.rejectAutofocus, true, "the safe choice (Reject) carries the autofocus, not Approve");
  assert.ok(s.ltr >= 3, `host, endpoint and SAS are each in <bdi dir="ltr"> (${s.ltr} found)`);
  assert.ok(s.disclosureLtr >= 2, `endpoint and SAS are in the disclosure, LTR (${s.disclosureLtr} found)`);
  assert.ok(s.title.length > 0, "the card has a title");
});

test("a 1280 px desktop: the same card as a centered dialog of at most 480 px", async (t) => {
  const s = await measure(1280, 800, "overlay");
  if (!s) return t.skip("Chromium is not available here");
  assert.equal(s.position, "fixed", "the dialog overlays the app");
  assert.ok(s.card.w <= 480, `the dialog is ${s.card.w}px wide, over 480`);
  assert.ok(Math.abs(s.card.bottom - 800) > 1, "the dialog is not stuck to the bottom on a desktop");
  const cx = (s.card.left + s.card.right) / 2;
  const cy = (s.card.top + s.card.bottom) / 2;
  assert.ok(Math.abs(cx - 640) <= 1, `centered horizontally (its centre is ${cx})`);
  assert.ok(Math.abs(cy - 400) <= 1, `centered vertically (its centre is ${cy})`);
  assertFingers(s, "desktop");
  assert.equal(s.rejectAutofocus, true, "the safe choice (Reject) carries the autofocus, not Approve");
});

test("the in-chat card: the same content inline, no backdrop, the same targets", async (t) => {
  const s = await measure(390, 844, "chat");
  if (!s) return t.skip("Chromium is not available here");
  assert.equal(s.position, "static", "the chat card is in the message flow, not fixed over the app");
  assert.ok(s.card.h > 0 && s.card.w <= 390, `the chat card fits the message (${s.card.w}x${s.card.h})`);
  assert.ok(s.ltr >= 3, `host, endpoint and SAS are each in <bdi dir="ltr"> (${s.ltr} found)`);
  assertFingers(s, "chat");
  assert.ok(s.title.length > 0, "the chat card has the same title");
});
