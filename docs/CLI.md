# Command line and server mode

## Without a window

- Desktop app: `KesherAI --headless` (or `--server`) runs KesherAI with no window — the tray icon opens it. **Settings → "Start with the computer, in the background"** does this at every start-up, so a strong computer is always there for the phone and your other computers.
- From the repository: `kesher serve [--port 7420] [--data-dir …]` (the same as `kesher-core`).

## `kesher`

```
kesher chat "explain BM25"            one answer, streamed
kesher chat                            an interactive chat (empty line quits)
    --model <id>  --persona <name>  --code <folder>  --web  -y (approve every tool)
echo "text" | kesher chat --persona Editor
kesher models [category]               the models you can use (● = active)
kesher search "refund policy"          your knowledge bases, with sources
kesher run "Translate line by line" text="..." language=English
kesher status
```

## For scripts and coding agents: `--json` and exit codes

Add `--json` to any command: stdout then holds exactly one JSON object, nothing else (no colours, no streamed text):

```
{"schema":"kesher.cli/1","ok":true,"command":"models","data":[{"id":"…","category":"chat","location":"local","active":true}]}
{"schema":"kesher.cli/1","ok":false,"command":"run","error":{"code":"failed","message":"…","exit":6},"data":{"runId":"…","log":[…]}}
```

`data` per command: `chat` {conversationId, modelId, url, answer, tools, denied}; `models` a list; `search` the hits; `run` {runId, pipeline, status, log, files}; `status` {version, url, activeModels, engine}; `agent status` {text}; `help` the commands. `kesher chat --json` needs a message (no interactive chat), and nobody answers an approval: without `-y` every approval is denied and the run ends with exit 7.

| Exit | `error.code` | Meaning |
| --- | --- | --- |
| 0 | | it worked |
| 1 | `error` | anything else (the message says what) |
| 2 | `usage` | wrong command or arguments |
| 3 | `unreachable` | KesherAI is not running at the address |
| 4 | `not_found` | no such model, persona or pipeline |
| 5 | `auth` | the token was refused |
| 6 | `failed` | the work ran and failed (pipeline error, the chat's agent errored) |
| 7 | `approval_denied` | an action needed approval and did not get it |

The codes are the same without `--json`. The contract lives in `packages/core/src/cli-contract.ts`; `schema` changes only on a breaking change.

It talks to the KesherAI running on this computer; chats it starts appear in the app. For another computer: `--url http://host:7420 --token <remote token>` (or `KESHER_URL`, `KESHER_TOKEN`); an app access key works too.

Where it is: the desktop app ships `kesher.cmd` (Windows) and `kesher` (macOS, Linux) in its resources folder (`C:\Users\<you>\AppData\Local\Programs\KesherAI\resources` on Windows) — add that folder to PATH. In the repository: `node packages/core/dist/cli.js`, or `pnpm --filter @kesher/core exec kesher`.
