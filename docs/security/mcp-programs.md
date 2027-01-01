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

## Before wiring

A new review of the route that starts a program, its guard rule, the program host and shutdown.
