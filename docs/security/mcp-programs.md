# Security notes: program (stdio) MCP servers in kesherd (CX-01)

This is the author's own review, not an independent one; a review by someone else is still required before merge.
Date: 29.12.2026. Scope: `kesher-core/src/mcp/stdio.rs` and its use in `mcp/manager.rs`. Tested on Linux with a made-up
program only (`kesher-core/tests/mcp_stdio.rs`); not run on Windows or macOS.

**State:** nothing calls it. A `Manager` starts programs only after `with_programs`, which only the tests use. No guard
rule or forwarding entry reaches it.

## What holds

| Point | Test |
|---|---|
| Without a host, and for a server that is off, nothing is started | `nothing_is_started_without_a_host_or_when_a_step_refuses` |
| A packaged server starts only after the host's resolver and sandbox both succeed | the same |
| A packaged server gets the names a program needs and its own settings, not the shell's keys; no server gets kesherd's token from the shell | `a_packaged_program_sees_only_what_a_program_needs` |
| A changed tool list blocks its tools and calls, as recorded | `pins_block_and_approve_as_recorded` |
| A change that may have run is not sent again, and the program is not restarted for it | `a_program_that_dies_says_why_and_a_change_is_not_run_twice` |
| Stop and time limit | `a_call_can_be_stopped_and_has_a_time_limit` |
| Turned off, removed, idle, or the manager dropped: the process is killed (checked on Linux) | the last two tests |

No shell runs a program; arguments are passed as a list. On Windows a bare name is looked up on `PATH` only, and the
standard library quotes a batch file's arguments or refuses them. Bounds: 16 MB for a line, 2,000 bytes of error
output, 64 unwritten messages, 500 tools.

## What does not hold (accepted, as in the app, unless said)

- A server added by hand runs with the user's whole environment (without `KESHERD_TOKEN`) and no sandbox: adding it is
  running a program. So is writing `mcp.json`.
- The OS sandbox of a packaged server is the host's answer. There is no real host for packages yet, so they are refused.
- A program's error output can reach the server's status, which the screens show. A program that prints its key there
  shows it.
- No limit on CPU, memory or the number of configured programs.
- A program that leaves its process group and loses its parent can outlive the kill. On Windows `taskkill /T` does not
  find what an already ended program left behind, and there is no job object.
- On Unix, when a program ends by itself its group is killed after it was reaped. With an empty group its number could
  in theory be reused in between.

## For the reviewer

- Before any wiring: who may make a program start. `PUT /api/mcp/servers` allows a program only from this computer
  (`isLocalRequest`); `reconnect`, `app-call` and the view of an existing program server are open to a paired device,
  as in the app, and start it.
- A real `ProgramHost`: its environment (the login shell's and KesherAI's runtimes), and that `sandbox` never returns
  the entry unwrapped where the app would have wrapped it.
- `mcp/stdio.rs`: the kill and reap order (`Program::close`, `watch`), and the locks between them and the manager.
