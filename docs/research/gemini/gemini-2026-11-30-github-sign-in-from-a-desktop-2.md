# GitHub sign-in from a desktop app's own browser

Source: Gemini scheduled action, read by KesherAI on 2026-11-30.

You said
You said KesherAI research: GitHub sign-in from a desktop app's own browser GitHub OAuth device flow vs web f…

KesherAI research: GitHub sign-in from a desktop app's own browser

GitHub OAuth device flow vs web flow with a loopback redirect for an Electron desktop app that runs git push and PRs: scopes, token lifetime and refresh (GitHub App user tokens vs OAuth apps), revoking on sign-out, how VS Code, GitHub Desktop, GitKraken and Cursor do it, storing the token safely.

Context: KesherAI is an open-source, local-first AI desktop app (Electron + Node + React; Windows/macOS/Linux; a phone app connected to the PC). PC: RTX 3090 24 GB, Ryzen 9 9950X3D, 96 GB RAM; local models via llama.cpp.

Output: 1) a short report with sources (links); 2) "Language and weight": for each part, the language/runtime that runs fastest and lightest, and what to measure first; 3) concrete tasks, each "S/M/L — task — how to check it is done".

Gemini said
1) Architecture & Security Report

For an open-source, local-first Electron app like KesherAI, the optimal design pairs GitHub App user-to-server authorization (ghu_) with the OAuth Device Flow (using loopback redirect as an optional UX accelerator, never inside an embedded Electron BrowserWindow).   
GitHub Docs

Device Flow vs. Loopback Redirect (and Why Never an Embedded Browser)

Never use an embedded Electron BrowserWindow (webView): Users cannot access existing system browser sessions, hardware passkeys/WebAuthn, or 1Password/Bitwarden extensions, and entering GitHub credentials inside a third-party app's webview trains users into phishing-vulnerable habits. Always open the system browser via shell.openExternal().

