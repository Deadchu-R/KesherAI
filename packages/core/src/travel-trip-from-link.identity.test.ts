/** R165: what reading a trip from a link answers, recorded for the Rust port. Made-up data only, no network. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { isPrivateHost, tripFromLink, tripFromLinkText, youtubeId, type TripFromLinkDeps } from "./travel/trip-from-link.js";

const urls = ["http://localhost/x", "https://a.local", "https://[::1]/", "https://[fd00::1]/", "https://10.1.2.3", "http://2130706433/", "https://172.32.0.1", "https://192.168.0.9", "https://example.com/a",
  "https://youtu.be/abc?t=1", "https://www.youtube.com/watch?x=1&v=a%2Bb+c", "https://m.youtube.com/shorts/s1", "https://youtube.com/embed/e1/x", "https://youtube.com/channel/c", "https://notyoutube.com/watch?v=1"];

const player = `<script>var ytInitialPlayerResponse = ${JSON.stringify({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: "https://www.youtube.com/api/fr", languageCode: "fr" }, { baseUrl: "https://www.youtube.com/api/en?a=1", languageCode: "en" }] } } })};</script>`;
const pages: Record<string, [number, string]> = {
  "https://www.youtube.com/watch?v=abc": [200, player],
  "https://www.youtube.com/api/en?a=1": [200, '<text start="0">Day one &amp; two</text>\n<TEXT>&lt;b&gt;Old town&lt;/b&gt; &#39;x&#39;</TEXT><text> </text>'],
  "https://example.com/a": [200, "<html><style>b{}</style><script>var a='<p>'</script><p>Rome  &amp;\n Old Town</p><script>never closed"],
  "https://example.com/no": [404, ""],
  "https://www.youtube.com/watch?v=none": [200, "nothing"],
};
const answer = { places: [{ name: " Old  Town ", city: "Rome" }, { name: "old town" }, { name: "Fountain", country: "IT" }, null, { city: "x" }], dates: ["2027-03-02", "2027-03-01", "2027-03-02", "March", 5], prices: [{ amount: 12.5, currency: "eur" }, { amount: -1, currency: "USD" }, { amount: "3", currency: "USD" }], order: ["Fountain", "Nowhere", "old town"], summary: "A  trip." };

test("R165: trip from a link", async () => {
  const reads = [];
  for (const [url, model] of [["https://youtu.be/abc", answer], ["https://example.com/a", answer], ["https://example.com/a", { places: [], order: "x" }], ["https://example.com/a", null], ["https://example.com/no", null], ["https://youtu.be/none", null], ["ftp://x", null], ["http://127.0.0.1/", null]] as Array<[string, unknown]>) {
    const http = (async (u: string) => {
      const [status, body] = pages[u] ?? [500, ""];
      return { ok: status < 300, status, headers: new Headers(), text: async () => body, json: async () => JSON.parse(body) };
    }) as unknown as TripFromLinkDeps["http"];
    const ask = model ? () => (async () => JSON.stringify(model)) : undefined;
    try {
      const r = await tripFromLink(url, { http, ...(ask ? { ask: ask as unknown as NonNullable<TripFromLinkDeps["ask"]> } : {}) });
      reads.push({ op: "read", url, model, out: tripFromLinkText(r), excerpt: r.excerpt });
    } catch (e) {
      reads.push({ op: "read", url, model, out: (e as Error).message, excerpt: "" });
    }
  }
  const cases = [...urls.map((url) => ({ op: "url", url, private: isPrivateHost(url), id: youtubeId(url) ?? null })), ...reads, { op: "pages", pages }];
  if (process.env.KESHER_GOLDEN_WRITE === "1") await writeGolden("travel_trip_from_link", cases);
  assert.deepEqual((await readGolden("travel_trip_from_link")).map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
