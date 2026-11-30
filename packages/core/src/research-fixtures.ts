/**
 * A saved Gemini research file in the reader's exact format (researchFileText in gemini-reader.ts): the header, Gemini's
 * "You said" label with the full prompt (which itself shows the task-line format), then "Gemini said" and the report.
 * Used by research-status.test.ts.
 */
export const UNITY_REPORT = `# Unity editor automation

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
KesherAI#12 Unity editor automation
An AI agent drives Unity 6 (6000.x) on Windows through the editor's command line and a small editor plugin. Research how competitors automate the Unity editor end to end.
End with a part "Concrete Implementation Tasks", one per line, in the form:
S — task — How to check it is done: …
Gemini said
Show thinking
Unity Editor Automation for an AI Agent
1. Current Landscape
Unity's own AI tools and third-party MCP servers already let an agent open scenes, edit components and run tests; the most reliable path is a small editor package that listens on a local socket and runs batch commands.
Most competitors keep the editor open and talk to it, rather than starting Unity in batch mode for every step.
2. Language and Weight
The bridge itself is C# inside the editor; the controller stays in TypeScript in KesherAI's core.
3. Concrete Implementation Tasks
S — Add a Unity version check that reads ProjectVersion.txt — How to check it is done: the Unity page shows 6000.x for a test project.
**M** — Write the editor bridge package that listens on 127.0.0.1 only — How to check it is done: a ping from KesherAI gets an answer in under a second.
1. L — Run play-mode tests from the agent and read the results XML — How to check it is done: a failing test shows as failed in the chat.
- S: Close the editor the agent opened when the task ends (done when: no Unity process is left after the test).
S — Log every bridge command to the run log — How to check it is done: the log lists each command with its time.
`;
