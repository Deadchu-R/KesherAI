import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeDocument, fakeRoutes, installFakeBrowser, loggedErrors, settle, windowListeners } from "./page-dom.test-kit.js";

installFakeBrowser("#dash");

const root = fakeDocument.createElement("main");
root.setAttribute("id", "app");
fakeDocument.body.append(root);

test("a hub with a required setting missing shows which one and where to add it, in Hebrew and English", async () => {
  fakeRoutes.set("/api/config", () => ({ googleClientId: "", vapidPublicKey: "", setup: { allowedEmail: false, googleClientId: false } }));
  await import("../page/app.js");
  await settle(40);
  assert.deepEqual(loggedErrors.map(String), []);
  const draw = () => {
    for (const fn of windowListeners.get("hashchange") ?? []) fn({});
    return fakeDocument.getElementById("app")!.textContent;
  };
  const first = draw();
  for (const name of ["GOOGLE_CLIENT_ID", "ALLOWED_EMAIL", "Variables and Secrets"]) assert.ok(first.includes(name), `${name} is shown`);
  const { setLocale } = await import("../page/dom.js");
  setLocale("en");
  assert.match(draw(), /This hub is not ready yet/);
  setLocale("he");
  assert.match(draw(), /המרכז עוד לא מוכן/);
});
