# Lead chat gaps

What the connector hit when it talked to the lead chat, so the lead can be made
usable for full autonomy. One row per failure: what was asked, what failed.

| When | Asked | Failed |
|---|---|---|
| — | — | — |

## How it is filled

`kesher_lead_send` and `kesher_lead_read` (packages/core/src/mcp-connector-tools.ts)
go through the same desk as the page (`HubClient.leadChat`), so approvals,
rate limits and the "Claude connector may read and run" switch are shared, never
bypassed. A failure is recorded here by the caller of the tools (the MCP
server passes `logGap`); a refused ask (`kind: "refused"`) is recorded too.
