// Sign in with Google and Microsoft (AUTH-24 to AUTH-30) at the route layer, against a fake provider: a spy on the
// platform fetch that serves both token endpoints, checks the PKCE verifier like a real one, and returns the claims the
// case sets. Project `graph` (COOKIE_KEY is set there); each call carries the provider settings as vars.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueCode } from "../src/worker/auth/codes.ts";
import { dbOf } from "../src/worker/auth/db.ts";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { Sessions } from "../src/worker/auth/sessions.ts";
import { takeSnapshot } from "../src/worker/library/export.ts";
import { libDbOf } from "../src/worker/library/store.ts";
import { api, call, cookie, d1, freshIp, member, request, session, setLaunchMode } from "./harness.ts";

const PEPPER = "o".repeat(40);
const GOOGLE = { OIDC_GOOGLE_CLIENT_ID: "google-client-id", OIDC_GOOGLE_CLIENT_SECRET: "google-client-secret" };
const MICROSOFT = { OIDC_MICROSOFT_CLIENT_ID: "microsoft-client-id", OIDC_MICROSOFT_CLIENT_SECRET: "microsoft-secret" };
const TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
const SETTINGS = { CODE_PEPPER: PEPPER, TURNSTILE_SECRET_KEY, ...GOOGLE, ...MICROSOFT };
const WORK = "11111111-2222-3333-4444-555555555555";
const PERSONAL = "9188040d-6c67-4b5b-b112-36a304b66dad";
const [SID, FLOW, WAITING] = ["__Host-bloop_sid", "__Host-bloop_oidc", "__Host-bloop_oidc_link"];
const MS = (tid: string) => `https://login.microsoftonline.com/${tid}/v2.0`;

type Provider = "google" | "microsoft";
type Claims = Record<string, unknown>;

/** What the fake provider answers next. */
const idp = { nonce: "", challenge: "", claims: {} as Claims };

const defaults = (provider: Provider): Claims =>
  provider === "google"
    ? { iss: "https://accounts.google.com", aud: "google-client-id", sub: "g-sub-1", email_verified: true }
    : { iss: MS(WORK), aud: "microsoft-client-id", sub: "m-sub-1", tid: WORK };

const url64 = (text: string) => btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const sha = async (v: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)));

beforeEach(async () => {
  clearDevMailbox();
  await d1("DELETE FROM oidc_identity");
  await setLaunchMode("open");
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, hostname: "localhost", action: "signin" });
    }
    const google = url.startsWith("https://oauth2.googleapis.com/");
    if (!google && !url.startsWith("https://login.microsoftonline.com/")) return real(input, init);
    const verifier = new URLSearchParams(String(init?.body ?? "")).get("code_verifier") ?? "";
    const challenge = url64(String.fromCharCode(...(await sha(verifier))));
    if (challenge !== idp.challenge) return Response.json({ error: "invalid_grant" }, { status: 400 });
    const [iat, who] = [Math.floor(Date.now() / 1000), defaults(google ? "google" : "microsoft")];
    const claims = { ...who, nonce: idp.nonce, iat, exp: iat + 3600, ...idp.claims };
    const id_token = `${url64('{"alg":"RS256"}')}.${url64(JSON.stringify(claims))}.c2ln`;
    return Response.json({ token_type: "Bearer", access_token: "at", id_token });
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')");
});

const addr = () => `o-${crypto.randomUUID().slice(0, 8)}@example.test`;
const count = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0]?.n as number;
const identities = () => count("SELECT count(*) AS n FROM oidc_identity");
const users = (email: string) => count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", email);
const codeOf = (email: string) => /\b(\d{6})\b/.exec(readDevMailbox(email).at(-1)?.text ?? "")?.[1] ?? "";
const header = (o: Record<string, string | undefined>) =>
  Object.entries(o)
    .flatMap(([k, v]) => (v === undefined ? [] : [`${k}=${v}`]))
    .join("; ");
const jar = (res: Response): Record<string, string> =>
  Object.fromEntries(res.headers.getSetCookie().map((c) => (c.split(";")[0] as string).split(/=(.*)/s).slice(0, 2)));
const post = <T = { code?: string }>(path: string, body: unknown, o: Record<string, unknown> = {}) =>
  api<T>(path, { body, vars: SETTINGS, ip: freshIp(), ...o });

/** The authorize redirect and the sealed cookie that holds its state. `link` starts it from a session. */
async function start(provider: Provider, link?: { sid: string }, next = "/settings") {
  const path = link
    ? `/api/me/connections/${provider}/start`
    : `/auth/${provider}/start?next=${encodeURIComponent(next)}`;
  const res = await call(request(path, link ? { body: {}, ...cookie(link.sid) } : {}), SETTINGS);
  const body = res.headers.has("Location") ? {} : ((await res.clone().json()) as { url?: string; code?: string });
  const where = res.headers.get("Location") ?? body.url ?? "http://none.test/";
  return { url: new URL(where), flow: jar(res)[FLOW], code: body.code };
}

