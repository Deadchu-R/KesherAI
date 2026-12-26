/** Golden fixtures of guests.ts and guest-scenes.ts for port/guests.rs (K45). Made up. */
import { guestFileTools, guestName, guestOf, guestSecret, GuestWatch, reservedGuestName } from "../../../packages/core/src/guests.js";
import { guestPathPrivate } from "../../../packages/core/src/guest-scenes.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const name of ["", "Dana", "  Dana \t  Cohen  ", "a\nb", "<b>O'Neil</b>_-.", "רועי 😀", "x".repeat(60), "Owner", "the OWNER", "Kesher AI", "keſher", "the kesher", "AI", "me", "Mel", "systems", "the admin", "הבעלים", "בעלים", "the בעלים", "קשר ai", "אתה", " you "])
  add("name", { name }, [guestName(name), reservedGuestName(name)]);
for (const scope of ["", "project:abc-1:read", "project:a:edit", "project:a:own", "project::read", "project:a b:read", "project:a:b:read", "owner", `project:${"p".repeat(81)}:read`]) add("scope", { scope }, guestOf(scope));
const paths = [
  "", "a.txt", ".env", "x/.ENV.local", ".env.a.b", ".env.", ".envrc", "a.env", "k.pem", "d/K.KEY", "a.keystore", "a.keys", "id_rsa", "id_ed25519.pub", "id_rsa.bak", "my_id_rsa", ".npmrc", "credentials", "Credentials.JSON", "credentials.yml",
  "secret.json", "secrets.prod.yaml", "secrets.yml", "secret.toml", "secrets.env", "secrets.a.b.json", "secretsauce.json", "secret..json", ".git", ".git/config", "a/.ssh/x", ".gitignore", "a\\.git\\y", "res://scenes/a.tscn", "res://../x", "a\\..\\b", "Assets/x.unity", "..", "pem", ".pem", ".env ", ".env::$DATA", "game/server.pem::$DATA", ".git./config", "a.pem. .", "x:y/z", "./a/../b",
  ".git-credentials", "a/.dockercfg", ".credentials.json", ".credentials", "_netrc", ".claude.json", "mcp-auth.json", "mcp.json", ".MCP.json", "google-client.json", "watch-tokens.json", "free-cloud.json", "hub-secret.txt", "server-key.sealed", "server-key.sealed.old", "d/Login Data", "cookies", "cookies.sqlite", "cookies.txt", "logins.json", "key4.db", "Local State", "Web Data", "k.ppk", "prod.env",
  ".gnupg/x", "a/.aws/config", ".azure", ".kube/config", ".docker/config.json", ".password-store/a", ".mozilla/x", ".thunderbird/x", ".config/gh/hosts.yml", "a/.config/app.json", "src/cookies.ts", "docs/mcp.md",
];
for (const path of paths) add("secret", { path }, [guestSecret(path), guestPathPrivate(path)]);
const output = [".env", "src/a.ts:12: const x", "  k.pem  ", "cfg/secrets.json:3-", "a.ts:x:.env", "notes: .env is here", ".git/config:1:url", "b.key:12", ".npmrc  (12 bytes)", "src/a.ts  (3 bytes)", ""].join("\n");
const [tool] = guestFileTools([{ spec: { name: "search" }, run: async () => output }]);
add("clean", { output }, await tool!.run({}, undefined as never));

const now = Date.parse("2026-12-25T10:00:00.000Z");
const day = 86_400_000;
const invite = (id: string, ago: number, extra = {}) => ({ id, hash: "h", projectId: "p", role: "read", createdAt: new Date(now - ago).toISOString(), expiresAt: new Date(now - ago).toISOString(), ...extra });
for (const list of [[], [invite("a", 0), invite("b", 8 * day), invite("c", 30 * day, { usedAt: "2026-11-01T00:00:00.000Z", usedBy: "Dana \"x\"\n" }), invite("d", 6 * day, { email: "a@b.co", extra: { deep: [1, [], {}] } })]])
  add("file", { list, now }, JSON.stringify(list.filter((i: { expiresAt: string; usedAt?: string }) => Date.parse(i.expiresAt) > now - 7 * day || i.usedAt), null, 1));

type Request = { guest: string; address: string; status: number; now: number; night: boolean; counted: boolean; hour: number };
const at = (guest: string, address: string, status: number, t: number, night = false, counted = true): Request => ({ guest, address, status, now: t, night, counted, hour: new Date(t).getHours() });
const requests = [
  at("g", "a", 200, now), at("g", "a", 403, now + 1), at("g", "b", 403, now + 2), at("g", "c", 200, now + 3), at("h", "z", 403, now + 3),
  ...Array.from({ length: 125 }, (_, i) => at("g", "a", 200, now + 100 + i)), at("g", "a", 200, now + 700_000, false, false), at("g", "d", 403, now + 700_000),
  ...[0, 3, 7, 12, 23].map((h) => at("n", "a", 200, new Date(2026, 11, 25, h, 30).getTime(), true)), at("n", "a", 200, new Date(2026, 11, 26, 1, 0).getTime(), false),
];
const watch = new GuestWatch();
add("watch", { requests }, requests.map((r) => watch.see(r.guest, r.address, r.status, r.now, r.night, r.counted)));
writeGolden("guests", cases);
