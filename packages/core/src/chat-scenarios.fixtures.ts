/** Made-up CP1 turns and their expected user-visible events. */
export const CHAT_TIME = Date.UTC(2020, 5, 15, 12);

export interface ScriptedTurn {
  role: "user" | "tool";
  text: string;
  call?: { id: string; name: string; arguments: Record<string, unknown> };
  expectedToolOutput?: string;
  hold?: boolean;
}

export const normalAnswer = {
  prompt: "What color is the sample tile?",
  reply: "The sample tile is blue.",
  transcript: [
    ["user", "What color is the sample tile?"],
    ["assistant", "The sample tile is blue."],
  ],
} as const;

export const fileAnswer = {
  prompt: "Write the sample note.",
  path: "note.txt",
  contents: "The sample is ready.\n",
  reply: "I wrote the note.",
  call: {
    id: "write-note", name: "write_file", arguments: { path: "note.txt", content: "The sample is ready.\n" },
  },
  transcript: [
    ["user", "Write the sample note."],
    ["tool_call", "write_file", "write-note", { path: "note.txt", content: "The sample is ready.\n" }],
    ["tool_result", "write_file", "write-note", true],
    ["assistant", "I wrote the note."],
  ],
} as const;

export const question = {
  prompt: "Ask me which sample to use.",
  call: {
    id: "pick-sample", name: "ask_user", arguments: { question: "Which sample?", options: ["Blue", "Green"] },
  },
  answer: "Green",
  reply: "I'll use the green sample.",
  transcript: [
    ["user", "Ask me which sample to use."],
    ["tool_call", "ask_user", "pick-sample", { question: "Which sample?", options: ["Blue", "Green"] }],
    ["question", "Which sample?", ["Blue", "Green"]],
    ["answer", "Green"],
    ["tool_result", "ask_user", "pick-sample", true],
    ["assistant", "I'll use the green sample."],
  ],
} as const;

export const queued = {
  first: "Start with the first sample.",
  second: "Now take the second sample.",
  firstReply: "The first sample is ready.",
  secondReply: "The second sample is ready.",
  transcript: [
    ["user", "Start with the first sample."],
    ["assistant", "The first sample is ready."],
    ["user", "Now take the second sample."],
    ["assistant", "The second sample is ready."],
  ],
} as const;

export const undo = {
  previous: "The sample is pending.\n",
  event: ["undo", "note.txt", "previous"],
} as const;

export const restart = {
  prompt: "Prepare the last sample.",
  heldReply: "This reply never finished.",
  reply: "The last sample is ready.",
  transcript: [
    ["user", "Prepare the last sample."],
    ["user", "KesherAI restarted (an update or a restart) while you were working on this. Continue the task from where you stopped. First look at the last tool results above to see what was already done, and do not repeat finished steps."],
    ["assistant", "The last sample is ready."],
  ],
} as const;
