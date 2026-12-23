import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import QRCode from "qrcode";
import { chromium } from "playwright";
import { RemoteLaunchCard } from "./RemoteLaunch.js";
import { setLocale } from "./i18n.js";

(globalThis as { React?: unknown }).React = React;
(globalThis as { document?: unknown }).document ??= { documentElement: {} };

const href = "https://desktop.example.test:7443/#/remote";
const views = [
  { state: "disabled" },
  { state: "ready", href, qr: await QRCode.toDataURL(href) },
  { state: "unreachable" },
] as const;

const draw = (view: (typeof views)[number]) => renderToStaticMarkup(
  React.createElement(RemoteLaunchCard, { view, onRefresh: () => undefined }),
);

test("remote launch renders the three states and offers a QR and link when ready", () => {
  setLocale("en");
  for (const view of views) {
    const html = draw(view);
    assert.match(html, /TCP 7443/);
    assert.match(html, /UDP/);
    if (view.state === "ready") {
      assert.ok(html.includes(`href="${href}"`));
      assert.match(html, /<img[^>]+alt="QR code to open remote control on your phone"/);
    } else {
      assert.doesNotMatch(html, /<a\b|<img\b/);
      assert.match(html, view.state === "disabled" ? /Remote access is disabled/ : /No Tailscale HTTPS address is available/);
    }
  }
});

test("remote launch stays within the page and narrow chat panel in English and Hebrew", async (t) => {
  const browser = await chromium.launch().catch((error: unknown) => {
    if (!String(error).includes("Executable doesn't exist")) throw error;
    return undefined;
  });
  if (!browser) return t.skip("Playwright Chromium is unavailable");
  t.after(() => browser.close());
  const css = await readFile(new URL("./styles.css", import.meta.url), "utf8");
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  await page.route(/^https?:/, (route) => route.abort());
  for (const locale of ["en", "he"] as const) {
    setLocale(locale);
    for (const view of views) {
      for (const width of [390, 260]) {
        await page.setContent(`<!doctype html><html lang="${locale}" dir="${locale === "he" ? "rtl" : "ltr"}"><style>${css}</style>
          <main style="width:${width}px"><div class="page stack">${draw(view)}</div></main></html>`);
        const overflow = await page.locator("[data-remote-launch]").evaluate((card) => {
          const host = card.closest("main")!;
          return Math.max(card.scrollWidth - card.clientWidth, host.scrollWidth - host.clientWidth, document.documentElement.scrollWidth - innerWidth);
        });
        assert.ok(overflow <= 1, `${view.state} in ${locale} at ${width}px overflows by ${overflow}px`);
      }
    }
  }
});
