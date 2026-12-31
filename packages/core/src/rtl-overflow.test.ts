import { test } from "node:test";
import assert from "node:assert/strict";
import { assertNoOverflow, checkContainerOverflow, checkOverflow, checkRectOverflow, formatOverflowReport, LONG_ENGLISH, LONG_HEBREW, RTL_OVERFLOW_PAGE_JS, RTL_OVERFLOW_WIDTHS } from "./rtl-overflow.js";

// The RTL/LTR overflow helper (rtl-overflow.ts): pure checks, plus a Playwright fixture that fails when an
// element crosses left < 0 or right > viewportWidth at 320px or 390px under dir="rtl" with long Hebrew strings.
// Skipped where Playwright's Chromium cannot start.

test("checkRectOverflow: an element inside the viewport passes", () => {
  assert.deepEqual(checkRectOverflow({ label: "div.box", left: 8, right: 382 }, 390), []);
  assert.deepEqual(checkRectOverflow({ label: "div.box", left: 0, right: 320 }, 320), []);
});

test("checkRectOverflow: left < 0 and right > viewportWidth fail", () => {
  assert.deepEqual(checkRectOverflow({ label: "div.box", left: -4, right: 100 }, 390), [{ label: "div.box", kind: "left", value: -4, bound: 0 }]);
  assert.deepEqual(checkRectOverflow({ label: "div.box", left: 10, right: 392 }, 390), [{ label: "div.box", kind: "right", value: 392, bound: 390 }]);
  assert.deepEqual(checkRectOverflow({ label: "div.box", left: -2, right: 392 }, 390), [
    { label: "div.box", kind: "left", value: -2, bound: 0 },
    { label: "div.box", kind: "right", value: 392, bound: 390 },
  ]);
});

test("checkRectOverflow: sub-pixel rounding inside the tolerance passes", () => {
  assert.deepEqual(checkRectOverflow({ label: "div.box", left: -1, right: 391 }, 390), []);
});

test("checkContainerOverflow: content wider than the box fails, a fitting box passes", () => {
  assert.deepEqual(checkContainerOverflow({ label: "div.box", clientWidth: 320, scrollWidth: 320 }, 390), []);
  assert.deepEqual(checkContainerOverflow({ label: "div.box", clientWidth: 320, scrollWidth: 400 }, 390), [{ label: "div.box", kind: "scrollWidth", value: 400, bound: 320 }]);
  assert.deepEqual(checkContainerOverflow({ label: "div.box", clientWidth: 400, scrollWidth: 401 }, 390), [{ label: "div.box", kind: "scrollWidth", value: 401, bound: 390 }]);
});

test("checkOverflow: combines rects and containers, ok only when nothing crossed", () => {
  const report = checkOverflow(
    [{ label: "div.box", left: 0, right: 390 }],
    [{ label: "div.box", clientWidth: 390, scrollWidth: 390 }],
    390,
  );
  assert.equal(report.ok, true);
  assert.deepEqual(report.violations, []);
  assert.deepEqual(formatOverflowReport(report), []);

  const bad = checkOverflow(
    [{ label: "div.box", left: -3, right: 100 }],
    [{ label: "div.box", clientWidth: 320, scrollWidth: 500 }],
    320,
  );
  assert.equal(bad.ok, false);
  assert.equal(bad.violations.length, 2);
  assert.match(formatOverflowReport(bad).join("\n"), /left edge/);
  assert.match(formatOverflowReport(bad).join("\n"), /320px bound/);
});

test("assertNoOverflow: passes a clean report, throws on a violation", () => {
  assertNoOverflow({ ok: true, viewportWidth: 390, violations: [] });
  assert.throws(() => assertNoOverflow({ ok: false, viewportWidth: 320, violations: [{ label: "div.box", kind: "right", value: 321, bound: 320 }] }), /Overflow at 320px/);
});

test("the long strings are long enough to overflow a narrow box", () => {
  assert.ok(LONG_HEBREW.length > 200);
  assert.ok(LONG_ENGLISH.length > 200);
  assert.deepEqual(RTL_OVERFLOW_WIDTHS, [320, 390]);
});

const FIXTURE = `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><style>
  body { margin: 0; font-family: sans-serif; }
  .wrap { width: 100%; box-sizing: border-box; padding: 8px; }
  .ok { overflow-wrap: anywhere; }
  .bad { white-space: nowrap; }
</style></head><body>
  <div class="wrap"><p class="ok">__LONG_HE__</p></div>
  <div class="wrap"><p class="bad">__LONG_HE__</p></div>
</body></html>`;

async function measure(html: string, width: number, dir: "rtl" | "ltr"): Promise<{ rects: Array<{ label: string; left: number; right: number }>; containers: Array<{ label: string; clientWidth: number; scrollWidth: number }> } | undefined> {
  let chromium: typeof import("playwright").chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch {
    return undefined;
  }
  const browser = await chromium.launch().catch(() => undefined);
  if (!browser) return undefined;
  try {
    const page = await browser.newPage({ viewport: { width, height: 600 } });
    await page.route("https://example.test/**", (r) => r.fulfill({ body: html, contentType: "text/html" }));
    await page.goto("https://example.test/");
    return await page.evaluate(RTL_OVERFLOW_PAGE_JS, { dir });
  } finally {
    await browser.close();
  }
}

test("playwright: a wrapping Hebrew paragraph fits at 320px and 390px under dir=rtl", async (t) => {
  const html = FIXTURE.replaceAll("__LONG_HE__", LONG_HEBREW);
  for (const width of RTL_OVERFLOW_WIDTHS) {
    const measured = await measure(html, width, "rtl");
    if (!measured) return t.skip("Chromium is not available here");
    // The nowrap paragraph is expected to overflow; the wrapping one must not. Check only the .ok element.
    const okRects = measured.rects.filter((r) => r.label.includes("ok"));
    assert.deepEqual(checkOverflow(okRects, [], width).violations, [], `wrapping Hebrew text at ${width}px`);
  }
});

test("playwright: a nowrap Hebrew paragraph crosses the viewport at 320px and 390px under dir=rtl", async (t) => {
  const html = FIXTURE.replaceAll("__LONG_HE__", LONG_HEBREW);
  for (const width of RTL_OVERFLOW_WIDTHS) {
    const measured = await measure(html, width, "rtl");
    if (!measured) return t.skip("Chromium is not available here");
    const badRects = measured.rects.filter((r) => r.label.includes("bad"));
    assert.ok(badRects.length > 0, `the nowrap paragraph was measured at ${width}px`);
    assert.ok(checkRectOverflow(badRects[0], width).length > 0, `nowrap Hebrew text should cross an edge at ${width}px`);
  }
});

test("playwright: the same fixture under dir=ltr still flags the nowrap paragraph", async (t) => {
  const html = FIXTURE.replaceAll("__LONG_HE__", LONG_ENGLISH);
  const measured = await measure(html, 390, "ltr");
  if (!measured) return t.skip("Chromium is not available here");
  const badRects = measured.rects.filter((r) => r.label.includes("bad"));
  assert.ok(badRects.length > 0);
  assert.ok(checkRectOverflow(badRects[0], 390).length > 0, "nowrap English text should cross an edge at 390px");
});
