import { test } from "node:test";
import assert from "node:assert/strict";
import { iconLinks, publicSite, siteIcon } from "./site-icon.js";
import { cleanShortcut } from "./menu-shortcuts.js";

test("the page's best icon first; only public sites", () => {
  const html = `<link rel="icon" href="/favicon-16.png" sizes="16x16"><link rel="apple-touch-icon" href="/touch.png" sizes="180x180"><link rel="stylesheet" href="/x.css">`;
  assert.deepEqual(iconLinks(html, new URL("https://example.com/a")), ["https://example.com/touch.png", "https://example.com/favicon-16.png"]);
  assert.throws(() => publicSite("http://localhost:7420/"), /public/);
  assert.throws(() => publicSite("http://192.168.1.2/"), /public/);
  assert.throws(() => publicSite("file:///etc/passwd"), /web sites/);
});

test("a shortcut keeps a small image icon, never other data", () => {
  const ok = cleanShortcut({ label: "YT", href: "https://youtube.com", image: "data:image/png;base64,iVBORw0KGgo=" });
  assert.ok(!("error" in ok) && ok.image);
  const bad = cleanShortcut({ label: "x", href: "https://x.com", image: "data:text/html;base64,PHNjcmlwdD4=" });
  assert.ok(!("error" in bad) && !bad.image);
});

test("addresses on this computer or the home network are not icon sites, and every fetch is the public one", async () => {
  for (const u of ["http://100.64.0.1/", "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/", "http://nas.local/", "http://router/"]) assert.throws(() => publicSite(u), /public/, u);
  const asked: string[] = [];
  const got = await siteIcon("https://example.com/a", undefined, async (url) => {
    asked.push(url.href);
    const icon = url.pathname === "/i.png";
    return { url, res: new Response(icon ? "PNG" : `<link rel="icon" href="/i.png">`, { headers: { "content-type": icon ? "image/png" : "text/html" } }) };
  });
  assert.equal(got, `data:image/png;base64,${Buffer.from("PNG").toString("base64")}`);
  assert.deepEqual(asked, ["https://example.com/", "https://example.com/i.png"]);
});
