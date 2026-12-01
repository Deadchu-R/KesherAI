# GitHub sign-in from a desktop app's own browser

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said Schedule this task: run it once tonight at 23:45 (Israel time). Title the chat exactly as the next l…

Schedule this task: run it once tonight at 23:45 (Israel time). Title the chat exactly as the next line.

KesherAI research: GitHub sign-in from a desktop app's own browser

GitHub OAuth device flow vs web flow with a loopback redirect for an Electron desktop app that runs git push and PRs: scopes, token lifetime and refresh (GitHub App user tokens vs OAuth apps), revoking on sign-out, how VS Code, GitHub Desktop, GitKraken and Cursor do it, storing the token safely.

Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React; Windows/macOS/Linux; a phone app connected to the PC). PC: RTX 3090 24 GB, Ryzen 9 9950X3D, 96 GB RAM; local models via llama.cpp.

Output: 1) a short report with sources (links); 2) "Language and weight": for each part, the language/runtime that runs fastest and lightest, and what to measure first; 3) concrete tasks, each "S/M/L — task — how to check it is done".

Gemini said

I've scheduled your research on KesherAI research: GitHub sign-in from a desktop app's own browser for tonight at 11:45 PM (Israel time).

Since this one is happening soon, it might take a little extra time to get everything ready, so it may be delivered slightly after 11:45 PM.

I'll send you a notification in the mobile app at your scheduled time. You can view or edit your scheduled actions at any time in the left side navigation bar under "Scheduled".

KesherAI research: GitHub sign-in from a desktop app's own browser
Completed

You said


Gemini said
KesherAI research: GitHub sign-in from a desktop app's own browser
ran on 29 November at 23:44
1. Research Report: GitHub Authentication for KesherAI

For an open-source, local-first Electron app without a cloud backend (KesherAI), never embed an OAuth flow inside an Electron BrowserWindow/webview (users lose passkey/password-manager autofill and risk phishing/session isolation bugs) and never embed a client_secret in the distributed binary (since Electron apps are public clients).

A. App Type & Scopes: GitHub App (User-to-Server) vs. OAuth App

Recommendation: Register a GitHub App with User-to-Server authentication (not a legacy OAuth App).

Permissions (instead of broad OAuth scopes): OAuth Apps require the coarse repo scope, granting full read/write/delete access across every repository the user can access. A GitHub App uses fine-grained repository permissions configured at app registration and restricts access to user-selected repositories at install/authorization time:

Contents: Read and write (required for git push over HTTPS).

Pull requests: Read and write (required to open, update, and comment on PRs via REST/GraphQL).

Metadata: Read-only (mandatory baseline).

Token Lifetime & Refresh:

OAuth App tokens (gho_): Do not expire by default (only revoked after 1 year of inactivity or manual revocation), creating a permanent blast radius if exfiltrated.

GitHub App user-to-server tokens (ghu_): Expire after 8 hours and return a refresh token (ghr_) valid for 6 months (rotating on each refresh). Your local Node process refreshes silently before expiration without exposing a client_secret when using Device Flow or PKCE-enabled public client flows.

