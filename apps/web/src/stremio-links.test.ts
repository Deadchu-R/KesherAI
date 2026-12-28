import assert from "node:assert/strict";
import { test } from "node:test";
import { stremioAndroidIntent, stremioDeepLink, type StremioTarget } from "./stremio-links.js";

const manifest = "https://addon.example/config%20name/manifest.json?lang=en";
const destinations: [string, StremioTarget, string][] = [
  ["movie", { kind: "detail", type: "movie", id: "tt0133093" }, "///detail/movie/tt0133093"],
  ["series", { kind: "detail", type: "series", id: "tt0944947" }, "///detail/series/tt0944947"],
  ["episode", { kind: "detail", type: "series", id: "tt0944947", videoId: "tt0944947:1:2", autoPlay: true }, "///detail/series/tt0944947/tt0944947%3A1%3A2?autoPlay=true"],
  ["catalog", { kind: "discover", type: "movie", manifest, catalogId: "new & popular" }, "///discover/https%3A%2F%2Faddon.example%2Fconfig%2520name%2Fmanifest.json%3Flang%3Den/movie/new%20%26%20popular"],
  ["add-on", { kind: "addon", manifest }, "//addon.example/config%20name/manifest.json?lang=en"],
];

for (const [name, target, data] of destinations) {
  test(`builds the Stremio URI and Android intent for ${name}`, () => {
    assert.equal(stremioDeepLink(target), `stremio:${data}`);
    assert.equal(stremioAndroidIntent(target), `intent:${data}#Intent;scheme=stremio;action=android.intent.action.VIEW;package=com.stremio.one;end`);
  });
}

test("encodes title IDs as a single segment and rejects missing IDs", () => {
  assert.equal(stremioDeepLink({ kind: "detail", type: "movie", id: "addon/id#title" }), "stremio:///detail/movie/addon%2Fid%23title");
  assert.throws(() => stremioDeepLink({ kind: "detail", type: "movie", id: " " }));
  assert.throws(() => stremioDeepLink({ kind: "detail", type: "series", id: "tt0944947", videoId: ".." }));
});

test("requires a web manifest address without credentials or fragments", () => {
  for (const invalid of ["file:///manifest.json", "https://addon.example/", `${manifest}#Intent;end`]) {
    assert.throws(() => stremioAndroidIntent({ kind: "addon", manifest: invalid }));
  }
});
