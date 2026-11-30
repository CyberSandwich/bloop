// Sign in with Google and Microsoft (AUTH-24 to AUTH-30) at the route layer, against a fake provider: a spy on the
// platform fetch that serves both token endpoints, checks the PKCE verifier like a real one, and returns the claims the
// case sets. Project `graph` (COOKIE_KEY is set there); each call carries the provider settings as vars.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueCode } from "../src/worker/auth/codes.ts";
import { dbOf } from "../src/worker/auth/db.ts";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { Sessions } from "../src/worker/auth/sessions.ts";
import { api, call, cookie, d1, freshIp, member, request, session, setLaunchMode } from "./harness.ts";

const PEPPER = "o".repeat(40);
const SETTINGS = {
  CODE_PEPPER: PEPPER,
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  OIDC_GOOGLE_CLIENT_ID: "google-client-id",
  OIDC_GOOGLE_CLIENT_SECRET: "google-client-secret",
  OIDC_MICROSOFT_CLIENT_ID: "microsoft-client-id",
  OIDC_MICROSOFT_CLIENT_SECRET: "microsoft-client-secret",
};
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
    ? { iss: "https://accounts.google.com", aud: SETTINGS.OIDC_GOOGLE_CLIENT_ID, sub: "g-sub-1", email_verified: true }
    : { iss: MS(WORK), aud: SETTINGS.OIDC_MICROSOFT_CLIENT_ID, sub: "m-sub-1", tid: WORK };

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
    if (url64(String.fromCharCode(...(await sha(verifier)))) !== idp.challenge) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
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
const codeOf = (email: string) => /\b(\d{6})\b/.exec(readDevMailbox(email).at(-1)?.text ?? "")?.[1] ?? "";
const header = (o: Record<string, string | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
const jar = (res: Response): Record<string, string> =>
  Object.fromEntries(res.headers.getSetCookie().map((c) => (c.split(";")[0] as string).split(/=(.*)/s).slice(0, 2)));

type Began = Awaited<ReturnType<typeof start>>;
/** The authorize redirect and the sealed cookie that holds its state. `link` starts it from a session. */
async function start(provider: Provider, link?: { sid: string }) {
  const res = link
    ? await call(request(`/api/me/connections/${provider}/start`, { body: {}, ...cookie(link.sid) }), SETTINGS)
    : await call(request(`/auth/${provider}/start?next=/account`), SETTINGS);
  const where = res.headers.get("Location") ?? ((await res.clone().json()) as { url?: string }).url ?? "";
  return { url: new URL(where || "http://none.test/"), flow: jar(res)[FLOW] };
}

/** The provider's redirect back, with the claims it vouches for. `over` replaces what the browser sends. */
async function finish(
  provider: Provider,
  began: Began,
  claims: Claims,
  over: { state?: string; flow?: string; sid?: string | undefined; as?: Provider } = {},
) {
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
const onCodeStep = (done: Done) => /^\/signin#oidc=(google|microsoft)$/.test(done.location);
const verify = (done: Done, code: string) =>
  api<{ signedIn?: boolean; next?: string; code?: string }>("/api/auth/oidc/verify", {
    body: { code },
    headers: { Cookie: header({ [WAITING]: done.jar[WAITING] }) },
    vars: SETTINGS,
    ip: freshIp(),
  });
const link = (userId: string, provider: Provider = "google") =>
  d1(
    "INSERT INTO oidc_identity (id, provider, issuer, subject, user_id, created_at) VALUES (?, ?, ?, ?, ?, 1)",
    crypto.randomUUID().replaceAll("-", "").slice(0, 22),
    provider,
    String(defaults(provider).iss),
    defaults(provider).sub,
    userId,
  );
const invite = async (email: string) => {
  const sql =
    "INSERT INTO invite (id, token_hash, email_norm, email, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 1, ?)";
  await d1(sql, crypto.randomUUID(), crypto.randomUUID(), email, email, (await member(addr())).id, Date.now() + 1e9);
};
const mine = (sid: string, vars: Record<string, string> = SETTINGS) =>
  api<{ connections: { id: string }[]; available: string[] }>("/api/me/connections", { ...cookie(sid), vars });
const unlink = (id: string, sid: string) =>
  api<{ code?: string }>(`/api/me/connections/${id}`, { method: "DELETE", body: {}, ...cookie(sid), vars: SETTINGS });

describe("AUTH-30 a provider is dark until configured", () => {
  it("AUTH-30 with no client the config says so as booleans, the routes are unknown paths and nothing is available", async () => {
    const vars = { OIDC_GOOGLE_CLIENT_ID: "", OIDC_GOOGLE_CLIENT_SECRET: "", OIDC_MICROSOFT_CLIENT_ID: "" };
    const res = await api("/api/auth/config", { vars, ip: freshIp() });
    expect(res.body).toMatchObject({ providers: { google: false, microsoft: false } });
    expect((await call(request("/auth/google/start"), vars)).status).toBe(404);
    expect((await mine((await member()).sid, vars)).body.available).toEqual([]);
  });
});

describe("AUTH-26 the provider's answer is checked", () => {
  it("AUTH-26 the authorize request holds exactly the scope, PKCE S256, state, nonce and chooser; its verifier redeems", async () => {
    const m = await member(addr());
    await link(m.id);
    const began = await start("google");
    expect(Object.fromEntries(began.url.searchParams)).toMatchObject({
      client_id: SETTINGS.OIDC_GOOGLE_CLIENT_ID,
      scope: "openid email",
      redirect_uri: "http://localhost:8787/auth/google/callback",
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    const done = await finish("google", began, { email: m.email });
    expect([done.location, Boolean(done.jar[SID])]).toEqual(["/account", true]);
  });

  const claims = (c: Claims) => ({ claims: c });
  it.each([
    ["Google's bare issuer spelling", claims({ iss: "accounts.google.com" }), true],
    ["a state that is not the sealed one", { over: { state: "forged" } }, false],
    ["a missing cookie", { over: { flow: "" } }, false],
    ["a cookie not sealed by this key", { over: { flow: "AAAA" } }, false],
    ["another provider's callback with this cookie (mix-up)", { over: { as: "microsoft" as Provider } }, false],
    ["a token for another nonce", claims({ nonce: "other" }), false],
    ["a token from another issuer", claims({ iss: "https://evil.example" }), false],
    ["a token from a look-alike of Google's bare issuer", claims({ iss: "accounts.google.com.evil" }), false],
    ["a token for another client", claims({ aud: "someone-else" }), false],
    ["a token with no subject", claims({ sub: "" }), false],
  ])("AUTH-26 %s", async (_n, bad, signsIn) => {
    const m = await member(addr());
    await link(m.id);
    const done = await finish(
      "google",
      await start("google"),
      { email: m.email, ...("claims" in bad ? bad.claims : {}) },
      "over" in bad ? bad.over : {},
    );
    expect([done.location, Boolean(done.jar[SID])]).toEqual(
      signsIn ? ["/account", true] : ["/signin#oidc=failed", false],
    );
  });
});

describe("AUTH-24 an unverified email never links", () => {
  const personal = { tid: PERSONAL, iss: MS(PERSONAL) };
  it.each([
    ["google, verified", "google", {}, 1],
    ["google, email_verified false", "google", { email_verified: false }, 0],
    ["google, no email_verified claim", "google", { email_verified: undefined }, 0],
    ["microsoft work tenant, no xms_edov", "microsoft", {}, 0],
    ["microsoft work tenant, xms_edov false", "microsoft", { xms_edov: false }, 0],
    ["microsoft work tenant, xms_edov true", "microsoft", { xms_edov: true }, 1],
    ["microsoft personal account", "microsoft", personal, 1],
  ] as const)("AUTH-24 %s mails %s code(s) to the member and links nothing", async (_n, provider, claims, mails) => {
    const m = await member(addr());
    const done = await signIn(provider, { email: m.email, ...claims });
    expect(readDevMailbox(m.email)).toHaveLength(mails);
    expect([onCodeStep(done), done.jar[SID], await identities()]).toEqual([true, undefined, 0]);
  });
});

describe("AUTH-25 linking needs the emailed code", () => {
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
    expect([ok.body.signedIn, ok.body.next, (await verify(again, code)).status]).toEqual([true, "/account", 400]);
    expect(await d1("SELECT user_id, hd FROM oidc_identity")).toEqual([{ user_id: m.id, hd: "example.test" }]);

    clearDevMailbox();
    const next = await signIn("google", { email: addr() });
    const me = await api<{ email: string }>("/api/me", cookie(next.jar[SID] as string));
    expect([next.location, me.body.email, readDevMailbox()]).toEqual(["/account", m.email, []]);
  });

  it("AUTH-25 a connection needs a fresh proof, the same member's callback and a free identity; it mails a notice and can go", async () => {
    const [a, b] = [await member(addr()), await member(addr())];
    const stale = cookie(await session(a.id, 1));
    const refused = await api<{ code?: string }>("/api/me/connections/google/start", {
      body: {},
      ...stale,
      vars: SETTINGS,
    });
    expect(refused.body.code).toBe("reauth_required");

    const others = [{ sid: b.sid }, { sid: undefined }];
    for (const over of others) {
      const done = await finish("google", await start("google", a), { email: a.email }, over);
      expect([done.location, await identities()]).toEqual(["/account#connect=failed", 0]);
    }
    const done = await finish("google", await start("google", a), { email: addr() }, { sid: a.sid });
    expect([done.location, readDevMailbox(a.email).map((x) => x.subject)]).toEqual([
      "/account#connect=ok",
      ["Google Was Connected to Your bloop Account"],
    ]);
    const taken = await finish("google", await start("google", b), {}, { sid: b.sid });
    expect([taken.location, await identities()]).toEqual(["/account#connect=failed", 1]);

    const [connection] = (await mine(a.sid)).body.connections as [{ id: string }];
    expect((await unlink(connection.id, b.sid)).body.code).toBe("not_found");
    expect([(await unlink(connection.id, a.sid)).status, await identities()]).toEqual([204, 0]);
    // Nothing connected: the address still signs in by code, so no removal locks anyone out.
    const asked = await api<{ challengeId: string }>("/api/auth/code/request", {
      body: { email: a.email, turnstile: "t" },
      vars: SETTINGS,
      ip: freshIp(),
    });
    const body = { challengeId: asked.body.challengeId, code: codeOf(a.email) };
    expect((await api("/api/auth/code/verify", { body, vars: SETTINGS, ip: freshIp() })).status).toBe(200);
  });

  it("AUTH-29 an email revert deletes the linked identities with the passkeys; a plain change keeps them", async () => {
    const m = await member(addr());
    await link(m.id);
    const sessions = new Sessions(dbOf(env.DB), Date.now);
    const [plain, reverted] = [addr(), addr()];
    await sessions.changeEmail({ userId: m.id, from: m.email, to: plain, keepHash: null });
    expect(await identities()).toBe(1);
    await sessions.changeEmail({ userId: m.id, from: plain, to: reverted, keepHash: null, dropPasskeys: true });
    expect(await identities()).toBe(0);
  });
});

describe("AUTH-30 and AUTH-27 a refusal looks like an acceptance", () => {
  const cases: [string, () => Promise<string>, number][] = [
    ["an address with an account", async () => (await member(addr())).email, 1],
    ["no account and no invite", async () => addr(), 0],
    [
      "a linked identity of a suspended member",
      async () => {
        const m = await member(addr(), { suspended_at: 1 });
        await link(m.id);
        return m.email;
      },
      0,
    ],
  ];
  it.each(cases)(
    "AUTH-30 %s lands on the same code step with the same cookies; mail only when eligible, and no code makes an account",
    async (_n, make, mails) => {
      const email = await make();
      const members = () => count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", email);
      const before = await members();
      const done = await signIn("google", { email });
      expect([onCodeStep(done), Object.keys(done.jar).sort(), done.jar[SID]]).toEqual([
        true,
        [FLOW, WAITING].sort(),
        undefined,
      ]);
      expect(readDevMailbox(email)).toHaveLength(mails);
      if (mails === 0)
        expect([(await verify(done, "123456")).body.code, await members()]).toEqual(["code_invalid", before]);
    },
  );

  it("AUTH-27 an open invite becomes a member by the code, accepted and linked at once; a revoke before the code leaves nothing", async () => {
    const [email, late] = [addr(), addr()];
    await invite(email);
    await invite(late);
    const done = await signIn("microsoft", { email, xms_edov: true });
    const second = await signIn("microsoft", { email: late, sub: "m-sub-2", xms_edov: true });
    expect((await verify(done, codeOf(email))).body.signedIn).toBe(true);
    const [user] = await d1("SELECT id FROM app_user WHERE email_norm = ?", email);
    expect(await d1("SELECT user_id FROM invite WHERE email_norm = ? AND accepted_at IS NOT NULL", email)).toEqual([
      { user_id: user?.id },
    ]);
    expect(await d1("SELECT user_id FROM oidc_identity")).toEqual([{ user_id: user?.id }]);

    await d1("UPDATE invite SET revoked_at = 2 WHERE email_norm = ?", late);
    expect((await verify(second, codeOf(late))).body.code).toBe("code_invalid");
    expect(await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", late)).toBe(0);
  });
});

describe("AUTH-28 a provider session never passes step-up or the invite gate", () => {
  const [view, invites] = ["/api/admin/view", "/api/admin/invites"];
  it.each([
    ["google", view, { open: true, reason: "check" }, "reauth_required"],
    ["microsoft", view, { open: true, reason: "check" }, "reauth_required"],
    ["google", invites, { email: "new@example.test" }, "reauth_required"],
    ["microsoft", invites, { email: "new@example.test" }, "reauth_required"],
    ["code", invites, { email: "new@example.test" }, undefined],
  ])("AUTH-28 a fresh %s session on %s answers %s", async (method, path, body, code) => {
    const [known] = await d1("SELECT id FROM app_user WHERE email_norm = 'admin@example.test'");
    const boss = (known?.id as string | undefined) ?? (await member("admin@example.test")).id;
    const sid = await session(boss, Date.now(), method);
    const headers = { Cookie: header({ [SID]: sid }), "Idempotency-Key": crypto.randomUUID() };
    const res = await api<{ code?: string }>(path, { body, headers, vars: SETTINGS, ip: freshIp() });
    expect(res.body.code).toBe(code);
  });
});
