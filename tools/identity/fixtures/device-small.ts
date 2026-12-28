/** Golden cases for device_small.rs (DH5.4): link-watch.ts, device-address.ts and phone-route.ts. Made-up data only. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { addressOrder, findAddress } from "../../../packages/core/src/device-address.js";
import { LinkWatch } from "../../../packages/core/src/link-watch.js";
import { routePhoneQuestion, type PhoneRouteState } from "../../../packages/core/src/phone-route.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

// Where a phone question goes.
const models = [undefined, { loaded: true, allowedToLoad: false }, { loaded: false, allowedToLoad: true }, { loaded: false, allowedToLoad: false }];
for (const game of [false, true]) {
  for (const cpu of models) {
    for (const gpu of [undefined, { loaded: true }, { loaded: false }]) {
      for (const [providers, quotaOut] of [[0, undefined], [2, undefined], [0, ["One"]], [1, ["One", "שתיים"]], [1, []]] as const) {
        const s = { game, ...(cpu ? { cpu } : {}), ...(gpu ? { gpu } : {}), providers, ...(quotaOut ? { quotaOut: [...quotaOut] } : {}) } as PhoneRouteState;
        add("route", s, routePhoneQuestion(s));
      }
    }
  }
}

// The order of a computer's addresses.
const urls = ["http://a.example.com:3400/", "http://b.example.com", "http://a.example.com:3400", "https://c.example.com//"];
for (const list of [[], urls, ["http://b.example.com/"]]) {
  for (const last of [undefined, "", "http://b.example.com/", "https://c.example.com/", "http://old.example.com", "http://a.example.com:3400"]) {
    add("order", { urls: list, ...(last === undefined ? {} : { last }) }, addressOrder(list, last));
  }
}

// Which address wins: each one answers after a delay, or not at all.
const probes: Array<{ urls: string[]; last?: string; answers: Record<string, number> }> = [
  { urls: [], answers: {} },
  { urls: ["x", "y"], answers: {} },
  { urls: ["x", "y"], answers: { x: 1, y: 60 } },
  { urls: ["x", "y"], last: "y", answers: { x: 1, y: 60 } },
  { urls: ["x", "y"], last: "y", answers: { x: 1 } },
  { urls: ["x", "y"], last: "y", answers: { x: 30, y: 400 } },
  { urls: ["x/", "y"], last: "gone", answers: { y: 1 } },
];
for (const p of probes) {
  const probe = (url: string) => new Promise<string>((ok, no) => {
    const ms = p.answers[url];
    if (ms === undefined) no(new Error("down"));
    else setTimeout(() => ok(`answer of ${url}`), ms);
  });
  add("find", { ...p, lastMs: 200 }, await findAddress(p.urls, p.last, probe, 200));
}

// The link watch: a saved file, then one address after another.
const NOW = 1_700_000_000_000;
const dir = mkdtempSync(join(tmpdir(), "kesher-link-"));
const current: Array<string | null> = [null, "", "https://one.example.com", "https://one.example.com", "https://two.example.com/", "https://two.example.com/", null, "https://one.example.com"];
let n = 0;
for (const saved of [null, "{}", '{"url":"https://one.example.com","at":"x"}', '{"url":null}', '{"url":7}', "5", "[]"]) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const file = join(dir, `link-${n++}.json`);
  if (saved !== null) writeFileSync(file, saved);
  let address: string | undefined;
  const told: unknown[] = [];
  const watch = new LinkWatch(file, () => address, async (link, a) => void told.push([link, a]), () => "key +/?=&#א!'()*");
  const read = () => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  };
  // start() checks once; the timer is stopped at once.
  await watch.start();
  watch.stop();
  const out: unknown[] = [];
  for (const next of current) {
    address = next ?? undefined;
    out.push({ told: await watch.check(), file: read() });
  }
  add("link", { saved, current, now: NOW, token: "key +/?=&#א!'()*" }, { out, told });
  mock.timers.reset();
}
rmSync(dir, { recursive: true, force: true });
writeGolden("device-small", cases);
