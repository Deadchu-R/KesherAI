import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession, type ModelTurn } from "./session.js";
import { CODE_TOOLS } from "./tools.js";
import { sendFileTool } from "./send-file.js";
import { SAY_ONLY_NUDGE } from "./turn-shape.js";

const ASK = 'Create three files: a.txt containing "one", b.txt containing "two", c.txt containing "three". Then write summary.md that lists the three files and what each contains.';

/**
 * The todo-steps flow of the chat checks, scripted: a bare first write (kept or re-asked), the list, the files, the
 * summary, then a model that forgets to send the summary and, once nudged, sends it more than once.
 */
async function flow(firstIsTodo: boolean) {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-once-"));
  let n = 0;
  const call = (name: string, args: Record<string, unknown>) => ({ id: `c${++n}`, name, arguments: args });
  const script: Array<() => { text: string; toolCalls: ReturnType<typeof call>[] }> = [
    () => ({ text: "", toolCalls: [call("write_file", { path: "a.txt", content: "one" })] }),
    ...(firstIsTodo ? [] : [() => ({ text: "I'll make the list first.", toolCalls: [call("todo", { items: [{ text: "files", status: "in_progress" }] })] })]),
    () => ({ text: "", toolCalls: [call("write_file", { path: "b.txt", content: "two" }), call("write_file", { path: "c.txt", content: "three" })] }),
    () => ({ text: "", toolCalls: [call("write_file", { path: "summary.md", content: "a, b, c" })] }),
    // No send yet: the final answer gets the one send-file nudge; the model then posts the summary twice in one step...
    () => ({ text: "All done.", toolCalls: [] }),
    () => ({ text: "", toolCalls: [call("send_file", { path: "summary.md" }), call("send_file", { path: "summary.md" })] }),
    // ...and once more when the list reminder comes (the todo is still open).
    () => ({ text: "Sent.", toolCalls: [] }),
    () => ({ text: "", toolCalls: [call("send_file", { path: "summary.md" })] }),
    () => ({ text: "Done.", toolCalls: [] }),
  ];
  const model: ModelTurn = async (req) => {
    if (String(req.messages.at(-1)?.content).includes(SAY_ONLY_NUDGE)) return { text: "I'll start.", toolCalls: [] };
    return (script.shift() ?? (() => ({ text: "Done.", toolCalls: [] })))();
  };
  const session = new AgentSession({ id: "s", modelId: "m", model, mode: "auto", workspace, tools: [...CODE_TOOLS, sendFileTool], systemPrompt: "sys", shortAnswers: () => ({ maxLines: 8 }), sendMadeFiles: () => true });
  session.send(ASK);
  await new Promise<void>((resolve) => {
    const on = (e: { type: string }) => {
      if (e.type === "assistant" && (e as { text?: string }).text === "Done.") {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
    setTimeout(resolve, 4000);
  });
  return session;
}

for (const firstIsTodo of [false, true]) {
  test(`no tool call runs twice for the same step (todo-steps flow, ${firstIsTodo ? "no list" : "with a list"})`, async () => {
    const s = await flow(firstIsTodo);
    const calls = s.events.filter((e) => e.type === "tool_call").map((e) => `${(e as { name: string }).name} ${JSON.stringify((e as { input: unknown }).input)}`);
    assert.equal(new Set(calls).size, calls.length, `a call ran twice: ${calls.join(" | ")}`);
    assert.ok(calls.some((c) => c.startsWith("send_file")), "the summary was sent once");
  });
}