B. Authorization Flow: Device Flow vs. Web Flow (Loopback Redirect)
Dimension	OAuth Device Flow (POST /login/device/code)	Web Application Flow + Loopback ([http://127.0.0.1](http://127.0.0.1):<port>/callback)
Client Secret Required?	No. Designed explicitly for public clients without a backend.	Yes on GitHub's token exchange endpoint unless routed through a minimal stateless token-exchange proxy, even when PKCE (S256) is used.
UX Friction	Opens system browser to [github.com/login/device](https://github.com/login/device); user pastes/confirms an 8-character code (XXXX-XXXX), app polls /login/oauth/access_token.	One-click browser redirect straight back to local 127.0.0.1 listener; no code copy-paste.
Phone-to-PC Fit (KesherAI)	Ideal. User can approve the 8-char code on their phone while KesherAI on the PC polls locally.	Requires the browser on the same loopback interface (127.0.0.1) as the PC.
Verdict for Open-Source Local-First	Primary choice. Zero server infrastructure, zero secrets in repo/binaries, works across Windows/macOS/Linux and phone handoff.	Use only if you host a tiny stateless cloud relay solely to hold client_secret for the code + code_verifier exchange.
C. Token Storage, Git Integration, and Revocation

Safe Local Storage: Use Electron's built-in safeStorage async API (safeStorage.encryptString / decryptString in the Main process) and write the encrypted buffer to app.getPath('userData'). It delegates to Windows DPAPI, macOS Keychain, and Linux Secret Service (libsecret / kwallet) with zero native C++ build dependencies (keytar is archived/deprecated). On Linux, check safeStorage.getSelectedStorageBackend() !== 'basic_text' and warn the user if no keyring daemon is running. Never expose tokens to the React renderer or localStorage.

Feeding Credentials to git push: Do not write plaintext tokens into .git/config remote URLs. Spawn git with GIT_ASKPASS pointing to a lightweight helper that fetches the decrypted ghu_ token (refreshing it first if <5 min remain) from the KesherAI main process via local IPC/named pipe.

Revoking on Sign-Out:

Delete the encrypted token blob from userData and wipe in-memory variables.

Call GitHub's unauthenticated credential revocation endpoint (POST [https://api.github.com/credentials/revoke](https://api.github.com/credentials/revoke) with {"credentials": ["ghu_...", "ghr_..."]}), which immediately invalidates both tokens without needing a client_secret (added by GitHub in March 2026 for ghu_, ghr_, and gho_ tokens).

D. How Existing Tools Do It

VS Code (github-authentication extension): Opens the system browser using a web flow bridged via https://vscode.dev/redirect (with a loopback/protocol fallback and manual code entry fallback for headless/remote sessions) and stores sessions in VS Code's SecretStorage (backed by Electron safeStorage).

GitHub Desktop: Uses OAuth web flow with a custom URL scheme (x-github-client://oauth), stores tokens in the OS credential store (historically keytar, transitioning to Electron safeStorage and short-lived tokens), and injects credentials into bundled Git (dugite) via a custom GIT_ASKPASS Trampoline binary.

GitKraken Desktop: Opens the system browser through its auth broker (gitkraken.dev) to complete GitHub OAuth, redirects back via deep link / manual auth code fallback, stores profile credentials encrypted locally, and uses either generated SSH keys or HTTPS credential helpers for Git operations.

Cursor: Inherits VS Code's built-in github-authentication extension architecture (system browser redirect + Electron safeStorage via SecretStorage), pairing it with its own GitHub App for PR/background agent actions.

Sources

GitHub Docs — Authorizing OAuth apps (Device Flow & Loopback URLs)

GitHub Docs — Differences between GitHub Apps and OAuth apps

GitHub Docs — Generating a user access token for a GitHub App

GitHub Changelog — PKCE support for OAuth and GitHub App authentication

GitHub Docs — Revoking credentials (POST /credentials/revoke)

Electron Docs — safeStorage API

2. Language and Weight

On your hardware (Ryzen 9 9950X3D, 96 GB RAM, RTX 3090 24 GB running llama.cpp), auth and Git operations should consume negligible RAM/CPU and zero VRAM.

Component	Fastest & Lightest Runtime	Why	What to Measure First
Device Flow Poller & Token Refresher	Node.js (Electron Main Process) using built-in fetch + node:crypto	Zero extra dependencies (no axios/octokit bloat); runs event-driven on existing Electron V8 isolate (~0 MB incremental RSS).	Token refresh round-trip latency (POST /login/oauth/access_token, target < 250 ms) and timer cleanup on sign-out.
OS Keyring Encryption	C++ (Chromium os_crypt via Electron safeStorage)	Built directly into Electron's binary; avoids shipping native Node addons (keytar/@napi-rs/keyring) or C++ toolchain rebuilds across Win/macOS/Linux.	Cold encrypt/decrypt latency (< 15 ms on Windows DPAPI; verify non-blocking async call on macOS/Linux).
GIT_ASKPASS Credential Helper	Compiled Rust or Go static binary (~1.5–3 MB, zero runtime startup) — avoid spawning a second Node/Electron process	Spawning Node/Electron per git push adds 40–120 ms + 35–60 MB RAM overhead; a native binary reads a local named pipe / Unix socket and prints the token in < 3 ms and < 4 MB RSS.	End-to-end git push auth handshake overhead (GIT_ASKPASS spawn-to-stdout time, target < 10 ms).
Git Operations & PR API Calls	System git CLI (child_process.spawn) + Node fetch against GitHub REST API	Avoids heavy native libgit2 bindings (nodegit) and multi-megabyte GraphQL/Octokit SDKs; git uses native C packfile compression across your 9950X3D cores.	Peak RSS during git push + PR creation (target < 15 MB above baseline Electron memory).
3. Concrete Tasks

S — Register the KesherAI GitHub App with fine-grained permissions and Device Flow enabled — Create a public GitHub App configured with Contents: Read & write, Pull requests: Read & write, Metadata: Read-only, expiring user tokens (8h), and Device Flow enabled; verify by running a curl -X POST [https://github.com/login/device/code](https://github.com/login/device/code) request with only client_id and receiving device_code and user_code with HTTP 200.

M — Implement Device Flow sign-in and silent token refresh in Electron Main — Build a GitHubAuthService in Node (fetch + node:crypto) that requests device_code, opens verification_uri in shell.openExternal, copies user_code to clipboard, polls until authorized, and auto-refreshes ghu_ via ghr_ 5 minutes before expiry; verify by completing sign-in on Windows/Linux/macOS and simulating an expired token timestamp to confirm automatic ghu_ rotation without user prompts.

S — Persist ghu_ and ghr_ tokens using safeStorage with Linux keyring guard — Encrypt the JSON token payload via safeStorage in the Main process and store it in userData/github-auth.enc, exposing only boolean auth status and username (never raw tokens) over contextBridge IPC; verify by inspecting disk files to confirm ciphertext and confirming window.electronAPI has no token-returning methods.

M — Build a lightweight native GIT_ASKPASS helper and local IPC pipe for git push — Write a tiny cross-platform Rust/Go CLI binary invoked via GIT_ASKPASS when KesherAI spawns git push / git fetch, querying the Main process over a user-permissioned named pipe (\\.\pipe\kesher-git-auth) or Unix domain socket (0600); verify by running git push to a private test repo without any global git-credential-manager entry configured.

S — Implement one-click Sign-Out with remote token revocation — Add a sign-out IPC handler that posts both ghu_ and ghr_ to POST [https://api.github.com/credentials/revoke](https://api.github.com/credentials/revoke), deletes github-auth.enc, and clears memory; verify that subsequent curl -H "Authorization: Bearer <old_ghu>" [https://api.github.com/user](https://api.github.com/user) returns 401 Bad credentials.

S — Expose Device Flow code to the paired KesherAI phone app — Broadcast the active user_code and verification_uri over KesherAI's existing PC-to-phone local channel so the user can tap-to-open and approve GitHub sign-in from their phone; verify by initiating GitHub sign-in on the desktop UI, approving the code on the phone, and confirming the desktop app transitions to signed-in state.
