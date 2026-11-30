# Remote MCP servers with full OAuth 2.1…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-11-30.

# Remote MCP Servers with Full OAuth 2.1 in an Electron Desktop AI Client

## Executive Summary

The **Model Context Protocol (MCP) Authorization Specification** (updated in the 2025-03-26 / 2025-06-18 / 2025-11-25 MCP revisions) standardizes remote HTTP/Streamable-HTTP MCP server authentication around **OAuth 2.1** (RFC draft `draft-ietf-oauth-v2-1`), **OAuth 2.0 Protected Resource Metadata (RFC 9728)**, **Authorization Server Metadata (RFC 8414)**, **Dynamic Client Registration (RFC 7591)**, **Client ID Metadata Documents (CIMD)**, **PKCE with `S256` (RFC 7636)**, and **Resource Indicators (`resource` parameter, RFC 8707)**.

In an **Electron desktop client** like KesherAI, implementing remote MCP OAuth 2.1 cleanly requires solving five practical challenges:
1. **Unauthenticated `401` Discovery Handshake:** Probing the remote MCP endpoint, parsing `WWW-Authenticate: Bearer resource_metadata="..."`, fetching `/.well-known/oauth-protected-resource`, and resolving the upstream `authorization_servers` metadata (`/.well-known/oauth-authorization-server` or OpenID Connect discovery).
2. **Client Registration Without Pre-Shared Secrets:** Supporting **RFC 7591 Dynamic Client Registration (DCR)** when `registration_endpoint` is advertised, **Client ID Metadata Documents (CIMD)** (URL-based `client_id` introduced in newer MCP auth specs for servers that disable open DCR), and fallback **pre-configured `client_id`** overrides.
3. **Browser-Based PKCE Flow & Callback Capture:** Opening the system browser via `shell.openExternal` (never an untrusted iframe) with `code_challenge_method=S256`, `state`, and `resource=<mcp_server_url>`, and capturing the redirect via an ephemeral **`localhost` loopback listener** (or `kesherai://oauth/callback` deep link).
4. **Encrypted Token Persistence & Single-Flight Refresh:** Storing tokens in OS-backed encryption (`electron.safeStorage`) and serializing `refresh_token` rotation with a per-server mutex so concurrent MCP tool calls do not trigger replay-detection revocation.
5. **Non-Blocking Sign-In Card UX:** Rendering an inline chat/settings sign-in card when an MCP server returns `401` or `insufficient_scope` (step-up authorization), letting the user authenticate in one click and automatically retrying the pending tool call.

---

## 1. How Leading Competitors Implement Remote MCP OAuth 2.1

### 1.1 Claude Desktop (Anthropic)
- **Architecture & Discovery:**
  - Claude Desktop (Electron) added native remote MCP connectors (**Integrations / Custom Connectors**) built directly on Anthropic's official `@modelcontextprotocol/sdk` OAuth 2.1 client pipeline (Anthropic Docs: *Connect to Remote MCP Servers*, https://support.anthropic.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp; MCP Specification: *Authorization*, https://modelcontextprotocol.io/specification/2025-03-26/basic/authorization).
  - When a user adds a remote `https://...` MCP URL, Claude probes the endpoint, follows `WWW-Authenticate` / `/.well-known/oauth-protected-resource` -> `/.well-known/oauth-authorization-server`, and automatically performs **Dynamic Client Registration (RFC 7591)** if no static `client_id` is supplied.
- **Browser & Callback Flow:**
  - Launches the user's **external default OS browser** via `shell.openExternal` with a `localhost` loopback `redirect_uri` and PKCE `S256` challenge so existing SSO cookies (Google, GitHub, Okta, Linear, Sentry) work seamlessly without re-typing passwords inside Electron.
- **Sign-In Card UX:**
  - Displays a clean **Connector Card** inside Settings and inline in chat tool-use prompts (*"Connect to <ServerName>"* button with requested scopes and domain badge). Once authorized, tokens refresh silently in the background and the card switches to `Connected` with a `Disconnect` (token revocation/wipe) action.
- **Source Links:**
  - MCP Official Authorization Specification: https://modelcontextprotocol.io/specification/2025-03-26/basic/authorization
  - MCP TypeScript SDK (`modelcontextprotocol/typescript-sdk` — `auth.ts` OAuth 2.1 client): https://github.com/modelcontextprotocol/typescript-sdk
  - Anthropic Custom Connectors / Remote MCP Guide: https://support.anthropic.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp

