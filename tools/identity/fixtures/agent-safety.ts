/** Golden cases for agent/safety.rs (K117). Made-up data only. */
import { INTEGRITY, CONFIDENTIALITY, SINKS, TOOL_TAINT_LIST, toolTaint, taintRaisedBy, taintAsk, canFlow, join, meet, leq } from "../../../packages/agent/src/taint.js";
import { privateAddress, privateHostName, assertPublicUrl } from "../../../packages/agent/src/public-url.js";
import { installCommand, INSTALLABLE } from "../../../packages/agent/src/system-tools.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const code = (t: { integrity: string; confidentiality: string }) => [t.integrity, t.confidentiality];
for (const name of [...TOOL_TAINT_LIST.map(([n]) => n), "made_up_tool", "read"]) {
  const t = toolTaint(name);
  add("tool", name, [...code(t.output), ...t.sinks]);
}
const all = INTEGRITY.flatMap((integrity) => CONFIDENTIALITY.map((confidentiality) => ({ integrity, confidentiality })));
for (const a of all) {
  add("flow", code(a), SINKS.map((s) => canFlow(a, s)));
  for (const b of all) add("pair", [...code(a), ...code(b)], [code(join(a, b)), code(meet(a, b)), leq(a, b)]);
}
const paths = [undefined, "", "a.ts", "../x", "/proj/a", "/proj/../etc/x", "/proj", "/projx", "C:\\p\\a", "C:/p/../q", "/proj/./b/"];
for (const name of ["read_file", "search", "write_file", "run_command", "send_file", "web_fetch", "browser_upload", "gmail_draft", "made_up", "set_timer"]) {
  for (const path of paths) {
    for (const workspace of [undefined, "/proj", "C:/p/"]) {
      const input = path === undefined ? {} : { path };
      const raised = taintRaisedBy(name, input, workspace);
      add("raised", { name, input, ...(workspace ? { workspace } : {}) }, raised ? code(raised) : null);
      for (const [session, risk] of [[all[0]!, "exec"], [all[11]!, "write"], [all[11]!, "read"]] as const) {
        add("ask", { name, input, ...(workspace ? { workspace } : {}), session: code(session), risk }, taintAsk(session, name, risk, input, workspace));
      }
    }
  }
}
for (const host of [
  "localhost", "a.localhost", "printer.local", "x.internal", "router", "example.com", "example.com.", "", "127.0.0.1", "10.1.2.3", "8.8.8.8", "172.15.0.1", "172.16.0.1", "172.31.9.9", "172.32.0.1",
  "100.63.0.1", "100.64.0.1", "100.127.0.1", "100.128.0.1", "169.254.1.1", "192.168.0.1", "0.0.0.0", "010.0.0.1", "[::1]", "::", "fd00::1", "fe80::1%eth0", "fec0::1", "2001:db8::1",
  "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:808:808", "[::FFFF:C0A8:1]", "0:0:0:0:0:ffff:7f00:1",
]) {
  add("address", host, [privateAddress(host), privateHostName({ hostname: host } as URL)]);
}
for (const [url, ips] of [["ftp://example.com", []], ["https://localhost/", []], ["https://example.com", ["93.184.0.1"]], ["https://evil.example", ["1.1.1.1", "127.0.0.1"]], ["http://8.8.8.8/", ["10.0.0.1"]], ["https://gone.example", []]] as const) {
  const u = new URL(url);
  const out = await assertPublicUrl(u, async () => [...ips]).then(() => null, (e: Error) => e.message);
  add("url", [u.protocol, u.hostname, ...ips], out);
}
for (const name of [...Object.keys(INSTALLABLE), "nope"]) for (const platform of ["win32", "darwin", "linux", "freebsd"] as const) add("install", [name, platform], installCommand(name, platform));
writeGolden("agent-safety", cases);
