/* global process, Buffer */
// Stands in for Node's IPC channel when kesherd runs a plugin (crates/kesher-core/src/plugins/host.rs): each message is
// one line of stdin or stdout, so plugin-runner stays as the app has it. Loaded with --import before the runner, so it
// keeps its own hold of stdin and stdout before the runner closes the network modules. Bytes cross as {"$bytes": base64}.
import childProcess from "node:child_process";
import dns from "node:dns";
import nodeModule from "node:module";
import net from "node:net";
import v8 from "node:v8";

const out = process.stdout.write.bind(process.stdout);
// Made now: later the runner may have closed the socket class a stream is made from.
void process.stderr;
function enc(key, value) {
  const raw = this[key];
  return raw instanceof Uint8Array ? { $bytes: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("base64") } : value;
}
const dec = (_key, v) => (v && typeof v === "object" && typeof v.$bytes === "string" && Object.keys(v).length === 1 ? Buffer.from(v.$bytes, "base64") : v);
// The ways around the runner's own refusals that the security review found (docs/security/plugin-host.md), closed here
// before the plugin's code loads. The runner stays as the app has it.
const about = JSON.parse(process.env.KESHER_PLUGIN ?? "{}");
const may = new Set(about.permissions ?? []);
function close(target, names, permission) {
  for (const name of names) {
    if (!target || !(name in target)) continue;
    const value = () => {
      throw new Error(`The plugin ${about.id} did not ask for the "${permission}" permission (it tried ${name}).`);
    };
    Object.defineProperty(target, name, { value, writable: false, configurable: false });
  }
}
// Not every Node has these. Required, not imported: a module imported before it is changed keeps its old named exports
// (seen with node:sqlite).
const load = nodeModule.createRequire(process.execPath);
const optional = (name) => {
  try {
    return load(name);
  } catch {
    return undefined;
  }
};
if (!may.has("network")) {
  // A stream's own class is the socket class the runner refuses by name.
  close(net.Socket.prototype, ["connect"], "network");
  close(net.Server.prototype, ["listen"], "network");
  close(net, ["_createServerHandle"], "network");
  close(optional("node:dgram"), ["_createSocketHandle"], "network");
  close(dns.promises, Object.keys(dns.promises).filter((n) => /^(lookup|resolve|reverse|Resolver)/.test(n)), "network");
  close(dns, ["reverse", "lookupService", "resolveMx", "resolveTxt", "resolveSrv", "resolveCname", "resolveNs", "resolveSoa", "resolvePtr", "resolveNaptr", "resolveCaa"], "network");
}
if (!may.has("shell")) {
  close(childProcess.ChildProcess.prototype, ["spawn"], "shell");
  close(process, ["kill", "_kill", "_debugProcess"], "shell");
  // A debugger port would let other programs run code here.
  close(optional("node:inspector"), ["open", "Session"], "shell");
}
if (!may.has("filesystem")) {
  // These write or read files without going through node:fs.
  close(v8, ["writeHeapSnapshot", "setHeapSnapshotNearHeapLimit"], "filesystem");
  close(process, ["loadEnvFile"], "filesystem");
  // A diagnostic report is a file too, also one Node writes by itself once these are set.
  close(process.report, ["writeReport"], "filesystem");
  for (const name of ["directory", "filename", "reportOnFatalError", "reportOnSignal", "reportOnUncaughtException"]) {
    if (process.report && name in process.report) Object.defineProperty(process.report, name, { value: process.report[name], writable: false, configurable: false });
  }
  close(optional("node:sqlite"), ["DatabaseSync", "backup"], "filesystem");
  close(optional("node:wasi"), ["WASI"], "filesystem");
}
// Loader hooks run on another thread, where none of the refusals hold.
if (!may.has("network") || !may.has("shell") || !may.has("filesystem")) close(nodeModule, ["register"], "shell");

process.send = (message) => {
  out(`\x1e${JSON.stringify(message, enc)}\n`);
  return true;
};
let rest = [];
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  const lines = chunk.split("\n");
  if (lines.length === 1) return void rest.push(chunk);
  lines[0] = rest.join("") + lines[0];
  rest = [lines.pop()];
  for (const line of lines) process.emit("message", JSON.parse(line, dec));
});
// kesherd closed the pipe or is gone: no plugin process outlives it.
process.stdin.on("end", () => process.exit(0));