### 1.2 Cursor (Anysphere)
- **Architecture & Discovery:**
  - Cursor (Electron/VS Code fork) supports remote Streamable HTTP and SSE MCP servers in `~/.cursor/mcp.json` or project `.cursor/mcp.json` with zero-config OAuth 2.1 discovery (Cursor Documentation: *Model Context Protocol (MCP)*, https://docs.cursor.com/context/model-context-protocol).
  - Supports full RFC 9728 Protected Resource Metadata discovery, RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic Client Registration, and optional manual `auth.CLIENT_ID` / `auth.CLIENT_SECRET` fields in `mcp.json` for providers that restrict DCR.
- **Browser & Callback Flow:**
  - Uses Cursor's custom protocol handler (`cursor://anysphere.cursor-mcp/oauth/callback`) or local loopback port to receive the authorization code from the external system browser.
- **Sign-In Card UX:**
  - In **Cursor Settings -> MCP**, each remote server shows a status indicator (`yellow` = *Needs authentication* with a clickable **`Needs login` / `Connect`** pill; `green` = *Enabled* with tool count; `red` = *Error* with expandable protocol logs). In Agent chat, hitting an unauthenticated MCP server surfaces an inline **`Authenticate <Server>`** card that resumes the agent loop immediately upon callback completion.
- **Source Links:**
  - Cursor MCP Documentation: https://docs.cursor.com/context/model-context-protocol

### 1.3 Visual Studio Code (Microsoft)
- **Architecture & Discovery:**
  - VS Code (Electron) implements the full MCP Authorization spec inside its built-in MCP client (`mcp.json`), including **RFC 9728 Protected Resource Metadata**, **RFC 8414 AS Metadata**, **RFC 7591 Dynamic Client Registration**, **Client ID Metadata Documents (CIMD)**, and **step-up authorization** (`WWW-Authenticate` with `insufficient_scope`) (VS Code Documentation: *Use MCP servers in VS Code*, https://code.visualstudio.com/docs/copilot/chat/mcp-servers; VS Code Open-Source Repository, https://github.com/microsoft/vscode).
- **Browser & Callback Flow:**
  - Integrates with VS Code's `AuthenticationSession` / `UriHandler` (`vscode://` or local loopback port), delegating login to the external system browser with PKCE `S256` and `resource` parameter binding, and persisting tokens in the OS credential manager via Electron `safeStorage`.
- **Sign-In Card UX:**
  - Shows a modal/notification prompt (*"The MCP server '<name>' wants to authenticate using <AuthServer>"* with **`Allow` / `Cancel`**) before opening the browser, plus a persistent **`Accounts` / MCP Server QuickPick** menu showing account identity, active scopes, and `Sign Out`.
- **Source Links:**
  - VS Code MCP Servers Documentation: https://code.visualstudio.com/docs/copilot/chat/mcp-servers
  - VS Code Open-Source Repository (`microsoft/vscode`): https://github.com/microsoft/vscode

### 1.4 LM Studio (`lmstudio-ai`)
- **Architecture & Discovery:**
  - LM Studio (Electron desktop app) added remote MCP server support in `mcp.json` alongside local stdio servers, supporting both static `headers` (`Authorization: Bearer ...`) and OAuth 2.1 browser sign-in for remote Streamable HTTP endpoints (LM Studio Documentation: *MCP / Tool Use*, https://lmstudio.ai/docs/app/plugins/mcp).
- **Browser & Callback Flow:**
  - Opens the external system browser for OAuth 2.1 authorization code + PKCE exchange via loopback callback, storing session credentials locally per MCP server entry.
- **Sign-In Card UX:**
  - Renders a compact server status row inside the **Program / Integrations** drawer with a **`Sign In` / `Reconnect`** button, scope inspection, and per-tool enable/disable toggles once the `tools/list` handshake completes post-auth.
- **Source Links:**
  - LM Studio MCP Documentation: https://lmstudio.ai/docs/app/plugins/mcp

---

## 2. Comparative Summary Matrix

| Client | Discovery (RFC 9728 / 8414) | Client Registration | Callback Mechanism | Token Storage | Sign-In UX Pattern |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Claude Desktop** | Full RFC 9728 + 8414 | RFC 7591 DCR + static override | External browser -> loopback | OS Keychain (`safeStorage`) | Settings Connector card + inline chat prompt |
| **Cursor** | Full RFC 9728 + 8414 | RFC 7591 DCR + `mcp.json` `CLIENT_ID` | External browser -> `cursor://` URI / loopback | Encrypted local credential store | Yellow `Needs login` badge + inline Agent card |
| **VS Code** | Full RFC 9728 + 8414 + Step-up scopes | RFC 7591 DCR + CIMD + static | External browser -> `vscode://` / loopback | OS Keychain (`safeStorage`) | Pre-redirect `Allow` dialog + Account menu |
| **LM Studio** | Standard MCP OAuth 2.1 | DCR + static headers | External browser -> loopback | Local encrypted store | Integrations drawer `Sign In` row + tool toggles |

---

## 3. What to Take and What to Leave for KesherAI

KesherAI is an **open-source, local-first Electron + mobile AI app** that uniquely includes **both a system browser handoff and a built-in browser**, plus cross-device sync to phone/watch.

### What to Take
1. **Strict RFC 9728 -> RFC 8414 -> RFC 7591 + CIMD Discovery Chain (from VS Code & MCP SDK):**
   - Implement the exact MCP Authorization discovery sequence:
     1. Send initial MCP `initialize` / `POST` without token -> receive `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="<url>"` (or probe `<origin>/.well-known/oauth-protected-resource` as fallback).
     2. Fetch Protected Resource Metadata (`resource`, `authorization_servers`, `scopes_supported`).
     3. Fetch Authorization Server Metadata (`/.well-known/oauth-authorization-server` or `/.well-known/openid-configuration`).
     4. Obtain `client_id` via: (a) user-configured static `client_id`, (b) **Client ID Metadata Document (CIMD)** HTTPS URL if `client_id_metadata_document_supported: true`, or (c) **Dynamic Client Registration (RFC 7591)** `POST` to `registration_endpoint`.
2. **Ephemeral Loopback HTTP Listener (`127.0.0.1` ephemeral port `/callback`) as Primary Redirect URI:**
   - RFC 8252 (OAuth 2.0 for Native Apps) explicitly recommends loopback IP redirects (`127.0.0.1`) over custom URI schemes (`kesherai://`) for desktop apps because loopback avoids OS protocol-handler hijack/collision when multiple Electron builds (dev vs. prod) are installed, and works reliably with every IdP (Auth0, Okta, GitHub, Google, Entra ID, Keycloak). Register the loopback callback URI during DCR.
3. **External System Browser by Default, Optional Built-In Browser Session (KesherAI Advantage):**
   - Open `shell.openExternal(authUrl)` by default so users reuse their existing password manager and SSO sessions, while offering a secondary **"Sign in with KesherAI Browser"** option in the sign-in card for isolated/work profiles.
4. **Single-Flight Token Refresh Mutex + `safeStorage` Encryption:**
   - OAuth 2.1 mandates **Refresh Token Rotation** (each refresh invalidates the old `refresh_token`). If an agent invokes 4 MCP tools in parallel right as `access_token` expires, firing 4 simultaneous `grant_type=refresh_token` requests will trigger IdP replay detection and revoke the entire session. Wrap token refresh in an in-memory promise lock (`refreshLocks.get(serverId)`).
5. **Inline Sign-In Card with Scope Preview & Auto-Resume:**
   - When an MCP server returns `401` or `403 insufficient_scope`, pause the tool call cleanly and render a **Sign-In Card** in the chat stream (and Settings) showing: server domain, issuer domain, requested scopes, **`Sign in in Browser`** button, **`Copy Auth URL`** fallback, and **`Cancel`**. Automatically retry the paused MCP request as soon as the callback finishes.

### What to Leave
1. **Embedded Unsandboxed WebView / `<webview>` for Third-Party OAuth:** Never load third-party login pages inside a privileged Electron renderer or strip `X-Frame-Options`; this breaks WebAuthn/Passkeys, triggers Google/Okta anti-phishing blocks, and exposes cookies.
2. **Legacy OAuth 2.0 Implicit Flow (`response_type=token`) or Plain PKCE (`code_challenge_method=plain`):** OAuth 2.1 strictly forbids both; enforce `response_type=code` and `code_challenge_method=S256` exclusively.
3. **Syncing Raw OAuth Tokens in Plaintext Across Devices:** Never write `access_token` or `refresh_token` into unencrypted `mcp.json` or plaintext sync logs; encrypt at rest with `electron.safeStorage` (and if syncing MCP configs to KesherAI mobile, sync only the server URL and metadata or re-encrypt per device key).
4. **Hardcoding Vendor-Specific OAuth Endpoints:** Do not maintain a hardcoded list of GitHub/Linear/Notion OAuth URLs; rely on standard RFC 9728 + RFC 8414 discovery so *any* compliant remote MCP server works out of the box.

---

## 4. Concrete Implementation Plan for KesherAI

1. **Step 1: Implement `McpOAuthDiscoveryService` (`Electron Main`)**
   - Build a standards-compliant discovery resolver (or wrap `@modelcontextprotocol/sdk`'s `auth()` provider) that:
     - Parses `WWW-Authenticate` headers for `resource_metadata` and `scope`.
     - Fetches and validates JSON metadata from `/.well-known/oauth-protected-resource` (RFC 9728) and `/.well-known/oauth-authorization-server` (RFC 8414), enforcing `https://` (allowing `http://localhost` only for local dev servers).
     - Validates that the returned `resource` matches the configured MCP server canonical URI (RFC 8707 audience protection).

2. **Step 2: Implement Dynamic Client Registration & Client Metadata Cache**
   - Support three registration modes in priority order:
     1. Explicit `clientId` (and optional `clientSecret`) from KesherAI's MCP server config.
     2. **CIMD** (hosting a static `client-metadata.json` document on KesherAI's public GitHub Pages / project domain) if `client_id_metadata_document_supported` is advertised by the Authorization Server.
     3. **RFC 7591 Dynamic Client Registration** (`POST registration_endpoint` with `client_name: "KesherAI Desktop"`, loopback `redirect_uris`, `grant_types: ["authorization_code", "refresh_token"]`, `token_endpoint_auth_method: "none"`).
   - Cache the registered `client_id` per `(mcpServerUrl, issuer)` pair in SQLite so DCR only runs once per server.

3. **Step 3: Build `LoopbackOAuthFlowManager` with PKCE `S256`**
   - When `startAuthFlow(serverId, requiredScopes)` is triggered:
     1. Generate cryptographically random `code_verifier` (64 bytes base64url), `code_challenge = BASE64URL(SHA256(code_verifier))`, and 32-byte `state` nonce.
     2. Spin up a temporary `node:http` server bound strictly to loopback `127.0.0.1` on an ephemeral port (`0`), with a **5-minute auto-shutdown timeout**.
     3. Open `authorization_endpoint` with `response_type=code`, `client_id`, `redirect_uri`, `code_challenge`, `code_challenge_method=S256`, `state`, `scope`, and `resource=<mcpServerUrl>`.
     4. On `/callback`, verify `state` equality in constant time, exchange `code` + `code_verifier` + `resource` at `token_endpoint`, render a clean *"Authentication complete — you can close this tab"* HTML page, and shut down the loopback listener immediately.

4. **Step 4: Build Encrypted Token Vault & Single-Flight Refresh Middleware**
   - Store `{ serverId, issuer, resource, scopes, encryptedAccessToken, encryptedRefreshToken, expiresAt }` in SQLite, encrypting token strings via `electron.safeStorage.encryptString()`.
   - Wrap every outbound MCP HTTP request in an `authorizedFetch` interceptor:
     - If `Date.now() >= expiresAt - 30_000`, acquire `refreshLocks.get(serverId)` and execute a single `grant_type=refresh_token` request (including `resource`), persisting the rotated `refresh_token` atomically before releasing the lock.
     - If the server still responds `401` or `403` with `WWW-Authenticate: Bearer error="insufficient_scope", scope="..."`, emit an `mcp:auth-required` IPC event to the Renderer with the escalated scope list.

5. **Step 5: Build the Sign-In Card UI (`Electron Renderer` — Chat & Settings)**
   - Create `<McpSignInCard server={...} scopes={...} status={...} />`:
     - **States:** `needs_auth` | `awaiting_browser` (with spinner, elapsed timer, and *"Copy link manually"* button) | `connected` (shows granted scopes, expiry/refresh health, and `Sign Out` button) | `error` (shows OAuth `error_description` + `Retry`).
     - **Chat Integration:** When an agent tool call hits `mcp:auth-required`, render `<McpSignInCard>` directly inside the assistant's tool-call block; upon `connected`, automatically re-dispatch the blocked `tools/call` without user re-prompting.

---

## 5. Recommended Languages & Runtimes by Component

- **MCP OAuth 2.1 Protocol Engine, Discovery & Loopback Server:** **TypeScript (Node.js in Electron Main)** leveraging `@modelcontextprotocol/sdk` (`OAuthClientProvider`), `node:crypto` (`randomBytes`, `createHash('sha256')`, `timingSafeEqual`), and `node:http` (loopback listener on port `0`). Keeps all OAuth secrets and PKCE verifiers isolated in the Main process rather than the web Renderer.
- **Credential Encryption & Metadata Persistence:** **Electron `safeStorage` + SQLite (`better-sqlite3`)** in Main process. Uses native OS keychains (macOS Keychain, Windows DPAPI, Linux libsecret) with zero native build friction.
- **Sign-In Card & Server Management UI:** **TypeScript + React (Electron Renderer)** communicating with Main via typed IPC (`ipcRenderer.invoke('mcp:oauth:start', serverId)` and event subscriptions `mcp:oauth:state-changed`).

---

## 6. Sources

1. **Model Context Protocol Specification — Authorization (OAuth 2.1, RFC 9728, RFC 8414, PKCE):** https://modelcontextprotocol.io/specification/2025-03-26/basic/authorization
2. **Model Context Protocol Official TypeScript SDK (`modelcontextprotocol/typescript-sdk`):** https://github.com/modelcontextprotocol/typescript-sdk
3. **Anthropic Support — Getting Started with Custom Connectors Using Remote MCP (Claude Desktop):** https://support.anthropic.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp
4. **Cursor Documentation — Model Context Protocol (MCP) & OAuth Setup:** https://docs.cursor.com/context/model-context-protocol
5. **Visual Studio Code Documentation — Use MCP Servers in VS Code (Authentication & Scopes):** https://code.visualstudio.com/docs/copilot/chat/mcp-servers
6. **Visual Studio Code Open-Source Repository (`microsoft/vscode`):** https://github.com/microsoft/vscode
7. **LM Studio Documentation — MCP / Remote Tool Integration:** https://lmstudio.ai/docs/app/plugins/mcp
8. **IETF RFC 9728 — OAuth 2.0 Protected Resource Metadata:** https://www.rfc-editor.org/rfc/rfc9728.html
9. **IETF RFC 8414 — OAuth 2.0 Authorization Server Metadata:** https://www.rfc-editor.org/rfc/rfc8414.html
10. **IETF RFC 7591 — OAuth 2.0 Dynamic Client Registration Protocol:** https://www.rfc-editor.org/rfc/rfc7591.html
11. **IETF RFC 7636 — Proof Key for Code Exchange by OAuth Public Clients (PKCE):** https://www.rfc-editor.org/rfc/rfc7636.html
12. **IETF RFC 8707 — Resource Indicators for OAuth 2.0:** https://www.rfc-editor.org/rfc/rfc8707.html
13. **IETF RFC 8252 — OAuth 2.0 for Native Apps (Loopback Redirection Best Practices):** https://www.rfc-editor.org/rfc/rfc8252.html
14. **IETF OAuth 2.1 Authorization Framework Draft (`draft-ietf-oauth-v2-1`):** https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1
15. **Electron Documentation — `safeStorage` OS Keychain Encryption API:** https://www.electronjs.org/docs/latest/api/safe-storage
16. **Electron Documentation — `shell.openExternal` API:** https://www.electronjs.org/docs/latest/api/shell

Tasks:
- [M] Implement `McpOAuthDiscoveryService` in Electron Main supporting RFC 9728 Protected Resource Metadata, RFC 8414 AS Metadata, RFC 7591 Dynamic Client Registration, and Client ID Metadata Documents (CIMD).
- [M] Build `LoopbackOAuthFlowManager` with PKCE `S256`, constant-time `state` verification, RFC 8707 `resource` binding, and a 5-minute auto-expiring loopback callback server.
- [S] Implement encrypted token persistence using `electron.safeStorage` + SQLite and a per-server single-flight `refresh_token` mutex to prevent refresh-token rotation races.
- [M] Build the `<McpSignInCard>` React component for Chat and Settings with scope preview, browser launch, manual URL copy fallback, step-up scope re-auth, and automatic tool-call resumption.
- [S] Add an optional toggle in `<McpSignInCard>` to complete OAuth login inside KesherAI's built-in browser profile instead of the external OS browser when requested by the user.

## Sources

- [Model Context Protocol Specification — Authorization](https://modelcontextprotocol.io/specification/2025-03-26/basic/authorization)
- [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
- [Anthropic Support — Custom Connectors Using Remote MCP](https://support.anthropic.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)
- [Cursor Documentation — Model Context Protocol (MCP)](https://docs.cursor.com/context/model-context-protocol)
- [VS Code Documentation — Use MCP Servers in VS Code](https://code.visualstudio.com/docs/copilot/chat/mcp-servers)
- [VS Code GitHub Repository](https://github.com/microsoft/vscode)
- [LM Studio Documentation — MCP](https://lmstudio.ai/docs/app/plugins/mcp)
- [IETF RFC 9728 — OAuth 2.0 Protected Resource Metadata](https://www.rfc-editor.org/rfc/rfc9728.html)
- [IETF RFC 8414 — OAuth 2.0 Authorization Server Metadata](https://www.rfc-editor.org/rfc/rfc8414.html)
- [IETF RFC 7591 — OAuth 2.0 Dynamic Client Registration](https://www.rfc-editor.org/rfc/rfc7591.html)
- [IETF RFC 7636 — PKCE for OAuth Public Clients](https://www.rfc-editor.org/rfc/rfc7636.html)
- [IETF RFC 8707 — Resource Indicators for OAuth 2.0](https://www.rfc-editor.org/rfc/rfc8707.html)
- [IETF RFC 8252 — OAuth 2.0 for Native Apps](https://www.rfc-editor.org/rfc/rfc8252.html)
- [IETF OAuth 2.1 Draft Specification](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1)
- [Electron Documentation — safeStorage API](https://www.electronjs.org/docs/latest/api/safe-storage)
- [Electron Documentation — shell API](https://www.electronjs.org/docs/latest/api/shell)

## Tasks

- M: Implement `McpOAuthDiscoveryService` in Electron Main supporting RFC 9728 Protected Resource Metadata, RFC 8414 AS Metadata, RFC 7591 Dynamic Client Registration, and Client ID Metadata Documents (CIMD). (done when: Discovery service resolves Protected Resource Metadata, Authorization Server Metadata, and registers/caches a `client_id` via DCR, CIMD, or static config against a test OAuth 2.1 MCP server.)
- M: Build `LoopbackOAuthFlowManager` with PKCE `S256`, constant-time `state` verification, RFC 8707 `resource` binding, and a 5-minute auto-expiring loopback callback server. (done when: Loopback flow completes end-to-end PKCE `S256` authorization, rejects mismatched `state` values, binds `resource`, and closes the local port after callback or 5-minute timeout.)
- S: Implement encrypted token persistence using `electron.safeStorage` + SQLite and a per-server single-flight `refresh_token` mutex to prevent refresh-token rotation races. (done when: Tokens are encrypted via `safeStorage` in SQLite, and 5 concurrent expired-token MCP requests trigger only 1 `refresh_token` network call.)
- M: Build the `<McpSignInCard>` React component for Chat and Settings with scope preview, browser launch, manual URL copy fallback, step-up scope re-auth, and automatic tool-call resumption. (done when: Unauthenticated or `insufficient_scope` MCP tool calls render `<McpSignInCard>`, complete browser sign-in, and automatically resume the blocked tool call.)
- S: Add an optional toggle in `<McpSignInCard>` to complete OAuth login inside KesherAI's built-in browser profile instead of the external OS browser when requested by the user. (done when: Selecting the built-in browser option opens the OAuth URL in KesherAI's embedded browser profile and completes the loopback callback cleanly.)

## Language and weight

- **MCP OAuth 2.1 Client & Discovery State Machine (TypeScript in Electron Main):** Uses `@modelcontextprotocol/sdk` (`OAuthClientProvider` / `auth()`), native Node `node:crypto` for PKCE (`S256`) and `state` nonces, and `node:http` ephemeral loopback server (`localhost` port `0`) or custom URI scheme (`kesherai://oauth/callback`). Memory footprint: <5 MB; discovery + token exchange latency: <300 ms (network-bound). Measure first-connect discovery latency and refresh mutex contention first.
- **OS Keychain Secret Store (Electron `safeStorage` + SQLite metadata):** Encrypts `access_token`, `refresh_token`, and dynamic `client_secret` via Electron's native `safeStorage.encryptString()` (DPAPI on Windows, Keychain on macOS, Secret Service/KWallet on Linux), storing ciphertext blobs in SQLite alongside `expires_at` and `resource` URI. Zero extra native C++ dependencies (`keytar` is deprecated); <1 ms encrypt/decrypt latency.
- **Sign-In Card & Browser Handoff UI (React / TypeScript in Electron Renderer):** Renders an inline status card (`Disconnected` -> `Sign in to <Server>` -> `Waiting for browser...` -> `Connected as <user>`) with a manual fallback URL copy button and scope breakdown, launching the system default browser via `shell.openExternal()` (or KesherAI's built-in browser profile when explicitly selected by the user). Measure sign-in completion rate and abandoned-callback cleanup first.
