# Security checklists

Six short web-vulnerability checklists for KesherAI's local server (loopback) and the phone remote (`kd_` device keys, `kw_` watch keys, shared token). There is no cloud backend.

Inspired by Claude-BugHunter (CC BY 4.0; via Gemini research r-20261221-10, `docs/research/r-20261221-10.md`); the items were written by KesherAI, since the original text was not available. Each file repeats the attribution in its header.

| File | Class |
| --- | --- |
| [auth-bypass.md](auth-bypass.md) | the `onRequest` gate, local vs remote, key scopes |
| [idor.md](idor.md) | guest, share, watch and file access to other objects |
| [ssrf.md](ssrf.md) | server-side fetches reaching loopback, LAN or metadata |
| [xss.md](xss.md) | interface, generated pages, notifications |
| [open-redirect.md](open-redirect.md) | sign-in returns, games host, links |
| [evidence-hygiene.md](evidence-hygiene.md) | keeping keys and personal data out of reports |

Left out on purpose: enterprise CVE chains and bounty-platform report templates.
