// Playwright check: the dispatcher card on the tasks page never spills (scrollWidth <= clientWidth), at 390 and 1280 px.
// Run against a disposable local KesherAI instance: node apps/web/scripts/check-dispatch-card.mjs 7991
import process from "node:process";
import { chromium } from "playwright";

const origin = new URL("http://127.0.0.1:" + Number(process.argv[2] ?? 7991)).origin;
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
const problems = [];
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, locale: "he-IL" });
    try {
      await page.addInitScript(() => localStorage.setItem("locale", "he"));
      await page.goto(origin + "/#/tasks");
      const card = page.locator(".tinbox-dispatch").first();
      await card.waitFor({ timeout: 8000 });
      const m = await card.evaluate(el => {
        const box = el.getBoundingClientRect();
        const out = [];
        for (const c of el.querySelectorAll("*")) {
          const r = c.getBoundingClientRect();
          if (r.width && (r.left < box.left - 0.5 || r.right > box.right + 0.5)) out.push(c.className || c.localName);
        }
        return { scroll: el.scrollWidth, client: el.clientWidth, out, page: document.documentElement.scrollWidth > document.documentElement.clientWidth };
      });
      if (m.scroll > m.client) problems.push(width + " card scrollWidth " + m.scroll + " > clientWidth " + m.client);
      if (m.out.length) problems.push(width + " children outside the card: " + m.out.join(", "));
      if (m.page) problems.push(width + " page scrolls sideways");
    } catch (error) {
      problems.push(width + " " + error.message.split("\n")[0]);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
for (const p of problems) console.error(p);
console.log("2 widths,", problems.length, "problems");
if (problems.length) process.exitCode = 1;