Device Flow (POST /login/device/code -> poll POST /login/oauth/access_token): Best fit for open-source desktop apps. It requires zero client_secret in the distributed binary, needs no local HTTP port binding (avoiding Windows Firewall prompts and port collisions), and works seamlessly if the user authorizes on their paired phone instead of the PC. Trade-off: the user must copy/paste or confirm an 8-character code at [github.com/login/device](https://github.com/login/device) (default 15-minute expiry, 5-second minimum polling interval).

Web Flow with Loopback Redirect ([http://127.0.0.1](http://127.0.0.1):{ephemeral_port}/callback): Offers smoother one-click redirect UX in the system browser. However, GitHub's token exchange endpoint (POST /login/oauth/access_token) still requires client_secret even when PKCE is sent—meaning an open-source desktop app without a backend proxy must either ship client_secret in source/binaries (as GitHub CLI and VS Code historically did, allowing anyone to impersonate the app's OAuth client) or run a tiny stateless Cloudflare Worker/proxy just to inject client_secret. Note that GitHub requires the loopback literal 127.0.0.1 (not localhost) and matches any ephemeral port when [http://127.0.0.1/callback](http://127.0.0.1/callback) is registered.

GitHub App User Tokens vs. OAuth Apps (Scopes, Lifetime & Refresh)
Dimension	GitHub App (User-to-Server Token)	OAuth App
Token Prefix	ghu_ (access) + ghr_ (refresh)	gho_ (plus optional ghr_ since Aug 2026 opt-in)
Permissions / Scopes	Fine-grained permissions configured on the app (Contents: Read & write for git push, Pull requests: Read & write for PRs, Metadata: Read-only). Users can also restrict access to selected repositories only during installation.	Coarse scopes (repo grants full read/write/delete across all public and private repositories the user can touch).
Lifetime & Refresh	8-hour access token + 6-month refresh token (enabled by default for new apps). Refreshing rotates both tokens.	Non-expiring by default; can opt into 8-hour access / 6-month refresh tokens in app settings.
Git Operations	Authenticate over HTTPS (https://x-access-token:<ghu_token>@[github.com/owner/repo.git](https://github.com/owner/repo.git)) or via a custom GIT_ASKPASS helper.	Same HTTPS token auth or deploy keys via write:public_key.
Revoking on Sign-Out

Without a client_secret on the client (Device Flow): You cannot call DELETE /applications/{client_id}/token or DELETE /applications/{client_id}/grant directly from the desktop client because both endpoints require HTTP Basic Auth with client_id:client_secret.

Recommended sign-out flow:

Delete the local tokens from OS secure storage and clear the Git credential helper cache.

Call GitHub's unauthenticated credential revocation endpoint (POST [https://api.github.com/credentials/revoke](https://api.github.com/credentials/revoke) with {"credentials": ["<ghu_token>", "<ghr_token>"]} and no Authorization header), which GitHub expanded in March 2026 to support gho_, ghu_, and ghr_ tokens.

Optionally offer a "Revoke App Access on GitHub" link pointing directly to https://github.com/settings/connections/applications/{client_id}.

How Desktop Clients Do It & Safe Token Storage

VS Code & Cursor: Use Electron's built-in safeStorage API (safeStorage.encryptString() / decryptString()) in the main process to encrypt tokens at rest using OS-native primitives—Windows DPAPI (CryptProtectData), macOS Keychain, and Linux libsecret / KWallet—persisting only the encrypted ciphertext blob on disk. VS Code supports loopback redirect in desktop builds (shipping its public client secret) and automatically falls back to the Device Flow in remote/SSH/Codespaces environments where loopback cannot reach the local browser.

GitHub Desktop & GitKraken: Open the system browser (shell.openExternal) using OAuth web flow with custom protocol (x-github-client:// / gitkraken://) or loopback callback, and store tokens in the OS credential vault (historically keytar, now superseded in modern Electron by native safeStorage so no native C++ node-gyp addon needs rebuilding across Electron ABI bumps).

Git CLI integration without leaking tokens on disk: Never write the ghu_ token into .git/config remote URLs. Instead, pass a tiny GIT_ASKPASS script/binary via env when spawning git push / git fetch that reads the decrypted token over a local named pipe / Unix domain socket (or ephemeral one-time env var) from the Electron main process.

Sources

GitHub Docs — Authorizing OAuth apps (Device flow & Loopback URLs)   
GitHub Docs

GitHub Docs — Differences between GitHub Apps and OAuth apps   
GitHub Docs

GitHub Docs — Generating a user access token for a GitHub App

GitHub Docs — REST API endpoints for OAuth authorizations

GitHub Docs — Token expiration and revocation   
GitHub Docs

GitHub Changelog — Multiple redirect URIs and token refresh for OAuth apps   
The GitHub Blog

2) Language and Weight

On your hardware (Ryzen 9 9950X3D, 96 GB RAM, RTX 3090 running llama.cpp), auth overhead is negligible compared to model inference, but keeping the auth and Git credential path out of extra runtime processes prevents cold-start latency and RAM bloat on lower-spec user machines.

Component	Fastest & Lightest Language / Runtime	Why It Wins	What to Measure First
OAuth Device Flow & Token Refresh	TypeScript / Node.js (inside existing Electron main process using built-in fetch)	Zero extra binary, zero IPC hops, ~0 MB incremental RSS since Electron main is already running.	Round-trip latency of POST /login/device/code + token refresh under cold DNS (target < 250 ms).
Loopback Callback Server (if used)	Node.js node:http (ephemeral server bound to 127.0.0.1:0)	Starts in < 1 ms, binds an OS-assigned free port, closes immediately after receiving ?code=.	Server bind-to-close lifetime (target < 50 ms active socket time) and port conflict rate (must be 0% with port 0).
OS Keychain Encryption	C++ / OS Native via Electron safeStorage	Calls Windows DPAPI / macOS Security.framework / Linux libsecret directly in-process without spawning security or secret-tool CLIs.	safeStorage.isEncryptionAvailable() status on Linux (detecting headless/unlocked keyring fallback) and encrypt/decrypt call time (< 2 ms).
GIT_ASKPASS Credential Helper	Compiled Rust or Go tiny static binary (or compiled C helper, < 1 MB)	When git push runs, Git spawns GIT_ASKPASS twice (once for username, once for password). Spawning a second Node/Electron process takes 40–120 ms and ~35 MB RAM per invocation; a native binary exits in < 2 ms and ~1 MB RSS.	Wall-clock time added to git push from GIT_ASKPASS spawn to token receipt over IPC/named pipe (target < 5 ms total).
Git Push & PR API Calls	System git CLI (child_process.spawn) + Node fetch for GitHub REST/GraphQL	System git uses native C packfile compression and HTTP/2; Node fetch handles JSON PR creation with zero native dependencies like nodegit (which adds ~40 MB and fragile builds).	git push throughput and memory overhead vs. nodegit/isomorphic-git, plus GitHub X-RateLimit-Remaining consumption per PR workflow.
3) Concrete Implementation Tasks

S — Register a GitHub App with minimal permissions and Device Flow enabled — Create the KesherAI GitHub App with Contents: Read & write, Pull requests: Read & write, Metadata: Read-only, enable Device Flow, and keep token expiration enabled (8h access / 6m refresh).

How to check it is done: curl -X POST [https://github.com/login/device/code](https://github.com/login/device/code) -H "Accept: application/json" -d "client_id=<CLIENT_ID>" returns HTTP 200 with device_code, user_code, and verification_uri without needing a client_secret.

M — Implement Device Flow sign-in & automatic ghr_ token refresh in Electron Main — Build an auth manager in the Electron main process that requests the device code, opens [https://github.com/login/device](https://github.com/login/device) via shell.openExternal(), polls /login/oauth/access_token respecting interval and slow_down, validates the user via GET /user, and silently refreshes ghu_ tokens 5 minutes before expiration (with single-flight mutex locking so concurrent API calls never race on refresh token rotation).

How to check it is done: Completing sign-in in the external browser resolves the IPC promise in Electron with the authenticated GitHub login; forcing an expired ghu_ timestamp triggers one refresh request and updates both ghu_ and ghr_ tokens without user prompts.

S — Encrypt tokens at rest with safeStorage and add Linux fallback detection — Store serialized { accessToken, refreshToken, expiresAt, login } encrypted via safeStorage.encryptString() in app.getPath('userData')/auth.bin, never exposing raw tokens to the React renderer over IPC.

How to check it is done: Inspecting auth.bin on disk shows unreadable encrypted bytes; grep -rn "ghu_\|ghr_" ~/.config/KesherAI (and AppData/Application Support) returns zero matches, and renderer DevTools cannot read the token via window or IPC.

M — Build a native GIT_ASKPASS helper + local IPC pipe for git push — Write a small Rust/Go/C kesher-askpass binary that connects to a per-session local named pipe (\\.\pipe\kesher-git-<nonce>) / Unix domain socket (0600 permissions) authenticated by a one-time env token, and configure git child processes with GIT_ASKPASS and GIT_TERMINAL_PROMPT=0.

How to check it is done: Running git push to a private test repository succeeds without interactive prompts, git remote -v shows a clean [https://github.com/owner/repo.git](https://github.com/owner/repo.git) URL with no embedded token, and invoking kesher-askpass outside the parent git process fails with exit code 1.

S — Implement clean sign-out with POST /credentials/revoke and local wipe — On sign-out, send {"credentials": [accessToken, refreshToken]} unauthenticated to [https://api.github.com/credentials/revoke](https://api.github.com/credentials/revoke), delete auth.bin, clear in-memory token buffers, and reset UI auth state.

How to check it is done: POST /credentials/revoke returns HTTP 202, subsequent GET [https://api.github.com/user](https://api.github.com/user) using the old ghu_ token returns 401 Bad credentials, and auth.bin is removed from disk.

M — Add paired-phone handoff for Device Flow authorization (optional UX enhancement) — Push { user_code, verification_uri } over KesherAI's existing PC-to-phone local channel when the user initiates GitHub sign-in so they can tap and approve on their phone if already signed into GitHub Mobile/browser there.

How to check it is done: Triggering GitHub sign-in on desktop displays the 8-character code on the paired phone app, approving on the phone completes polling on the PC, and subsequent git push / PR creation works on desktop.
