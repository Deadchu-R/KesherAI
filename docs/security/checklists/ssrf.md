# SSRF checklist

- **Source:** Claude-BugHunter, "web-vuln checklists for local hub + phone remote" (Gemini research r-20261221-10, `docs/research/r-20261221-10.md`).
- **Author / license:** Written by KesherAI for this product, inspired by the class names of the Claude-BugHunter checklists (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). The original text was not available when this was written, so the items are KesherAI's own, not a copy or translation. Compare with the original if it is found.
- **KesherAI adaptation:** KesherAI fetches pages for the user (browser tools, site icons, downloads, connectors, remote video/browser) from a PC on a home network. The danger is a page or a phone request making the PC call loopback services (ComfyUI, llama.cpp, the hub itself), the LAN or cloud metadata.
- Repo pointers are in `packages/core/src/` unless noted. Mark each item pass / fail / n.a. with where you checked.

## Checks
- [ ] Every server-side fetch of a user- or page-given URL resolves the name and refuses private, loopback, link-local (169.254.x.x) and `::ffff:` mapped addresses (the model is `privateIp` in `site-icon.ts`: "Only public web sites.").
- [ ] The address checked is the address connected to (no second DNS lookup between check and use).
- [ ] Redirects are followed by hand and re-checked at each hop, or refused.
- [ ] Only `http:` and `https:`; no `file:`, `ftp:`, `gopher:`.
- [ ] Loopback-only features accept loopback only (`isLoopbackUrl` in `kesherd-probe.ts`; cluster calls in `cluster-rpc.ts` accept only loopback or LAN IPs and refuse `0.0.0.0`).
- [ ] The agent's web tools (`packages/agent/src/system-tools.ts`, `session.ts`) and the browser tools (`browser-safety.ts`, `browser-bridge.ts`) pass through the same checks.
- [ ] Downloads (`routes/downloads.ts`, `fast-download.ts`) check the URL and the final redirect target.
- [ ] A phone-sent URL (remote browser, remote video: `remote-browser.ts`, `remote-video.ts`) is treated as untrusted exactly like a page-sent one.
- [ ] Local services behind the hub (ComfyUI at `/comfy-ui`, MCP) stay unreachable from other sites (cross-site refusal in `auth.ts`).
- [ ] Responses of a fetch are not returned raw to a remote key when they came from an internal address.

## Evidence to keep
The URL used (use a test host), the resolved address class, the refusal text.
