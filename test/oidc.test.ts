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
const BLANK = {
  OIDC_GOOGLE_CLIENT_ID: "",
  OIDC_GOOGLE_CLIENT_SECRET: "",
  OIDC_MICROSOFT_CLIENT_ID: "",
  OIDC_MICROSOFT_CLIENT_SECRET: "",
};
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
const SID = "__Host-bloop_sid";
const FLOW = "__Host-bloop_oidc";
const WAITING = "__Host-bloop_oidc_link";

type Provider = "google" | "microsoft";
type Claims = Record<string, unknown>;

/** What the fake provider answers next, and what it was asked. */
const idp = { nonce: "", challenge: "", claims: {} as Claims, tokenRequests: [] as URLSearchParams[] };

const defaults = (provider: Provider): Claims =>
  provider === "google"
    ? { iss: "https://accounts.google.com", aud: SETTINGS.OIDC_GOOGLE_CLIENT_ID, sub: "g-sub-1", email_verified: true }
    : {
        iss: `https://login.microsoftonline.com/${WORK}/v2.0`,
        aud: SETTINGS.OIDC_MICROSOFT_CLIENT_ID,
        sub: "m-sub-1",
        tid: WORK,
      };

const url64 = (text: string) => btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const b64 = (o: unknown) => url64(JSON.stringify(o));
const s256 = async (verifier: string) =>
  url64(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)))),
  );

beforeEach(async () => {
  clearDevMailbox();
  idp.tokenRequests = [];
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
    const form = new URLSearchParams(String(init?.body ?? ""));
    idp.tokenRequests.push(form);
    if ((await s256(form.get("code_verifier") ?? "")) !== idp.challenge) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      ...defaults(google ? "google" : "microsoft"),
      nonce: idp.nonce,
      iat: now,
      exp: now + 3600,
      ...idp.claims,
    };
    return Response.json({
      token_type: "Bearer",
      access_token: "at",
      id_token: `${b64({ alg: "RS256" })}.${b64(claims)}.c2ln`,
    });
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')");
});

