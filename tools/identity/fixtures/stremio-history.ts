/** Golden cases for stremio_history.rs (SD6.6): stremio-history.ts. Made-up accounts and answers only; nothing is sent. */
import * as h from "../../../packages/core/src/stremio-history.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

type Answer = [number, string] | null;
/** One call with its answers: the requests it sent, and what came of it. */
async function call(fn: string, args: unknown[], answers: Answer[]): Promise<void> {
  const sent: unknown[] = [];
  const queue = [...answers];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ post: init.method === "POST", url, headers: Object.entries((init.headers ?? {}) as Record<string, string>), body: init.body ?? null });
    const a = queue.shift();
    if (!a) throw new Error("offline");
    return { ok: a[0] >= 200 && a[0] < 300, status: a[0], json: async () => JSON.parse(a[1]) };
  }) as unknown as typeof fetch;
  let result: unknown;
  try {
    result = { ok: (await (h as unknown as Record<string, (...x: unknown[]) => Promise<unknown>>)[fn]!(fetcher, ...args)) ?? null };
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode ?? null;
    result = { error: status === null ? null : (e as Error).message, status };
  }
  add("call", { fn, args, answers }, { sent, result });
}
const j = (v: unknown): Answer => [200, JSON.stringify(v)];
const key = "Abc123+/=_-xyz";
const hex = "0123456789abcdef".repeat(4);

await call("stremioLinkStart", [], [j({ result: { code: "Ab12", link: "https://link.stremio.com/Ab12" } })]);
for (const bad of [{ result: { code: "Ab12", link: "https://example.com/Ab12" } }, { result: { code: "a", link: "https://link.stremio.com/Ab12" } }, { result: { code: "Ab12", link: "https://link.stremio.com/Ab12/x" } }, {}, { result: null }]) await call("stremioLinkStart", [], [j(bad)]);
for (const a of [[500, ""], null, [200, "null"], [200, "x"]] as Answer[]) await call("stremioLinkStart", [], [a]);
for (const code of ["a!", "", "Ab12&x=1"]) await call("stremioLinkRead", [code], []);
for (const a of [j({ result: { authKey: key } }), j({ result: {} }), j({ result: { authKey: "short" } }), j({ result: { authKey: null } }), j({ result: { authKey: 5 } }), j({}), [404, ""], [200, "x"], [200, "null"], null] as Answer[]) await call("stremioLinkRead", ["Ab12"], [a]);
for (const [email, password] of [["", "p"], ["a@b", ""], ["a b@c", "p"], ["a@b@c", "p"], [`${"a".repeat(65)}@b`, "p"], [`a@${"b".repeat(191)}`, "p"], [`${"😀".repeat(33)}@b`, "p"], ["a@b", "p".repeat(513)]]) await call("stremioLogin", [email, password], []);
for (const a of [j({ result: { authKey: key } }), j({ result: { authKey: "bad key" } }), j({ result: null }), j({ error: { message: "x".repeat(300) } }), j({ error: {} }), j({ error: 0, result: { authKey: key } }), j({}), j(7), [503, ""], [200, "null"], null] as Answer[]) await call("stremioLogin", ["  made.up@example.com ", 'pa"ss\\ word\u0007'], [a]);
for (const a of [j({ result: { email: "a@example.com" } }), j({ result: { email: "a".repeat(255) } }), j({ result: null }), [500, ""], null] as Answer[]) await call("stremioEmail", [key], [a]);
for (const a of [j({ result: {} }), [500, ""], null] as Answer[]) await call("stremioLogout", [key], [a]);
const item = (over: object) => ({ name: "A Film", type: "movie", state: {}, ...over });
const items = [null, 7, [], item({}), item({ removed: true }), item({ temp: true }), item({ removed: 1, state: { timesWatched: 1 } }), item({ name: "  " }), item({ type: "tv", state: { timesWatched: 1 } }), item({ name: ` ${"n".repeat(250)}`, state: { flaggedWatched: 1 } }), item({ state: { overallTimeWatched: 70, duration: 100 } }), item({ state: { overallTimeWatched: 0, timeWatched: 69, duration: 100 } }), item({ state: { overallTimeWatched: 80, duration: 0 } }), item({ state: null }), item({ type: "series", state: { timeWatched: 600001 } }), item({ type: "series", state: { overallTimeWatched: 600000, timeWatched: 900000 } }), item({ type: "series", state: { timesWatched: "1" } })];
for (const x of [items, {}, null, "x"]) add("watched", x, h.stremioWatched(x));
await call("stremioLibrary", [key], [j({ result: items })]);
for (const app of [{ clientId: ` ${hex} `, clientSecret: hex.toUpperCase() }, { clientId: hex, clientSecret: "x" }, { clientId: null }, { clientId: 5, clientSecret: hex }, {}]) {
  let out: unknown;
  try {
    out = h.traktApp(app);
  } catch (e) {
    out = { error: (e as Error).message };
  }
  add("app", app, out);
}
const app = { clientId: hex, clientSecret: hex };
for (const a of [j({ device_code: "d1", user_code: "U".repeat(20), verification_url: "https://trakt.tv/activate/x", interval: 2, expires_in: 9999 }), j({ device_code: 5, user_code: 6, verification_url: "https://example.com/", interval: "45", expires_in: -1 }), j({ device_code: "d", user_code: "u", interval: "x", expires_in: 0 }), j({ device_code: "d" }), j(null), [401, ""], [403, ""], [500, ""], [200, "x"], null] as Answer[]) await call("traktStart", [app], [a]);
for (const a of [j({ access_token: "tok.en-123456" }), j({ access_token: "short" }), j({ access_token: 12345678901 }), j({}), [400, ""], [429, ""], [404, ""], [410, ""], [200, "x"], null] as Answer[]) await call("traktPoll", [app, "d1"], [a]);
const movie = (title: unknown, year: unknown) => ({ movie: { title, year } });
const watched = [null, 4, movie("Film", 2001), movie("FILM", 2001), movie("Film", 1800), movie(" ", 2000), movie(5, 2000), { show: { title: "Show", year: 2010.5 } }, { movie: null, show: { title: "Other" } }, { movie: false, show: { title: "Hidden" } }, {}];
const ratings = [{ type: "movie", rating: 7, ...movie("film", 2001) }, { type: "show", rating: 11, show: { title: "Show", year: 2010.5 } }, { type: "episode", rating: 5, ...movie("No", 2000) }, { type: "movie", rating: 1.5, ...movie("New", 2002) }, { type: "movie", rating: "8", ...movie("Text", 2003) }, null];
for (const [w, r] of [[watched, ratings], [null, ratings], [watched, {}]]) add("entries", [w, r], h.traktEntries(w, r));
await call("traktLibrary", [app, "tok.en-123456"], [j(watched), j([{ show: { title: "Next", year: 2020 } }]), j(ratings)]);
await call("traktLibrary", [app, "tok"], [j({}), j(null), j([])]);
for (const a of [[401, ""], [500, ""], [200, "x"], null] as Answer[]) await call("traktLibrary", [app, "tok"], [a, a, a]);
writeGolden("stremio-history", cases);
