# Agent files / קבצי סוכנים

Copy a file from here to a project's `.kesher/agents/` (or `.claude/agents/`). KesherAI picks it up within a second,
with no restart (hot reload); a changed or removed file is seen the same way.

העתיקו קובץ מכאן לתיקייה `.kesher/agents/` של פרויקט. KesherAI טוען אותו תוך שנייה, בלי הפעלה מחדש.

## Fields

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | no (the file's name) | The agent's short name. |
| `description` | yes | When to use it: the chat picks agents by this line. |
| instructions (under `---`) | yes | The agent's own prompt. |
| `tools` | no | The only tools it may use (Claude Code's names work: Read, Grep, Glob, Edit, Write, WebSearch, WebFetch). Edit or Write make it a worker in its own copy of the project. |
| `disallowedTools` | no | Tools it may never use, even when its role has them. |
| `model` | no | `small`, `strong`, `auto`, `inherit`, or a model id such as `ollama/qwen3`. |
| `maxTurns`, `maxMinutes` | no | Its step and time caps (above 0). |
| `background` | no | `true`: the chat goes on while it works. |
| `max_delegation_depth` | no | `0` or `1`. An agent never starts other agents: depth 1 is the most. |

## Invalid files

A file that is not a valid agent is left out, and Settings > Helpers says why (for example "Missing description",
"max_delegation_depth is "2"", or "tools lists Task: an agent cannot start other agents").

## Examples

- `code-reviewer.md`: an English read-only reviewer.
- `bodek-tirgum.md`: a Hebrew instructions agent that checks Hebrew and English UI texts.
