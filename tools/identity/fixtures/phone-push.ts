/** Golden cases for phone_push.rs (DH5.3): phone-push.ts. Made-up data only; the keys are test keys built here. */
import { createECDH } from "node:crypto";
import { mock } from "node:test";
import { PhonePush, checkEndpoint, phoneMessage, privateAddress, webPushEncrypt, type PhoneMessage } from "../../../packages/core/src/phone-push.js";
import type { Note } from "../../../packages/core/src/notify.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const ips = [
  "0.0.0.0", "0.1.2.3", "9.255.255.255", "10.0.0.1", "11.0.0.1", "100.63.255.255", "100.64.0.1", "100.127.255.255", "100.128.0.1", "127.0.0.1", "127.255.0.9", "169.254.1.1", "169.255.1.1",
  "172.15.0.1", "172.16.0.1", "172.31.255.255", "172.32.0.1", "192.168.0.1", "192.169.0.1", "223.255.255.255", "224.0.0.1", "240.0.0.1", "255.255.255.255", "8.8.8.8", "93.184.216.34",
  "::", "::1", "::2", "fc00::1", "fd12:3456::1", "fe80::1", "FE80::1", "febf::1", "fec0::1", "ff02::1", "2001:4860:4860::8888", "2606:4700::1111", "::ffff:10.0.0.1", "::ffff:8.8.8.8", "::ffff:224.0.0.1",
  "::ffff:7f00:1", "::ffff:a00:1", "::ffff:808:808", "::ffff:e000:1", "0:0:0:0:0:ffff:c0a8:1", "0:0:0:0:0:0:0:1",
];
for (const ip of ips) add("private", ip, privateAddress(ip));

const names: Record<string, string[]> = { "push.example.com": ["93.184.216.34"], "lan.example.com": ["192.168.1.9"], "mixed.example.com": ["93.184.216.34", "10.0.0.2"], "empty.example.com": [] };
const resolve = async (h: string) => {
  const ips = names[h];
  if (!ips) throw new Error("ENOTFOUND");
  return ips;
};
const endpoints = [
  "https://push.example.com/up?x=1", "HTTPS://Push.Example.com/a", "https://push.example.com:8443/a", "http://push.example.com/a", "ftp://push.example.com/a", "mailto:someone@example.com", "not an address", "", "https://",
  "https://user@push.example.com/a", "https://user:pw@push.example.com/a", `https://push.example.com/${"a".repeat(1000)}`, `https://push.example.com/${"a".repeat(1000 - 25)}`,
  "https://lan.example.com/a", "https://mixed.example.com/a", "https://empty.example.com/a", "https://missing.example.com/a", "https://127.0.0.1/a", "https://127.1/a", "https://8.8.8.8/a", "https://[::1]/a", "https://[fd00::2]:443/a", "https://[2606:4700::1111]/a",
  "https://[::ffff:127.0.0.1]/a", "https://[::ffff:192.168.1.1]/a", "https://[::ffff:8.8.8.8]/a",
];
for (const e of endpoints) add("endpoint", { endpoint: e, names }, await checkEndpoint(e, resolve));

const NOW = 1_700_000_000_000;
mock.timers.enable({ apis: ["Date"], now: NOW });
const code = "Ab0_-".repeat(6) + "zz";
const allow = { label: "Approve", path: `api/quick-approve/${code}?d=allow` };
const deny = { label: "Deny", path: `api/quick-approve/${code}?d=deny` };
const base: Note = { title: "Done", body: "The task ended." };
const notes: Note[] = [
  base,
  { ...base, path: "#/c/abc-1_2/x" },
  { ...base, path: "#/c/" },
  { ...base, path: "#/models" },
  { ...base, path: "/models" },
  { ...base, path: "https://example.com" },
  { ...base, ref: "conv9", path: "#/c/other" },
  { ...base, ref: "" },
  { title: "ש".repeat(50), body: "" },
  { ...base, test: true },
  { ...base, tags: ["raised_hand"] },
  { ...base, tags: ["inbox_tray"] },
  { ...base, priority: 4 },
  { ...base, priority: 3, kind: "research" },
  { ...base, kind: "code" },
  ...(["approvals", "tasks", "bigTasks", "chats", "research", "reminders", "handoffs", "quotas", "smallTasks"] as const).map((category) => ({ ...base, category })),
  { ...base, actions: [allow, deny], question: "Run the tests?", risk: "high", ttl: 60_000, probe: "p-1_A", priority: 5, ref: "c1" },
  { ...base, actions: [allow, { ...deny, watch: false }], question: "q".repeat(200), ttl: 0, ref: "c2", priority: 5 },
  { ...base, actions: [], ttl: 5000, probe: "bad probe", question: "" },
  { ...base, ttl: 5000, probe: "p".repeat(65) },
  { ...base, progress: { v: 2.5, max: 10.4 } },
  { ...base, progress: { v: -3, max: -0.4 } },
  { title: "t".repeat(200), body: "b".repeat(700) },
  { title: "t", body: "א".repeat(600), actions: Array.from({ length: 30 }, (_, i) => ({ label: `Button ${i} ${"x".repeat(40)}`, path: `api/quick-run/${code}` })), ref: "big" },
  { title: "t", body: "x".repeat(600), actions: Array.from({ length: 60 }, () => ({ label: "Button", path: `api/quick-run/${code}` })), ref: "huge" },
];
for (const n of notes) add("message", { n, now: NOW }, phoneMessage(n));

