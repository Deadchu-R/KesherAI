// Stands in for Node's IPC channel when kesherd runs a plugin (crates/kesher-core/src/plugins/host.rs): each message is
// one line of stdin or stdout, so plugin-runner stays as the app has it. Loaded with --import before the runner, so it
// keeps its own hold of stdin and stdout before the runner closes the network modules. Bytes cross as {"$bytes": base64}.
const out = process.stdout.write.bind(process.stdout);
// Made now: later the runner may have closed the socket class a stream is made from.
void process.stderr;
function enc(key, value) {
  const raw = this[key];
  return raw instanceof Uint8Array ? { $bytes: Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString("base64") } : value;
}
const dec = (_key, v) => (v && typeof v === "object" && typeof v.$bytes === "string" && Object.keys(v).length === 1 ? Buffer.from(v.$bytes, "base64") : v);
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