type Over = { state?: string; flow?: string; sid?: string | undefined; as?: Provider };
/** The provider's redirect back, with the claims it vouches for. `over` replaces what the browser sends. */
async function finish(provider: Provider, began: Awaited<ReturnType<typeof start>>, claims: Claims, over: Over = {}) {
  idp.nonce = began.url.searchParams.get("nonce") as string;
  idp.challenge = began.url.searchParams.get("code_challenge") as string;
  idp.claims = claims;
  const state = over.state ?? began.url.searchParams.get("state");
  const headers = { Cookie: header({ [FLOW]: over.flow ?? began.flow, [SID]: over.sid }) };
  const res = await call(request(`/auth/${over.as ?? provider}/callback?code=c&state=${state}`, { headers }), SETTINGS);
  return { jar: jar(res), location: res.headers.get("Location") ?? "" };
}
type Done = Awaited<ReturnType<typeof finish>>;

const signIn = async (provider: Provider, claims: Claims) => finish(provider, await start(provider), claims);
const onCodeStep = (done: Done) =>
  /^\/signin\?next=%2F[^#]*#oidc=(google|microsoft)(&codes=wait)?$/.test(done.location);
const verify = (done: Done, code: string) => {
  const headers = { Cookie: header({ [WAITING]: done.jar[WAITING] }) };
  return post<{ signedIn?: boolean; next?: string; code?: string }>("/api/auth/oidc/verify", { code }, { headers });
};
const LINK = `INSERT INTO oidc_identity (id, provider, issuer, subject, user_id, created_at)
  VALUES (?, 'google', 'https://accounts.google.com', 'g-sub-1', ?, 1)`;
const linkedMember = async (columns: Record<string, number> = {}) => {
  const m = await member(addr(), columns);
  await d1(LINK, crypto.randomUUID().replaceAll("-", "").slice(0, 22), m.id);
  return m;
};
const INVITE =
  "INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at) VALUES (?, ?, ?, ?, 1, ?)";
const invite = (email: string) => d1(INVITE, crypto.randomUUID(), crypto.randomUUID(), email, email, Date.now() + 1e9);
const mine = (sid: string, vars: Record<string, string> = SETTINGS) =>
  api<{ connections: { id: string }[]; available: string[] }>("/api/me/connections", { ...cookie(sid), vars });
const unlink = (id: string, sid: string) =>
  api<{ code?: string }>(`/api/me/connections/${id}`, { method: "DELETE", body: {}, ...cookie(sid), vars: SETTINGS });

it("AUTH-30 with no client the config says so as booleans, the routes are unknown paths and nothing is available", async () => {
  const vars = { OIDC_GOOGLE_CLIENT_ID: "", OIDC_GOOGLE_CLIENT_SECRET: "", OIDC_MICROSOFT_CLIENT_ID: "" };
  const res = await api("/api/auth/config", { vars, ip: freshIp() });
  expect(res.body).toMatchObject({ providers: { google: false, microsoft: false } });
  expect((await call(request("/auth/google/start"), vars)).status).toBe(404);
  expect((await mine((await member()).sid, vars)).body.available).toEqual([]);
});

const answers: [string, Claims, Over, boolean][] = [
  ["Google's bare issuer spelling", { iss: "accounts.google.com" }, {}, true],
  ["a state that is not the sealed one", {}, { state: "forged" }, false],
  ["a cookie not sealed by this key", {}, { flow: "AAAA" }, false],
  ["another provider's callback with this cookie (mix-up)", {}, { as: "microsoft" }, false],
  ["a token for another nonce", { nonce: "other" }, {}, false],
  ["a token from a look-alike of Google's bare issuer", { iss: "accounts.google.com.evil" }, {}, false],
  ["a token for another client", { aud: "someone-else" }, {}, false],
  ["a token with no subject", { sub: "" }, {}, false],
];
it.each(answers)("AUTH-26 the provider's answer is checked: %s", async (_n, claims, over, ok) => {
  const m = await linkedMember();
  const began = await start("google");
  // The authorize request: exactly the scope, PKCE S256 and the chooser; state, nonce and the verifier ride the cookie.
  const q = Object.fromEntries(began.url.searchParams);
  expect(q).toMatchObject({ client_id: "google-client-id", scope: "openid email", code_challenge_method: "S256" });
  expect([q.prompt, q.redirect_uri]).toEqual(["select_account", "http://localhost:8787/auth/google/callback"]);
  const done = await finish("google", began, { email: m.email, ...claims }, over);
  // The page asked for rides along where the flow's own cookie still names it.
  const at = done.location.replace("?next=%2Fsettings", "");
  expect([at, Boolean(done.jar[SID])]).toEqual(ok ? ["/settings", true] : ["/signin#oidc=failed", false]);
});

const FOLDER = "Ab3_-Zz9Ab3_-Zz9Ab3_-Z";
it.each([
  [`/library?f=${FOLDER}`, `/library?f=${FOLDER}`],
  ["//evil.example", "/library"],
])("AUTH-22 the OIDC start's next %j returns to %s", async (next, expected) => {
  const m = await linkedMember();
  const done = await finish("google", await start("google", undefined, next), { email: m.email });
  expect([done.location, Boolean(done.jar[SID])]).toEqual([expected, true]);
});

it.each([
  ["google, verified", "google", {}, 1],
  ["google, email_verified false", "google", { email_verified: false }, 0],
  ["google, no email_verified claim", "google", { email_verified: undefined }, 0],
  ["microsoft work tenant, no xms_edov", "microsoft", {}, 0],
  ["microsoft work tenant, xms_edov true", "microsoft", { xms_edov: true }, 1],
  ["microsoft personal account", "microsoft", { tid: PERSONAL, iss: MS(PERSONAL) }, 1],
] as const)("AUTH-24 %s mails %s code(s) to the member and links nothing", async (_n, provider, claims, mails) => {
  const m = await member(addr());
  const done = await signIn(provider, { email: m.email, ...claims });
  expect(readDevMailbox(m.email)).toHaveLength(mails);
  expect([onCodeStep(done), done.jar[SID], await identities()]).toEqual([true, undefined, 0]);
});

it("AUTH-25 the code links once; a wrong code and another challenge's valid code do not; then the identity signs in by sub, not address", async () => {
  const m = await member(addr());
  const first = await signIn("google", { email: m.email, hd: "example.test" });
  expect((await verify(first, "000000")).body.code).toBe("code_invalid");
  const other = await issueCode(dbOf(env.DB), PEPPER, { purpose: "signin", emailNorm: m.email, known: false }, 600);
  if (other.limited) throw new Error("limited");
  expect([(await verify(first, other.code)).status, await identities()]).toEqual([400, 0]);
  const again = await signIn("google", { email: m.email, hd: "example.test" });
  const code = codeOf(m.email);
  const ok = await verify(again, code);
  expect([ok.body.signedIn, ok.body.next, (await verify(again, code)).status]).toEqual([true, "/settings", 400]);
  expect(await d1("SELECT user_id, hd FROM oidc_identity")).toEqual([{ user_id: m.id, hd: "example.test" }]);
  clearDevMailbox();
  const next = await signIn("google", { email: addr() });
  const me = await api<{ email: string }>("/api/me", cookie(next.jar[SID] as string));
  expect([next.location, me.body.email, readDevMailbox()]).toEqual(["/settings", m.email, []]);
});

it("AUTH-25 a connection needs a fresh proof, the same member's callback and a free identity; it mails a notice and can go", async () => {
  const [a, b] = [await member(addr()), await member(addr())];
  expect((await start("google", { sid: await session(a.id, 1) })).code).toBe("reauth_required");
  for (const over of [{ sid: b.sid }, { sid: undefined }]) {
    const done = await finish("google", await start("google", a), { email: a.email }, over);
    expect([done.location, await identities()]).toEqual(["/settings#connect=failed", 0]);
  }
  const done = await finish("google", await start("google", a), { email: addr() }, { sid: a.sid });
  const notice = readDevMailbox(a.email).map((x) => x.subject);
  expect([done.location, notice]).toEqual(["/settings#connect=ok", ["Google Was Connected to Your Bloop Account"]]);
  const taken = await finish("google", await start("google", b), {}, { sid: b.sid });
  expect([taken.location, await identities()]).toEqual(["/settings#connect=failed", 1]);
  const [connection] = (await mine(a.sid)).body.connections as [{ id: string }];
  expect((await unlink(connection.id, b.sid)).body.code).toBe("not_found");
  expect([(await unlink(connection.id, a.sid)).status, await identities()]).toEqual([204, 0]);
  // Nothing connected: the address still signs in by code, so no removal locks anyone out.
  const asked = await post<{ challengeId: string }>("/api/auth/code/request", { email: a.email, turnstile: "t" });
  const body = { challengeId: asked.body.challengeId, code: codeOf(a.email) };
  expect((await post("/api/auth/code/verify", body)).status).toBe(200);
});

it("AUTH-29 an email revert deletes the linked identities with the passkeys; a plain change keeps them", async () => {
  const m = await linkedMember();
  const sessions = new Sessions(dbOf(env.DB), Date.now);
  const [plain, reverted] = [addr(), addr()];
  await sessions.changeEmail({ userId: m.id, from: m.email, to: plain, keepHash: null });
  expect(await identities()).toBe(1);
  await sessions.changeEmail({ userId: m.id, from: plain, to: reverted, keepHash: null, dropPasskeys: true });
  expect(await identities()).toBe(0);
});

it.each([
  ["an address with an account", async () => (await member(addr())).email, 1],
  ["no account and no invite", async () => addr(), 0],
  ["a linked identity of a suspended member", async () => (await linkedMember({ suspended_at: 1 })).email, 0],
])("AUTH-30 %s lands on the same code step and cookies; mail only when eligible", async (_n, make, mails) => {
  const email = await make();
  const before = await users(email);
  const done = await signIn("google", { email });
  const cookies = [onCodeStep(done), Object.keys(done.jar).sort(), done.jar[SID]];
  expect(cookies).toEqual([true, [FLOW, WAITING].sort(), undefined]);
  expect(readDevMailbox(email)).toHaveLength(mails);
  if (mails === 0)
    expect([(await verify(done, "123456")).body.code, await users(email)]).toEqual(["code_invalid", before]);
});

it("AUTH-27 an open invite becomes a member by the code, accepted and linked at once; a revoke before the code leaves nothing", async () => {
  const [email, late] = [addr(), addr()];
  await Promise.all([invite(email), invite(late)]);
  const done = await signIn("microsoft", { email, xms_edov: true });
  const second = await signIn("microsoft", { email: late, sub: "m-sub-2", xms_edov: true });
  expect((await verify(done, codeOf(email))).body.signedIn).toBe(true);
  const [user] = await d1("SELECT id FROM app_user WHERE email_norm = ?", email);
  const accepted = await d1("SELECT user_id FROM invite WHERE email_norm = ? AND accepted_at IS NOT NULL", email);
  const linked = await d1("SELECT user_id FROM oidc_identity");
  expect([accepted, linked]).toEqual([[{ user_id: user?.id }], [{ user_id: user?.id }]]);
  await d1("UPDATE invite SET revoked_at = 2 WHERE email_norm = ?", late);
  expect([(await verify(second, codeOf(late))).body.code, await users(late)]).toEqual(["code_invalid", 0]);
});

const [check, newcomer] = [{ open: true, reason: "check" }, { email: "new@example.test" }];
it.each([
  ["google", "/api/admin/view", check, "reauth_required"],
  ["microsoft", "/api/admin/invites", newcomer, "reauth_required"],
  ["code", "/api/admin/invites", newcomer, undefined],
])("AUTH-28 a fresh %s session on %s answers %s: a provider never passes step-up", async (method, path, body, code) => {
  const [known] = await d1("SELECT id FROM app_user WHERE email_norm = 'admin@example.test'");
  const boss = (known?.id as string | undefined) ?? (await member("admin@example.test")).id;
  const sid = await session(boss, Date.now(), method);
  const headers = { Cookie: header({ [SID]: sid }), "Idempotency-Key": crypto.randomUUID() };
  expect((await post(path, body, { headers })).body.code).toBe(code);
});

it("AUTH-29 the export reads the accounts the member connected", async () => {
  const m = await linkedMember();
  const { connected } = await takeSnapshot(libDbOf(env.DB), m.id, [], 1, Date.now());
  expect(connected.map((c) => [c.provider, c.subject])).toEqual([["google", "g-sub-1"]]);
});

describe("a new address while sign-up is open (AUTH-31)", () => {
  const signup = (value: string) =>
    d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('signup', ?, 0)", value);
  afterEach(() => d1("DELETE FROM setting WHERE key = 'signup'"));

  it("is mailed a code that makes the member and links the identity; with sign-up off nothing is mailed", async () => {
    const email = addr();
    await signup("off");
    const shut = await signIn("google", { email, sub: "g-new-1" });
    expect([onCodeStep(shut), readDevMailbox(email).length]).toEqual([true, 0]);
    await signup("on");
    const step = await signIn("google", { email, sub: "g-new-1" });
    expect([onCodeStep(step), await users(email)]).toEqual([true, 0]);
    // Break: an outage after the code was right uses it up.
    await d1("CREATE TRIGGER down BEFORE INSERT ON phone_session BEGIN SELECT RAISE(ABORT, 'down'); END");
    const failed = await verify(step, codeOf(email)).finally(() => d1("DROP TRIGGER down"));
    expect([failed.status, await users(email)]).toEqual([500, 0]);
    const done = await verify(step, codeOf(email));
    expect(done.body.signedIn).toBe(true);
    expect([await users(email), await identities()]).toEqual([1, 1]);
  });

  it("an unverified address is mailed nothing, sign-up open or not", async () => {
    const email = addr();
    await signup("on");
    await signIn("google", { email, sub: "g-new-2", email_verified: false });
    expect([readDevMailbox(email).length, await users(email)]).toEqual([0, 0]);
  });
});
