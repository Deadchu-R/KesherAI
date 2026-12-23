/** Golden cases for agent/team.rs (K120), with scripted models. Made-up data only. */
import { debateTurn, modelFamily, parseVerdict, pickCriticModel, quoteEvidence, runEvidence, toolOutputSources } from "../../../packages/agent/src/debate.js";
import { fanoutSynthesize, parseSubtasks } from "../../../packages/agent/src/fanout.js";
import { formatRoleReport, roleReportOrText } from "../../../packages/agent/src/role-report.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
  const scripted = (replies: any[], asked: unknown[]) => async (request: any, _signal?: unknown, onText?: (t: string) => void) => {
    asked.push(request);
    const next = replies.shift();
    if (next === undefined || next === "!") throw new Error("no reply");
    const reply = typeof next === "string" ? { text: next, toolCalls: [] } : next;
    if (reply.text) onText?.(reply.text); // as the Rust fake does
    return reply;
  };

  for (const id of ["Qwen3-14B.gguf", "a/b\\Llama-3", "zephyr-7b", "7b", "org/gpt-oss"]) add("family", id, modelFamily(id));
  for (const [w, c] of [["qwen-a", ["qwen-a", "Qwen-b", "gemma"]], ["x", ["x"]]] as const) add("critic", [w, c], pickCriticModel(w, c));
  const sources = ["He said: the quick brown fox jumps over the lazy dog, twice."];
  for (const a of ['He wrote "the quick  brown fox jumps over" and "something that is nowhere here" and «short» and “another missing passage of text”', '"open\nquote that is long enough to count" x', "none"]) add("quotes", [a, sources], quoteEvidence(a, sources));
  const runs = ["plain", "# tests 4\n# pass 3\n# fail 1", "✖ 2 problems", "10 passed"];
  for (const a of ["All tests pass.", "the build succeeded", "no errors", "הבדיקות עברו", "it works"]) for (const s of [runs, ["10 passed", "3 failed"], ["ok then\nsrc/x.ts error TS2304"], []]) add("run", [a, s], runEvidence(a, s));
  const talk = [{ role: "tool", content: "one" }, { role: "user", content: "u" }, { role: "tool", content: "short", original: "the original" }, { role: "tool", content: "" }, { role: "tool", content: "newest" }];
  for (const max of [100, 10, 0]) add("sources", [talk, max], toolOutputSources(talk as never, max));
  for (const v of ["", "OK", " ok. ! ", "okay", "FIX: do x\nand y", "fix", "wrong language"]) add("verdict", v, parseVerdict(v));

  const request = { messages: [{ role: "system", content: "s" }, { role: "user", content: "question" }], tools: [] };
  for (const [planner, critic, worker, budget, last] of [
    [["1. plan"], ["OK"], ["answer"], 1500, "user"], [["plan"], ["FIX: more"], ["a1", "a2"], 1500, "user"], [["!"], ["!"], ["a1"], 1500, "user"],
    [["plan"], ["FIX: x"], ["a1", "  "], 1500, "user"], [["plan"], [], [{ text: "t", toolCalls: [{ id: "1", name: "n", arguments: {} }] }], 1500, "user"],
    [[], [], ["a1"], 50, "user"], [["p".repeat(7000)], [], ["a1"], 1500, "user"], [[], [], ["direct"], 1500, "tool"],
  ] as any[]) {
    const asked: unknown[] = [];
    const streamed: string[] = [];
    let revised: boolean | null = null;
    const turn = debateTurn(scripted([...worker], asked), { planner: scripted([...planner], asked), critic: scripted([...critic], asked), tokenBudget: budget, evidence: () => " fact ", onChecked: (i) => (revised = i.revised) }, () => true);
    const req = last === "user" ? request : { ...request, messages: [...request.messages, { role: "tool", content: "r", toolCallId: "1" }] };
    const reply = await turn(req as never, new AbortController().signal, (d) => streamed.push(d));
    add("debate", { planner, critic, worker, budget, request: req }, { reply, revised, streamed: streamed.join(""), asked });
  }

  for (const t of ['{"subtasks": ["a", " b ", "a", 3, ""]}', "1. one\n2) two\n- three\n\nfour", "{bad}\n* x", '{"subtasks": []}', ""]) add("subtasks", t, parseSubtasks(t, 3));
  for (const t of [
    '{"findings": ["f1", " f2 "], "file_refs": ["a.ts:1", "../x", "/etc", "C:\\\\x", "~/y"], "confidence": 85, "open_questions": "why"}', 'noise {"x":1} then {"findings":"only","confidence":"0.333","fileRefs":["b"]}',
    '{"findings": [], "confidence": 1}', "plain words", "", '{ broken {"findings":["in"],"confidence":-2}', '{"findings":["a"],"confidence":"x"}',
  ]) {
    const r = roleReportOrText(t);
    add("report", t, [r.findings, r.fileRefs, r.confidence, r.openQuestions, formatRoleReport(r)]);
  }
  for (const [planner, worker, synth] of [
    [['{"subtasks":["x","y","z"]}'], ['{"findings":["fx"],"confidence":0.9}', "!", "text z"], ["final"]],
    [["!"], ["only"], ["!"]], [["a\nb"], ["", ""], []],
  ]) {
    const asked: unknown[] = [];
    const out = await fanoutSynthesize("the question", { planner: scripted([...planner!], asked), worker: scripted([...worker!], asked), synthesizer: scripted([...synth!], asked) }, new AbortController().signal);
    add("fanout", { planner, worker, synth }, { answer: out.answer, hops: out.hops.map((h) => [h.role, h.subtask ?? "", h.text, !!h.failed]), asked });
  }
  writeGolden("agent-team", cases);
}
void main();