const addr = () => `o-${crypto.randomUUID().slice(0, 8)}@example.test`;
const count = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0]?.n as number;
const jar = (res: Response): Record<string, string> =>
  Object.fromEntries(
    res.headers.getSetCookie().map((c) => {
      const pair = c.split(";")[0] as string;
      return [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
    }),
  );
const codeOf = (email: string) => /\b(\d{6})\b/.exec(readDevMailbox(email).at(-1)?.text ?? "")?.[1] ?? "";
const header = (o: Record<string, string | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");

type Began = Awaited<ReturnType<typeof start>>;
/** The sign-in's first leg: the authorize redirect and the sealed cookie that holds its state. `link` starts it from a session. */
async function start(provider: Provider, link?: { sid: string }) {
  const res = link
    ? await call(request(`/api/me/connections/${provider}/start`, { body: {}, ...cookie(link.sid) }), SETTINGS)
    : await call(request(`/auth/${provider}/start?next=/account`), SETTINGS);
  const where = res.headers.get("Location") ?? ((await res.clone().json()) as { url?: string }).url ?? "";
  return { res, url: new URL(where || "http://none.test/"), flow: jar(res)[FLOW] };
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
const link = (userId: string, provider: Provider = "google", hd: string | null = null) =>
  d1(
    "INSERT INTO oidc_identity (id, provider, issuer, subject, user_id, email_at_link, hd, created_at) VALUES (?, ?, ?, ?, ?, 'x@example.test', ?, 1)",
    crypto.randomUUID().replaceAll("-", "").slice(0, 22),
    provider,
    String(defaults(provider).iss),
    defaults(provider).sub,
    userId,
    hd,
  );
const invite = async (email: string, id: string) => {
  const owner = await member(addr());
  await d1(
    "INSERT INTO invite (id, token_hash, email_norm, email, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
    id,
    crypto.randomUUID(),
    email,
    email,
    owner.id,
    Date.now() + 1e9,
  );
};

describe("a provider is dark until configured", () => {
  it.each([
    ["no client", {}, { google: false, microsoft: false }],
    [
      "one client and its secret",
      { OIDC_MICROSOFT_CLIENT_ID: "x", OIDC_MICROSOFT_CLIENT_SECRET: "y" },
      { google: false, microsoft: true },
    ],
  ])(
    "AUTH-30 dark: with %s the config says which provider is on, as booleans, and an off provider is an unknown path",
    async (_n, on, flags) => {
      const vars = { ...BLANK, ...on };
      const res = await api<{ providers: unknown }>("/api/auth/config", { vars, ip: freshIp() });
      expect(res.body.providers).toEqual(flags);
      expect(JSON.stringify(res.body)).not.toMatch(/"x"|"y"/);
      expect((await call(request("/auth/google/start"), vars)).status).toBe(flags.google ? 302 : 404);
      const mine = await api("/api/me/connections", { ...cookie((await member()).sid), vars });
      expect(mine.body).toMatchObject({ available: flags.microsoft ? ["microsoft"] : [] });
    },
  );

  it("AUTH-30 dark: a client id without its secret is a configuration error, not a half-open provider", async () => {
    const vars = { OIDC_GOOGLE_CLIENT_ID: "x", OIDC_GOOGLE_CLIENT_SECRET: "" };
    expect((await api("/api/auth/config", { vars, ip: freshIp() })).status).toBe(500);
  });
});

describe("the provider's answer is checked (AUTH-26)", () => {
  it("AUTH-26 request: the authorize redirect holds exactly the scope, PKCE S256, state, nonce, the redirect URI and an account chooser", async () => {
    const { url, flow } = await start("google");
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: SETTINGS.OIDC_GOOGLE_CLIENT_ID,
      response_type: "code",
      scope: "openid email",
      redirect_uri: "http://localhost:8787/auth/google/callback",
      code_challenge_method: "S256",
      prompt: "select_account",
    });
    expect(flow).not.toContain(url.searchParams.get("state"));
  });

  it.each([
    ["a state that is not the sealed one", { over: { state: "forged" } }],
    ["a missing cookie", { over: { flow: "" } }],
    ["a cookie that is not sealed by this key", { over: { flow: "AAAA" } }],
    ["another provider's callback with this flow's cookie (mix-up)", { over: { as: "microsoft" as Provider } }],
    ["a token for another nonce", { claims: { nonce: "other" } }],
    ["a token from another issuer", { claims: { iss: "https://evil.example" } }],
    ["a token for another client", { claims: { aud: "someone-else" } }],
    ["a token with no subject", { claims: { sub: "" } }],
  ])("AUTH-26 refused: %s signs nobody in, even for a linked identity", async (_n, bad) => {
    const m = await member(addr());
    await link(m.id);
    const done = await finish(
      "google",
      await start("google"),
      { email: m.email, ...("claims" in bad ? bad.claims : {}) },
      "over" in bad ? bad.over : {},
    );
    expect([done.location, done.jar[SID]]).toEqual(["/signin#oidc=failed", undefined]);
  });

  it("AUTH-26 pkce: the verifier sent at the token endpoint is the one whose S256 is the challenge, so a linked identity signs in", async () => {
    const m = await member(addr());
    await link(m.id);
    const done = await signIn("google", { email: m.email });
    expect([done.location, Boolean(done.jar[SID]), idp.tokenRequests[0]?.get("grant_type")]).toEqual([
      "/account",
      true,
      "authorization_code",
    ]);
  });
});

describe("an unknown identity links only through the emailed code", () => {
  const microsoft = { tid: PERSONAL, iss: `https://login.microsoftonline.com/${PERSONAL}/v2.0` };
  it.each([
    ["google, verified", "google", {}, 1],
    ["google, email_verified false", "google", { email_verified: false }, 0],
    ["google, no email_verified claim", "google", { email_verified: undefined }, 0],
    ["microsoft, work tenant, no xms_edov", "microsoft", {}, 0],
    ["microsoft, work tenant, xms_edov false", "microsoft", { xms_edov: false }, 0],
    ["microsoft, work tenant, xms_edov true", "microsoft", { xms_edov: true }, 1],
    ["microsoft, personal account", "microsoft", microsoft, 1],
  ] as const)(
    "AUTH-24 verified: %s mails %s code(s) to the member and links nothing without it",
    async (_n, provider, claims, mails) => {
      const m = await member(addr());
      const done = await signIn(provider, { email: m.email, ...claims });
      expect(readDevMailbox(m.email)).toHaveLength(mails);
      expect([onCodeStep(done), done.jar[SID], await count("SELECT count(*) AS n FROM oidc_identity")]).toEqual([
        true,
        undefined,
        0,
      ]);
    },
  );

  it("AUTH-25 code: the mailed code links the identity and signs in; a wrong code and another challenge's valid code do neither", async () => {
    const m = await member(addr());
    const done = await signIn("google", { email: m.email, hd: "example.test" });
    expect((await verify(done, "000000")).body.code).toBe("code_invalid");
    const other = await issueCode(dbOf(env.DB), PEPPER, { purpose: "signin", emailNorm: m.email, known: false }, 600);
    if (other.limited) throw new Error("limited");
    expect((await verify(done, other.code)).status).toBe(400);
    expect(await count("SELECT count(*) AS n FROM oidc_identity")).toBe(0);

    const again = await signIn("google", { email: m.email, hd: "example.test" });
    const ok = await verify(again, codeOf(m.email));
    expect([ok.status, ok.body.signedIn, ok.body.next]).toEqual([200, true, "/account"]);
    expect(await d1("SELECT user_id, provider, hd, email_at_link FROM oidc_identity")).toEqual([
      { user_id: m.id, provider: "google", hd: "example.test", email_at_link: m.email },
    ]);
    expect(await d1("SELECT method FROM phone_session WHERE user_id = ? AND method != 'code'", m.id)).toEqual([
      { method: "google" },
    ]);

    // Linked: the next sign-in needs no code and sends no mail.
    clearDevMailbox();
    const next = await signIn("google", { email: "someone-else@example.test" });
    expect([next.location, Boolean(next.jar[SID]), readDevMailbox()]).toEqual(["/account", true, []]);
  });

  it("AUTH-25 replay: a code works once, and a linked identity keeps signing in as its member whatever address it vouches for", async () => {
    const [a, b] = [await member(addr()), await member(addr())];
    const done = await signIn("google", { email: a.email });
    const code = codeOf(a.email);
    expect([(await verify(done, code)).status, (await verify(done, code)).status]).toEqual([200, 400]);
    const second = await signIn("google", { email: b.email });
    const me = await api<{ email: string }>("/api/me", cookie(second.jar[SID] as string));
    expect([second.location, me.body.email, readDevMailbox(b.email)]).toEqual(["/account", a.email, []]);
  });
});

describe("a refusal looks like an acceptance (AUTH-30, AUTH-27)", () => {
  const cases: [string, () => Promise<{ email: string; claims?: Claims }>, number][] = [
    ["an address with an account", async () => ({ email: (await member(addr())).email }), 1],
    ["an address with no account and no invite", async () => ({ email: addr() }), 0],
    [
      "an unverified address of a member",
      async () => ({ email: (await member(addr())).email, claims: { email_verified: false } }),
      0,
    ],
    ["a suspended member", async () => ({ email: (await member(addr(), { suspended_at: 1 })).email }), 0],
    [
      "a revoked invite",
      async () => {
        const email = addr();
        await invite(email, "inv-revoked");
        await d1("UPDATE invite SET revoked_at = 2 WHERE id = 'inv-revoked'");
        return { email };
      },
      0,
    ],
  ];
  it.each(cases)(
    "AUTH-30 uniform: %s lands on the same code step with the same cookies; mail leaves only when eligible",
    async (_n, make, mails) => {
      const { email, claims = {} } = await make();
      const done = await signIn("google", { email, ...claims });
      expect([onCodeStep(done), Object.keys(done.jar).sort(), done.jar[SID]]).toEqual([
        true,
        [FLOW, WAITING].sort(),
        undefined,
      ]);
      expect(readDevMailbox(email)).toHaveLength(mails);
    },
  );

  it("AUTH-30 refused: no code, mailed or guessed, makes an account for an address without one", async () => {
    const email = addr();
    const done = await signIn("google", { email });
    expect([
      (await verify(done, "123456")).body.code,
      await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", email),
    ]).toEqual(["code_invalid", 0]);
  });

  it("AUTH-27 suspended: a linked identity signs nobody in once its member is suspended", async () => {
    const m = await member(addr(), { suspended_at: 1 });
    await link(m.id);
    const done = await signIn("google", { email: m.email });
    expect([onCodeStep(done), done.jar[SID]]).toEqual([true, undefined]);
  });

  it("AUTH-27 invite: a verified address with an open invite becomes a member by the code, with the invite accepted and the identity linked in one step; a revoke before the code leaves nothing", async () => {
    const email = addr();
    await invite(email, "inv-1");
    const done = await signIn("microsoft", { email, xms_edov: true });
    expect(readDevMailbox(email)).toHaveLength(1);
    expect((await verify(done, codeOf(email))).status).toBe(200);
    const [user] = await d1("SELECT id FROM app_user WHERE email_norm = ?", email);
    expect(await d1("SELECT user_id FROM invite WHERE id = 'inv-1' AND accepted_at IS NOT NULL")).toEqual([
      { user_id: user?.id },
    ]);
    expect(await d1("SELECT user_id, provider FROM oidc_identity")).toEqual([
      { user_id: user?.id, provider: "microsoft" },
    ]);

    const late = addr();
    await invite(late, "inv-2");
    const second = await signIn("microsoft", { email: late, sub: "m-sub-2", xms_edov: true });
    await d1("UPDATE invite SET revoked_at = 2 WHERE id = 'inv-2'");
    expect([
      (await verify(second, codeOf(late))).body.code,
      await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", late),
    ]).toEqual(["code_invalid", 0]);
  });
});

describe("a provider session proves nothing more than a code (AUTH-28)", () => {
  it.each(["google", "microsoft"] as const)(
    "AUTH-28 step-up: a fresh %s session on an admin route is reauth_required",
    async (provider) => {
      const [known] = await d1("SELECT id FROM app_user WHERE email_norm = 'admin@example.test'");
      const boss = (known?.id as string | undefined) ?? (await member("admin@example.test")).id;
      const sid = await session(boss, Date.now(), provider);
      const res = await api<{ code?: string }>("/api/admin/view", {
        body: { open: true, reason: "check" },
        ...cookie(sid),
      });
      expect([res.status, res.body.code]).toEqual([401, "reauth_required"]);
    },
  );
});

describe("connected accounts (AUTH-25, AUTH-29)", () => {
  type Who = { sid: string; id: string };
  const list = (sid: string) =>
    api<{ connections: { id: string; provider: string }[] }>("/api/me/connections", { ...cookie(sid), vars: SETTINGS });
  const unlink = (id: string, sid: string) =>
    api<{ code?: string }>(`/api/me/connections/${id}`, { method: "DELETE", body: {}, ...cookie(sid), vars: SETTINGS });

  it("AUTH-25 connect: a member with a fresh proof links an account and is mailed a notice; disconnected, the address still signs in by code", async () => {
    const m = await member(addr());
    const began = await start("google", { sid: m.sid });
    const done = await finish("google", began, { email: "elsewhere@example.test" }, { sid: m.sid });
    expect([done.location, readDevMailbox(m.email).map((x) => x.subject)]).toEqual([
      "/account#connect=ok",
      ["Google Was Connected to Your bloop Account"],
    ]);
    const [connection] = (await list(m.sid)).body.connections;
    expect(connection?.provider).toBe("google");

    expect([(await unlink(connection?.id as string, m.sid)).status, (await list(m.sid)).body.connections]).toEqual([
      204,
      [],
    ]);
    const asked = await api<{ challengeId: string }>("/api/auth/code/request", {
      body: { email: m.email, turnstile: "t" },
      vars: SETTINGS,
      ip: freshIp(),
    });
    const signed = await api("/api/auth/code/verify", {
      body: { challengeId: asked.body.challengeId, code: codeOf(m.email) },
      vars: SETTINGS,
      ip: freshIp(),
    });
    expect([asked.status, signed.status]).toEqual([202, 200]);
  });

  it.each<[string, (m: Who) => Promise<string | undefined>, string]>([
    [
      "start with a stale proof",
      async (m) =>
        (
          await api<{ code?: string }>("/api/me/connections/google/start", {
            body: {},
            ...cookie(await session(m.id, 1)),
            vars: SETTINGS,
          })
        ).body.code,
      "reauth_required",
    ],
    [
      "disconnect with a stale proof",
      async (m) => {
        await link(m.id);
        return (await unlink(((await list(m.sid)).body.connections[0] as { id: string }).id, await session(m.id, 1)))
          .body.code;
      },
      "reauth_required",
    ],
    [
      "disconnect of another member's connection",
      async (m) => {
        const other = await member(addr());
        await link(other.id);
        return (await unlink(((await list(other.sid)).body.connections[0] as { id: string }).id, m.sid)).body.code;
      },
      "not_found",
    ],
  ])("AUTH-25 fresh: %s is refused", async (_n, run, code) => {
    expect(await run(await member(addr()))).toBe(code);
  });

  it.each<[string, () => Promise<string | undefined>]>([
    ["another member's session", async () => (await member(addr())).sid],
    ["no session", async () => undefined],
  ])("AUTH-25 callback: a connection started by one member and finished with %s links nothing", async (_n, other) => {
    const a = await member(addr());
    const done = await finish(
      "google",
      await start("google", { sid: a.sid }),
      { email: a.email },
      { sid: await other() },
    );
    expect([done.location, await count("SELECT count(*) AS n FROM oidc_identity")]).toEqual([
      "/account#connect=failed",
      0,
    ]);
  });

  it("AUTH-25 taken: an identity linked to one member cannot be connected to another", async () => {
    const [a, b] = [await member(addr()), await member(addr())];
    await link(a.id);
    const done = await finish("google", await start("google", { sid: b.sid }), {}, { sid: b.sid });
    expect([done.location, await d1("SELECT user_id FROM oidc_identity")]).toEqual([
      "/account#connect=failed",
      [{ user_id: a.id }],
    ]);
  });

  it("AUTH-29 revert: an email revert deletes the linked identities with the passkeys; a plain change keeps them", async () => {
    const m = await member(addr());
    await link(m.id);
    const sessions = new Sessions(dbOf(env.DB), Date.now);
    const [plain, reverted] = [addr(), addr()];
    await sessions.changeEmail({ userId: m.id, from: m.email, to: plain, keepHash: null });
    expect(await count("SELECT count(*) AS n FROM oidc_identity")).toBe(1);
    await sessions.changeEmail({ userId: m.id, from: plain, to: reverted, keepHash: null, dropPasskeys: true });
    expect(await count("SELECT count(*) AS n FROM oidc_identity")).toBe(0);
  });
});