const keys = (seed: number) => {
  const e = createECDH("prime256v1");
  e.setPrivateKey(Buffer.alloc(32, seed));
  return e.getPublicKey().toString("base64url");
};
const phone = keys(7);
const auth = Buffer.alloc(16, 3).toString("base64url");
for (const [plain, serverSeed, saltSeed] of [["", 9, 1], ["hello", 9, 1], ["שלום 😀".repeat(20), 11, 2], ["x".repeat(3900), 13, 4]] as const) {
  const input = { plain, p256dh: phone, auth, server: Buffer.alloc(32, serverSeed).toString("base64url"), salt: Buffer.alloc(16, saltSeed).toString("base64url") };
  add("encrypt", input, webPushEncrypt(Buffer.from(plain), phone, auth, { privateKey: Buffer.alloc(32, serverSeed), salt: Buffer.alloc(16, saltSeed) }).toString("base64url"));
}
mock.timers.reset();

// The delivery: one script per case, with what each device saw.
type Op =
  | { attach: string }
  | { closed: number }
  | { hello: string; info: { plugin: boolean; permission?: boolean; live?: boolean; error?: string } }
  | { deliver: PhoneMessage; acks?: string[]; status?: number }
  | { ping: true }
  | { close: true };
const show: PhoneMessage = { t: "show", id: "c1", ch: "waiting", title: "A" };
const quiet: PhoneMessage = { t: "clear", id: "c1" };
const device = (id: string, push: boolean) => ({ id, name: `Phone ${id}`, hash: "h", ...(push ? { push: { endpoint: `https://push.example.com/${id}`, p256dh: phone, auth } } : {}) });
const scripts: Array<{ devices: Array<[string, boolean]>; ops: Op[] }> = [
  { devices: [["a", true], ["b", false]], ops: [{ deliver: show, status: 201 }, { deliver: quiet, status: 500 }, { deliver: quiet, status: 410 }, { deliver: show, status: 201 }] },
  { devices: [["a", true]], ops: [{ deliver: show }, { deliver: show, status: 404 }, { deliver: show, status: 200 }] },
  { devices: [["a", false]], ops: [{ deliver: show }, { attach: "a" }, { deliver: show, acks: ["a"] }, { deliver: show, acks: ["b"] }, { deliver: show }] },
  { devices: [["a", true], ["b", true]], ops: [{ attach: "a" }, { attach: "b" }, { deliver: show, acks: ["a"], status: 201 }, { deliver: quiet, status: 302 }] },
  { devices: [["a", false]], ops: [{ attach: "a" }, { attach: "a" }, { attach: "a" }, { attach: "a" }, { ping: true }, { closed: 2 }, { closed: 3 }, { closed: 4 }, { deliver: show }, { attach: "a" }, { close: true }, { deliver: show }] },
  { devices: [["a", true], ["b", false], ["c", false]], ops: [{ hello: "b", info: { plugin: true } }, { hello: "a", info: { plugin: false, permission: false, live: true, error: "e".repeat(300) } }, { hello: "x", info: { plugin: true } }, { hello: "c", info: { plugin: true, error: "" } }, { attach: "c" }] },
];
for (const script of scripts) {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  const devices = script.devices.map(([id, push]) => device(id, push));
  const seen: Record<string, unknown[]> = Object.fromEntries(devices.map((d) => [d.id, []]));
  const saved: unknown[] = [];
  let status: number | undefined;
  let acks: string[] = [];
  const post = (async (url: string, init: RequestInit) => {
    const id = url.split("/").pop()!;
    seen[id]!.push({ post: url, headers: init.headers, redirect: init.redirect });
    if (status === undefined) throw new Error("down");
    return { status };
  }) as unknown as typeof fetch;
  const push = new PhonePush(() => devices, async () => void saved.push(devices.filter((d) => d.push).map((d) => d.id)), post, 30);
  const streams: Array<() => void> = [];
  const out: unknown[] = [];
  for (const op of script.ops) {
    if ("attach" in op) {
      const id = op.attach;
      const number = streams.length + 1;
      let onClose = () => {};
      const res = {
        writeHead: () => {},
        write: (text: string) => {
          seen[id]!.push({ stream: number, text });
          const seq = /^data: .*"seq":(\d+)\}\n\n$/.exec(text)?.[1];
          if (seq) for (const from of acks) push.ack(Number(seq), from);
        },
        end: () => void seen[id]!.push({ stream: number, end: true }),
        on: (_: string, f: () => void) => void (onClose = f),
      };
      push.attach(id, res as never);
      streams.push(() => onClose());
    } else if ("closed" in op) streams[op.closed - 1]!();
    else if ("hello" in op) push.hello(op.hello, op.info);
    else if ("ping" in op) {
      for (const set of (push as unknown as { live: Map<string, Set<{ write: (t: string) => void }>> }).live.values()) for (const r of set) r.write(": ping\n\n");
    } else if ("close" in op) push.close();
    else {
      status = op.status;
      acks = op.acks ?? [];
      // Real timers for the wait; only the clock is fixed.
      out.push({ delivered: await push.deliver(op.deliver) });
    }
    out.push({ receivers: push.hasReceivers(), phones: push.phones(), status: devices.map((d) => push.status(d.id)) });
  }
  push.close();
  add("push", { ...script, now: NOW, keys: { p256dh: phone, auth } }, { out, seen, saved });
  mock.timers.reset();
}
writeGolden("phone-push", cases);
