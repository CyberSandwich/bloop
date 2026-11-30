// Sign-in, sessions, the token vault, account isolation, admin and the page gate. Project `graph`: FILE_SOURCE=graph,
// with a fake Entra token endpoint (a spy on the platform fetch; the Worker runs in this isolate).
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_IDS } from "../src/shared/demo-catalog.ts";
import { deviceEpoch, isKnown, issueCode, newDeviceValue, verifyCode } from "../src/worker/auth/codes.ts";
import { dbOf } from "../src/worker/auth/db.ts";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { acceptStatements } from "../src/worker/auth/invites.ts";
import { type Member, requireStepUp } from "../src/worker/auth/member.ts";
import { Sessions } from "../src/worker/auth/sessions.ts";
import { type Refresh, Vault } from "../src/worker/auth/vault.ts";
import type { Config } from "../src/worker/config.ts";
import { hmacHex } from "../src/worker/ids.ts";
import { mintPreview, verifyPreview } from "../src/worker/library/preview.ts";
import { adminRoutes } from "../src/worker/routes/admin.ts";
import { type Alg, type Ceremony, type SoftKey, softKey } from "./authenticator.ts";
import {
  admin,
  api,
  call,
  claim,
  cookie,
  d1,
  fetchLink,
  freshIp,
  hex,
  later,
  member,
  ORIGIN,
  problemOf,
  request,
  screen,
  session,
  setLaunchMode,
} from "./harness.ts";

const TID = "11111111-2222-3333-4444-555555555555";
const AUTHORITY = "http://127.0.0.1:9";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const SID = "__Host-bloop_sid";
const OAUTH = "__Host-bloop_oauth";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const b64 = (o: unknown) => btoa(JSON.stringify(o)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const unknownPath = () => api("/api/no-such-path");
const PASSKEY =
  "INSERT INTO passkey (id, user_id, public_key, sign_count, backed_up, name, created_at) VALUES (?, ?, x'00', 0, 1, 'Passkey', ?)";
const KEY32 = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)));
const KEY32B = btoa(String.fromCharCode(...new Uint8Array(32).fill(2)));

/** The Turnstile siteverify stand-in: the action the next token claims, and how often it was asked. */
const siteverify = { action: "signin", calls: 0 };

/** What the fake token endpoint answers next, and what it was asked. */
const idp = { nonce: "", claims: {} as Record<string, unknown>, requests: [] as URLSearchParams[] };

beforeEach(async () => {
  idp.claims = {};
  idp.requests = [];
  const real = globalThis.fetch;
  siteverify.calls = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      siteverify.calls++;
      const ok = ((init as RequestInit).body as FormData).get("response") !== "bad-token";
      return Response.json(
        ok ? { success: true, hostname: "localhost", action: siteverify.action } : { success: false },
      );
    }
    if (!url.startsWith(AUTHORITY)) return real(input, init);
    idp.requests.push(new URLSearchParams(String(init?.body ?? "")));
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: `${AUTHORITY}/${TID}/v2.0`,
      aud: "client-id-1",
      sub: "sub-1",
      tid: TID,
      oid: `oid-${crypto.randomUUID()}`,
      preferred_username: "someone@example.test",
      nonce: idp.nonce,
      iat: now,
      exp: now + 3600,
      ...idp.claims,
    };
    const body = {
      token_type: "Bearer",
      access_token: "at-1",
      refresh_token: "rt-1",
      expires_in: 3600,
      scope: "openid Files.Read",
      id_token: `${b64({ alg: "RS256" })}.${b64(claims)}.c2ln`,
    };
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  });
});

const jar = (res: Response): Record<string, string> =>
  Object.fromEntries(
    res.headers.getSetCookie().map((c) => {
      const pair = c.split(";")[0] as string;
      return [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
    }),
  );
const hit = async (path: string, headers: Record<string, string> = {}) => {
  const res = await fetchLink(`${ORIGIN}${path}`, { headers });
  await res.clone().text();
  return res;
};

async function start(vars?: Record<string, string>) {
  const res = vars ? await call(request("/auth/start"), vars) : await fetchLink(`${ORIGIN}/auth/start`);
  const location = new URL(res.headers.get("Location") as string);
  return { res, location, oauth: jar(res)[OAUTH] as string, state: location.searchParams.get("state") as string };
}

async function signIn(claims: Record<string, unknown> = {}, presenting?: string) {
  const s = await start();
  idp.nonce = s.location.searchParams.get("nonce") as string;
  idp.claims = claims;
  const Cookie = [`${OAUTH}=${s.oauth}`, ...(presenting ? [`${SID}=${presenting}`] : [])].join("; ");
  const res = await hit(`/auth/callback?code=auth-code&state=${s.state}`, { Cookie });
  return { res, session: jar(res)[SID] as string };
}
const me = async (value?: string) => (await api<{ signedIn: boolean }>("/api/me", value ? cookie(value) : {})).body;

describe("sign-in: /auth/start and /auth/callback", () => {
  it("AUTH-06 scope: the authorize redirect holds exactly ENTRA_SCOPES, PKCE S256, state and nonce; session mode drops offline_access", async () => {
    const { res, location } = await start();
    expect(res.status).toBe(302);
    expect(location.origin + location.pathname).toBe(`${AUTHORITY}/organizations/oauth2/v2.0/authorize`);
    const q = location.searchParams;
    expect(q.get("scope")).toBe("openid offline_access Files.Read");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("redirect_uri")).toBe(`${ORIGIN}/auth/callback`);
    expect(q.get("state")?.length).toBeGreaterThan(20);
    expect(q.get("nonce")?.length).toBeGreaterThan(20);
    expect(q.has("client_secret")).toBe(false);
    const session = await start({ TOKEN_MODE: "session" });
    expect(session.location.searchParams.get("scope")).toBe("openid Files.Read");
  });

  it("AUTH-05 cookie: the oauth cookie is __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, 10 minutes, no Domain, and sealed", async () => {
    const { res, oauth, state } = await start();
    const raw = res.headers.getSetCookie();
    expect(raw).toHaveLength(1);
    const [pair, ...attrs] = (raw[0] as string).split("; ");
    expect(pair).toMatch(/^__Host-bloop_oauth=[A-Za-z0-9_-]+$/);
    expect(attrs.sort()).toEqual(["HttpOnly", "Max-Age=600", "Path=/", "SameSite=Lax", "Secure"]);
    expect(atob(oauth.replaceAll("-", "+").replaceAll("_", "/"))).not.toContain(state);
  });

  it.each([
    ["no oauth cookie", () => ({ query: "code=x&state=y", cookie: null as string | null })],
    ["a wrong state", (s: Started) => ({ query: "code=x&state=attacker", cookie: s.oauth })],
    ["a missing state", (s: Started) => ({ query: "code=x", cookie: s.oauth })],
    [
      "a tampered cookie",
      (s: Started) => ({
        query: `code=x&state=${s.state}`,
        cookie: `${s.oauth.slice(0, -2)}${s.oauth.endsWith("AA") ? "BB" : "AA"}`,
      }),
    ],
    [
      "a sign-in started over 10 minutes ago",
      (s: Started) => ({ query: `code=x&state=${s.state}`, cookie: s.oauth, ms: 601_000 }),
    ],
  ])("AUTH-03 state: %s gives 400, sets no cookie and never reaches the token endpoint", async (_name, build) => {
    const s = await start();
    const { query, cookie: sealed, ms = 0 } = build(s) as { query: string; cookie: string | null; ms?: number };
    if (ms) later(ms);
    const res = await hit(`/auth/callback?${query}`, sealed ? { Cookie: `${OAUTH}=${sealed}` } : {});
    expect(res.status).toBe(400);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(idp.requests).toHaveLength(0);
  });

  it.each([
    [
      "an issuer that does not name the token's tenant",
      { iss: `${AUTHORITY}/${"9".repeat(8)}-8888-7777-6666-555555555555/v2.0` },
    ],
    ["an issuer on another host", { iss: `https://evil.example/${TID}/v2.0` }],
    ["a tid that is not a GUID", { tid: "not-a-guid", iss: `${AUTHORITY}/not-a-guid/v2.0` }],
    ["no oid", { oid: undefined }],
  ])("AUTH-04 iss: %s gives 401 and no session", async (_name, claims) => {
    const { res, session: value } = await signIn(claims);
    expect(res.status).toBe(401);
    expect(value).toBeUndefined();
  });
});

type Started = Awaited<ReturnType<typeof start>>;

describe("sessions and cookies", () => {
  it("AUTH-05 cookie: a good callback sets one session cookie with the attributes, clears the oauth cookie, stores only the SHA-256", async () => {
    const { res, session: value } = await signIn();
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/a");
    const raw = res.headers.getSetCookie();
    expect(raw).toHaveLength(2);
    const [pair, ...attrs] = (raw.find((c) => c.startsWith(`${SID}=`)) as string).split("; ");
    expect(pair).toMatch(/^__Host-bloop_sid=[A-Za-z0-9_-]{43}$/);
    expect(attrs.sort()).toEqual(["HttpOnly", `Max-Age=${90 * 86400}`, "Path=/", "SameSite=Lax", "Secure"]);
    expect(raw).toContain("__Host-bloop_oauth=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax");
    const request = idp.requests[0];
    expect(request?.get("grant_type")).toBe("authorization_code");
    expect(request?.get("client_secret")).toBe(`app-${"c".repeat(12)}`);
    expect(request?.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    expect(await d1("SELECT id_hash FROM phone_session WHERE id_hash IN (?, ?)", digest, value)).toEqual([
      { id_hash: digest },
    ]);
    expect((await me(value)).signedIn).toBe(true);
  });

  it("AUTH-05 cookie: 30 days idle ends a session, a use keeps it alive, 90 days ends it however often it is used", async () => {
    const idle = (await signIn()).session;
    const used = (await signIn()).session;
    later(20 * DAY);
    expect((await me(used)).signedIn).toBe(true);
    later(20 * DAY);
    expect((await me(idle)).signedIn).toBe(false);
    expect((await me(used)).signedIn).toBe(true);
    later(20 * DAY);
    expect((await me(used)).signedIn).toBe(true);
    later(25 * DAY);
    expect((await me(used)).signedIn).toBe(true);
    later(6 * DAY);
    expect((await me(used)).signedIn).toBe(false);
  });

  it("AUTH-08 rotate: signing in again replaces the presented session; a planted pre-auth value is never adopted", async () => {
    const first = (await signIn()).session;
    const second = (await signIn({}, first)).session;
    expect(second).not.toBe(first);
    expect((await me(first)).signedIn).toBe(false);
    expect((await me(second)).signedIn).toBe(true);
    const planted = (await member()).sid;
    const victim = (await signIn({}, planted)).session;
    expect((await me(planted)).signedIn).toBe(false);
    expect((await me(victim)).signedIn).toBe(true);
  });
});

describe("the token vault", () => {
  const grant = (over = {}) => ({
    refreshToken: "refresh-secret-1",
    accessToken: "access-secret-1",
    accessExpiresAt: Date.now() + HOUR,
    scope: "openid offline_access Files.Read",
    ...over,
  });
  const noRefresh: Refresh = async () => {
    throw new Error("refresh must not be called");
  };
  const vaultOf = (keys: Record<string, string>, current: string) =>
    new Vault(dbOf(env.DB), { keys, current }, () => Date.now());
  const hexOf = (v: unknown) => JSON.stringify(v instanceof ArrayBuffer ? [...new Uint8Array(v)] : v);

  it("AUTH-01 vault: ciphertext only at rest; a row copied to another user, a tampered ciphertext or wrapped key, an unknown kid all fail", async () => {
    const vault = vaultOf({ k1: KEY32 }, "k1");
    const stored = async () => {
      const id = (await member()).id;
      await vault.store(id, grant());
      return id;
    };
    const a = await stored();
    const [row] = await d1("SELECT * FROM token_grant WHERE user_id = ?", a);
    const dump = Object.values(row as object)
      .map(hexOf)
      .join("|");
    for (const secret of ["refresh-secret-1", "access-secret-1"]) {
      expect(dump).not.toContain(secret);
      expect(dump).not.toContain(Array.from(new TextEncoder().encode(secret)).join(","));
    }
    expect(row).toMatchObject({ kid: "k1", version: 1 });
    expect(await vault.accessToken(a, noRefresh)).toEqual({ ok: true, token: "access-secret-1" });

    const b = (await member()).id;
    await d1("UPDATE token_grant SET user_id = ? WHERE user_id = ?", b, a);
    await expect(vault.accessToken(b, noRefresh)).rejects.toThrow();
    for (const column of ["at_ct", "dek_wrapped"]) {
      const id = await stored();
      await d1(`UPDATE token_grant SET ${column} = x'00' || substr(${column}, 2) WHERE user_id = ?`, id);
      await expect(vault.accessToken(id, noRefresh), column).rejects.toThrow();
    }
    await expect(vaultOf({ k9: KEY32B }, "k9").accessToken(await stored(), noRefresh)).rejects.toThrow(/unknown KEK/);
  });

  it("AUTH-02 cas: concurrent refreshes leave one consistent row and both callers a working token", async () => {
    const vault = vaultOf({ k1: KEY32 }, "k1");
    const u = (await member()).id;
    await vault.store(u, grant());
    later(2 * HOUR);
    let n = 1;
    const refresh: Refresh = async () => {
      n += 1;
      await Promise.resolve();
      return { ok: true, accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresAt: Date.now() + 3 * HOUR };
    };
    const results = await Promise.all([vault.accessToken(u, refresh), vault.accessToken(u, refresh)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await d1("SELECT version FROM token_grant WHERE user_id = ?", u)).toEqual([{ version: 2 }]);
    const stored = await vault.accessToken(u, noRefresh);
    expect(results).toEqual([stored, stored]);
  });
});

describe("sign-out, disconnect and account writes", () => {
  const post = (path: string, value: string, extra: Record<string, unknown> = {}) =>
    api(path, { body: {}, ...cookie(value), ...extra });

  it("AUTH-07 disconnect: deletes the grant and every session of the user and writes grant.deleted", async () => {
    const oid = `oid-${crypto.randomUUID()}`;
    const a = (await signIn({ oid })).session;
    const b = (await signIn({ oid })).session;
    const [{ id }] = (await d1("SELECT id FROM app_user WHERE oid = ?", oid)) as [{ id: string }];
    expect(await d1("SELECT count(*) AS n FROM token_grant WHERE user_id = ?", id)).toEqual([{ n: 1 }]);
    const res = await post("/api/me/disconnect", a);
    expect(res.status).toBe(200);
    expect((await me(a)).signedIn).toBe(false);
    expect((await me(b)).signedIn).toBe(false);
    expect(await d1("SELECT count(*) AS n FROM token_grant WHERE user_id = ?", id)).toEqual([{ n: 0 }]);
    const types = (await d1("SELECT type FROM audit_event WHERE session_id = ?", `user:${id}`)).map((r) => r.type);
    expect(types).toEqual(expect.arrayContaining(["grant.created", "grant.deleted"]));
  });

  it("AUTH-13 signout-all: ends every session of the member and clears the device cookie; a plain sign-out keeps the device", async () => {
    const m = await member();
    const second = await session(m.id);
    const other = await member();
    const res = await post("/api/me/signout-all", m.sid);
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().map((c) => c.split("=")[0])).toEqual([
      SID,
      "__Host-bloop_in",
      "__Host-bloop_dev",
    ]);
    expect((await me(m.sid)).signedIn).toBe(false);
    expect((await me(second)).signedIn).toBe(false);
    expect((await me(other.sid)).signedIn).toBe(true);
    const plain = await post("/api/me/signout", other.sid);
    expect(plain.headers.getSetCookie().map((c) => c.split("=")[0])).toEqual([SID, "__Host-bloop_in"]);
  });

  it("AUTH-18 epoch: a device value minted before sign out everywhere, a passkey removal or a deletion request is refused after it; a plain sign-out keeps it", async () => {
    const pepper = "p".repeat(32);
    const m = await member();
    const epoch = () => deviceEpoch(dbOf(env.DB), m.id);
    const known = async (value: string) => isKnown(value, pepper, m.id, await epoch());
    const mint = async () => newDeviceValue(pepper, m.id, await epoch());
    let device = await mint();
    expect(await known(device)).toBe(true);
    await post("/api/me/signout", m.sid);
    expect(await known(device)).toBe(true);

    const fresh = await session(m.id);
    await d1(PASSKEY, "cred-1", m.id, 0);
    expect((await api("/api/me/passkeys/cred-2", { method: "DELETE", body: {}, ...cookie(fresh) })).status).toBe(404);
    expect(await known(device)).toBe(true);
    expect((await api("/api/me/passkeys/cred-1", { method: "DELETE", body: {}, ...cookie(fresh) })).status).toBe(204);
    expect(await known(device)).toBe(false);

    device = await mint();
    expect((await post("/api/me/signout-all", fresh)).status).toBe(200);
    expect(await known(device)).toBe(false);

    device = await mint();
    const again = await session(m.id);
    expect((await api("/api/me", { method: "DELETE", body: {}, ...cookie(again) })).status).toBe(200);
    expect(await known(device)).toBe(false);
    expect(await d1("SELECT status FROM app_user WHERE id = ?", m.id)).toEqual([{ status: "deleting" }]);
  });

  it.each([
    ["POST", "/api/me/signout"],
    ["POST", "/api/me/signout-all"],
    ["POST", "/api/me/disconnect"],
    ["DELETE", "/api/me"],
  ])(
    "AUTH-15 csrf: %s %s needs the Origin, a JSON body, no unknown key and a session; nothing changes",
    async (method, path) => {
      const m = await member();
      const c = cookie(m.sid);
      const send = (o: Record<string, unknown>) => api(path, { method, body: {}, ...c, ...o });
      expect((await send({ origin: "https://evil.example" })).body).toMatchObject({ code: "forbidden_origin" });
      expect((await send({ origin: null })).body).toMatchObject({ code: "forbidden_origin" });
      expect((await send({ headers: { ...c.headers, "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
      expect((await send({ contentType: "text/plain" })).status).toBe(415);
      expect((await send({ body: { extra: 1 } })).status).toBe(400);
      expect((await api(path, { method, body: {} })).body).toMatchObject({ code: "auth_required" });
      expect((await me(m.sid)).signedIn).toBe(true);
      expect(await d1("SELECT status FROM app_user WHERE id = ?", m.id)).toEqual([{ status: "active" }]);
    },
  );
});

describe("AUTH-09 email codes", () => {
  const PEPPER = "p".repeat(32);
  const db = () => dbOf(env.DB);
  const issued = async (email = `c${crypto.randomUUID()}@example.test`) => {
    const r = await issueCode(db(), PEPPER, { purpose: "signin", emailNorm: email }, 600);
    if (r.limited) throw new Error("limited");
    return { ...r, email };
  };
  const verify = (r: { challengeId: string; code: string }, code = r.code, now = Date.now()) =>
    verifyCode(db(), PEPPER, { id: r.challengeId, purpose: "signin", code }, now);
  const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

  it("AUTH-09 attempts: 10 parallel wrong guesses leave attempts at 5, and the right code on the 6th is refused", async () => {
    const r = await issued();
    const results = await Promise.all(Array.from({ length: 10 }, () => verify(r, wrong(r.code))));
    expect(results.every((x) => x === null)).toBe(true);
    expect(await d1("SELECT attempts FROM email_code WHERE id = ?", r.challengeId)).toEqual([{ attempts: 5 }]);
    expect(await verify(r)).toBeNull();
  });

  it("AUTH-09 mac: no column holds the code, and a row moved to another address no longer verifies", async () => {
    const r = await issued();
    const [row] = await d1("SELECT * FROM email_code WHERE id = ?", r.challengeId);
    for (const [column, value] of Object.entries(row as object)) {
      if (column !== "code_mac") expect(String(value), column).not.toContain(r.code);
    }
    await d1("UPDATE email_code SET email_norm = 'attacker@example.test' WHERE id = ?", r.challengeId);
    expect(await verify(r)).toBeNull();
  });
});

describe("admin", () => {
  const view = (value?: string, o: Record<string, unknown> = {}) =>
    api("/api/admin/view", { body: { open: true, reason: "check" }, ...(value ? cookie(value) : {}), ...o });
  const refusing = { limit: async () => ({ success: false }) } as never;

  it("AUTH-16 admin: a D1 update of any user or session column, or any setting row, grants nothing", async () => {
    const columns = async (table: string) =>
      ((await d1(`PRAGMA table_info(${table})`)) as { name: string; type: string }[]).filter(
        (c) => !["id", "tid", "oid", "org_id", "email_norm", "id_hash", "user_id"].includes(c.name),
      );
    const targets = [
      ...(await columns("app_user")).map((c) => ["app_user", "id", c] as const),
      ...(await columns("phone_session")).map((c) => ["phone_session", "user_id", c] as const),
    ];
    expect(targets.length).toBeGreaterThan(15);
    for (const key of ["admin", "role", "is_admin", "admin_emails"]) {
      await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES (?, 'admin@example.test', 0)", key);
    }
    for (const [table, keyColumn, c] of targets) {
      const m = await member();
      const value = c.type === "INTEGER" ? 1 : c.type === "BLOB" ? null : "admin@example.test";
      await d1(`UPDATE ${table} SET ${c.name} = ? WHERE ${keyColumn} = ?`, value, m.id);
      expect((await view(m.sid)).status, `${table}.${c.name}`).toBe(404);
    }
    await d1("DELETE FROM setting WHERE key IN ('admin', 'role', 'is_admin', 'admin_emails')");
  });

  it("AUTH-16 admin: every /api/admin route answers not_found to a member, a stranger, a foreign Origin and over the limit, wrong methods included", async () => {
    const paths = [...new Set(adminRoutes.map((r) => r.pattern.pathname))];
    expect(paths.sort()).toEqual([
      "/api/admin/breakers/reset",
      "/api/admin/invites",
      "/api/admin/invites/:id",
      "/api/admin/invites/:id/resend",
      "/api/admin/members",
      "/api/admin/members/:id/suspend",
      "/api/admin/members/:id/unsuspend",
      "/api/admin/reports",
      "/api/admin/reports/:id/resolve",
      "/api/admin/settings/:key",
      "/api/admin/spend",
      "/api/admin/status",
      "/api/admin/stop",
      "/api/admin/view",
    ]);
    const unknown = await unknownPath();
    expect(unknown.status).toBe(404);
    const plain = await member();
    const owner = await admin();
    const over = { RL_ADMIN: refusing, RL_MEMBER_IP: refusing };
    const asks: Record<string, unknown>[] = [
      { ...cookie(plain.sid) },
      {},
      { ...cookie(plain.sid), origin: "https://evil.example" },
      { ...cookie(plain.sid), contentType: "text/plain" },
      { ...cookie(plain.sid), vars: over, ip: freshIp() },
    ];
    for (const pattern of paths) {
      const path = pattern.replace(":id", "A".repeat(22));
      const own = new Set(adminRoutes.filter((r) => r.pattern.pathname === pattern).flatMap((r) => r.methods));
      for (const method of ["POST", "GET", "PUT", "DELETE", "PATCH"]) {
        for (const [i, ask] of asks.entries()) {
          const res = await api(path, { method, body: method === "GET" ? undefined : {}, ...ask });
          const got = [res.status, res.body, res.headers.get("Allow")];
          expect(got, `${method} ${path} ask ${i}`).toEqual([404, unknown.body, null]);
        }
        if (!own.has(method)) expect((await api(path, { method, ...cookie(owner.sid) })).status).toBe(404);
      }
    }
  });

  it("AUTH-16 step-up: only a passkey proof from a passkey at least 24 h old passes; a code proof, a young, removed or foreign passkey is reauth_required; a non-admin is not_found", async () => {
    const NOW = 1_800_000_000_000;
    const config = { account: { reauthSeconds: 600 } } as Config;
    const [owner, other] = [(await admin()).id, (await member()).id];
    const key = async (userId: string, age: number) => {
      const id = crypto.randomUUID();
      await d1(PASSKEY, id, userId, NOW - age);
      return `passkey:${id}`;
    };
    const step = async (method: string, over: Partial<Member> = {}, reauthAt = NOW) => {
      const who = { userId: owner, admin: true, session: { hash: "h", publicId: null, reauthAt, method }, ...over };
      const res = await requireStepUp(who as Member, dbOf(env.DB), config, NOW);
      return res ? (await problemOf(res)).code : null;
    };
    const old = await key(owner, 30 * DAY);
    expect(await step(old)).toBeNull();
    expect(await step(await key(owner, DAY))).toBeNull();
    for (const method of [
      "code",
      await key(owner, DAY - 1),
      await key(other, 30 * DAY),
      "passkey:removed",
      "passkey:",
    ]) {
      expect(await step(method), method).toBe("reauth_required");
    }
    expect(await step(old, {}, NOW - 601_000)).toBe("reauth_required");
    expect(await step(old, { admin: false })).toBe("not_found");
  });

  it.each([
    ["a stale passkey proof", { reauthAt: Date.now() - 30 * DAY }, 401, "reauth_required"],
    ["a fresh passkey proof from a passkey 24 h old", { passkeyAge: DAY }, 200, null],
  ])("AUTH-16 step-up: an admin route with %s answers %s", async (_name, as, status, code) => {
    const res = await view((await admin(as)).sid);
    expect([res.status, (res.body as { code?: string }).code ?? null]).toEqual([status, code]);
  });

  it.each([
    ["off", {}, "reauth_required"],
    ["on and local", { vars: { DEV_LOCAL: "1" } }, null],
    ["on and a non-loopback client", { vars: { DEV_LOCAL: "1" }, ip: "203.0.113.7" }, "reauth_required"],
  ])("SITE-10 step-up: DEV_LOCAL %s answers a passkey registered a minute ago with %s", async (_name, ask, code) => {
    const res = await view((await admin({ passkeyAge: 60_000 })).sid, ask);
    expect((res.body as { code?: string }).code ?? null).toBe(code);
  });

  it("SITE-10 step-up: the relaxed age still needs this member's passkey, a passkey proof and a fresh one", async () => {
    const NOW = 1_800_000_000_000;
    const config = { account: { reauthSeconds: 600 } } as Config;
    const owner = (await admin()).id;
    const young = crypto.randomUUID();
    await d1(PASSKEY, young, owner, NOW - 1000);
    const step = async (method: string, reauthAt = NOW) => {
      const who = { userId: owner, admin: true, session: { hash: "h", publicId: null, reauthAt, method } };
      const res = await requireStepUp(who as Member, dbOf(env.DB), config, NOW, true);
      return res ? (await problemOf(res)).code : null;
    };
    expect(await step(`passkey:${young}`)).toBeNull();
    expect(await step("code")).toBe("reauth_required");
    expect(await step(`passkey:${crypto.randomUUID()}`)).toBe("reauth_required");
    expect(await step(`passkey:${young}`, NOW - 601_000)).toBe("reauth_required");
  });

  it("AUTH-16 step-up: a non-admin with a fresh passkey proof is not_found on an admin route", async () => {
    const plain = await member();
    const id = crypto.randomUUID();
    await d1(PASSKEY, id, plain.id, Date.now() - 30 * DAY);
    const res = await view(await session(plain.id, Date.now(), `passkey:${id}`));
    expect([res.status, (res.body as { code?: string }).code]).toEqual([404, "not_found"]);
  });

  it("OSA-05 admin view: the admin_action row is written before the cookie; a refused call writes none", async () => {
    const owner = await admin();
    const before = ((await d1("SELECT count(*) AS n FROM admin_action"))[0] as { n: number }).n;
    const plain = await member();
    expect((await view(plain.sid)).status).toBe(404);
    expect(await d1("SELECT count(*) AS n FROM admin_action")).toEqual([{ n: before }]);

    const on = await view(owner.sid, { body: { open: true, reason: "check open" } });
    expect(on.body).toEqual({ viewing: true });
    expect(on.headers.getSetCookie()[0]).toMatch(/^__Host-bloop_view=open; Max-Age=28800; Path=\/; Secure; HttpOnly;/);
    expect(await d1("SELECT action, admin_user_id, reason FROM admin_action ORDER BY id DESC LIMIT 1")).toEqual([
      { action: "view.open", admin_user_id: owner.id, reason: "check open" },
    ]);
  });

  it("AUTH-16 step-up: every admin route outside the invites carve-out answers an emailed-code proof reauth_required", async () => {
    const owner = await admin({ proof: "code" });
    const guarded = adminRoutes.filter((r) => !r.pattern.pathname.startsWith("/api/admin/invites"));
    expect(guarded.length).toBeGreaterThan(8);
    for (const r of guarded) {
      const path = r.pattern.pathname.replace(":id", "A".repeat(22)).replace(":key", "launch_mode");
      for (const method of r.methods) {
        const res = await api(path, { method, body: method === "GET" ? undefined : {}, ...cookie(owner.sid) });
        expect([method, path, (res.body as { code?: string }).code]).toEqual([method, path, "reauth_required"]);
      }
    }
  });

  it("OSA-05 suspend: the log row and the change are one batch: a failed log undoes the change, a refused change logs nothing", async () => {
    const owner = await admin();
    const target = await member();
    const suspend = (id = target.id) =>
      api(`/api/admin/members/${id}/suspend`, { body: { reason: "abuse report" }, ...cookie(owner.sid) });
    const logged = () => d1("SELECT action, admin_user_id, reason FROM admin_action WHERE target_id = ?", target.id);
    const suspendedAt = async () =>
      (await d1("SELECT suspended_at FROM app_user WHERE id = ?", target.id))[0]?.suspended_at;
    await d1("CREATE TRIGGER no_log BEFORE INSERT ON admin_action BEGIN SELECT RAISE(ABORT, 'no log'); END");
    try {
      await suspend().catch(() => null);
    } finally {
      await d1("DROP TRIGGER no_log");
    }
    expect(await suspendedAt()).toBeNull();
    expect(await logged()).toEqual([]);

    expect((await suspend()).status).toBe(200);
    expect(await suspendedAt()).not.toBeNull();
    expect(await logged()).toEqual([{ action: "member.suspend", admin_user_id: owner.id, reason: "abuse report" }]);
    // Already suspended, and an admin address: refused, nothing written.
    expect((await suspend()).status).toBe(400);
    expect((await suspend(owner.id)).status).toBe(403);
    expect(await logged()).toHaveLength(1);
    expect(await d1("SELECT count(*) AS n FROM admin_action WHERE action = 'member.suspend'")).toEqual([{ n: 1 }]);
  });

  it("OSA-05 unsuspend gives the suspended time back to every clock, so a pause never hastens a deletion", async () => {
    const owner = await admin();
    const due = Date.now() + 10 * DAY;
    const target = await member(undefined, { delete_after: due, suspended_at: Date.now() - 5 * DAY });
    const res = await api(`/api/admin/members/${target.id}/unsuspend`, {
      body: { reason: "cleared" },
      ...cookie(owner.sid),
    });
    expect(res.status).toBe(200);
    const [row] = await d1("SELECT suspended_at, delete_after FROM app_user WHERE id = ?", target.id);
    expect(row?.suspended_at).toBeNull();
    expect(Number(row?.delete_after) - due).toBeGreaterThanOrEqual(5 * DAY - 1000);
  });
});

describe("AUTH-19 meter", () => {
  function metered(refuse = false) {
    const seen: string[] = [];
    const limiter = {
      limit: async () => {
        seen.push("meter");
        return { success: !refuse };
      },
    } as never;
    const spy = new Proxy(env.DB, {
      get: (t, p) => {
        const value = Reflect.get(t, p);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          seen.push("D1");
          return Reflect.apply(value, t, args);
        };
      },
    });
    return { seen, vars: { RL_MEMBER_IP: limiter, DB: spy as never } };
  }

  it("AUTH-19 meter: every member and admin route, with a live or a forged cookie, spends RL_MEMBER_IP before it touches D1", async () => {
    const modules = Object.values(
      (import.meta as unknown as { glob: (p: string, o: object) => object }).glob("../src/worker/routes/*.ts", {
        eager: true,
      }),
    ) as object[];
    const routes = modules
      .flatMap((m) => Object.values(m).flat() as { pattern?: URLPattern; methods?: string[] }[])
      .filter((r) => /^\/api\/(me|admin|uploads)(\/|$)/.test(r?.pattern?.pathname ?? ""));
    const calls = routes.flatMap((r) =>
      (r.methods ?? []).map((m) => [m, (r.pattern as URLPattern).pathname.replace(/:(\w+)/g, "A".repeat(22))] as const),
    );
    expect(calls.map(([m, p]) => `${m} ${p}`)).toContain("POST /api/me/disconnect");
    const live = (await member()).sid;
    for (const [method, path] of calls) {
      for (const value of [live, "A".repeat(43)]) {
        const { seen, vars } = metered();
        const headers = { ...cookie(value).headers, "Content-Length": "2" };
        await api(path, { method, body: method === "GET" ? undefined : {}, headers, ip: freshIp(), vars }).catch(
          () => 0,
        );
        expect(seen[0], `${method} ${path}`).toBe("meter");
      }
    }
  });
});

describe("MODE-01 gate", () => {
  // The launch mode is one shared row: a lockout left on would sign out every later case of the file.
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')"));
  const byEmail = async (email: string) => {
    const [row] = await d1("SELECT id FROM app_user WHERE email_norm = ?", email);
    return row ? session(row.id as string) : (await member(email)).sid;
  };
  const page = (path: string, value?: string, o: Record<string, unknown> = {}) =>
    api<string>(path, { ...(value ? cookie(value) : {}), ...o });

  it.each([
    ["preview", false],
    ["preview", true],
    ["open", false],
  ] as const)(
    "MODE-01 gate: every form of /open is the unknown path's 404 in %s (lockout %s)",
    async (mode, lockout) => {
      await setLaunchMode(mode, lockout);
      const unknown = await page("/no-such-page");
      expect(unknown.status).toBe(404);
      for (const form of ["/open/", "/open", "/Open/", "/OPEN/x", "/%6Fpen/", "//open/", "/./open/", "/%5Copen/"]) {
        const res = await page(form);
        expect([res.status, res.body], form).toEqual([404, unknown.body]);
      }
      expect((await page("/privacy")).status).toBe(200);
    },
  );

  it("MODE-01 gate: in preview a signed-out /library, /account, /admin is the unknown path's 404 in every file and case form; open reaches the page", async () => {
    await setLaunchMode("preview");
    const unknown = await page("/no-such-page");
    for (const base of ["/library", "/account", "/admin"]) {
      for (const form of [base, `${base}/`, `${base}.html`, base.toUpperCase(), `${base}/index.html`, `${base}.HTML`]) {
        const res = await page(form);
        expect([res.status, res.body], form).toEqual([404, unknown.body]);
      }
      expect((await page(base, "A".repeat(43))).status, base).toBe(404);
    }
    await setLaunchMode("open");
    expect((await page("/library")).status).toBe(200);
  });

  it("MODE-01 gate: in preview a member sees /library and /account privately and only an admin sees /admin; the lockout admits only admin and test addresses", async () => {
    await setLaunchMode("preview");
    const plain = (await member()).sid;
    const owner = await byEmail("admin@example.test");
    const tester = await byEmail("test@example.test");
    const res = await page("/library", plain);
    expect([res.status, res.headers.get("Cache-Control")]).toEqual([200, "private, no-store"]);
    await setLaunchMode("preview", true);
    expect((await page("/library", plain)).status).toBe(404);
    expect((await page("/library", owner)).status).toBe(200);
    expect((await page("/library", tester)).status).toBe(200);
    await setLaunchMode("open");
    expect((await page("/library", plain)).status).toBe(200);
  });
});

describe("accounts and the screens", () => {
  it("PAIR-15 auth-first: a signed-out owner claim on a live code is auth_required and spends nothing; signed in, the same code claims", async () => {
    const live = await screen("live");
    const without = await claim(live.code);
    expect([without.status, without.body]).toMatchObject([401, { code: "auth_required" }]);
    const state = await api<{ state: string; code: { code: string } }>("/api/screen/state", { auth: live.sid });
    expect([state.body.state, state.body.code.code]).toEqual(["waiting", live.code]);
    const { session: value } = await signIn();
    const inside = await claim(live.code, "owner", cookie(value));
    expect(inside.status).toBe(200);
    expect(inside.body.needsAuth).toBe(false);
    expect(inside.body.choices).toHaveLength(3);
  });

  it("SRC-04 and DEMO-01: a demo screen ignores a valid session cookie and uses the demo account; a live listing without a session is auth_required", async () => {
    const { session: value } = await signIn();
    const demo = await screen("demo");
    const claimed = await claim(demo.code, "owner", cookie(value));
    expect(claimed.body.needsAuth).toBe(false);
    const listing = await api<{ items: { id: string }[] }>("/api/files", { auth: claimed.body.pid, ...cookie(value) });
    expect(listing.body.items.map((f) => f.id)).toEqual(DEMO_IDS);
    const live = await screen("live");
    const liveClaim = await claim(live.code, "owner", cookie(value));
    const unauth = await api("/api/files", { auth: liveClaim.body.pid });
    expect([unauth.status, unauth.body]).toMatchObject([401, { code: "auth_required" }]);
  });

  const file = (id: string, userId: string) =>
    d1(
      `INSERT INTO library_file (id, user_id, name, ext, bytes, version, r2_key, status, created_at, updated_at, crc32)
       VALUES (?, ?, 'f.pptx', 'pptx', 100, 1, ?, 'ready', 1, 1, 0)`,
      id,
      userId,
      `u/${userId}/${id}/v1/orig`,
    );

  it("LIB-01 idor: every library verb answers a foreign id exactly as an unknown id, and a list holds only the caller's files", async () => {
    const [ann, bob] = [await member(), await member()];
    await file(`a-${ann.id}`, ann.id);
    await file(`b-${bob.id}`, bob.id);
    const verbs: [string, string, unknown][] = [
      ["PATCH", "", { name: "x" }],
      ["PATCH", "", { selected: true }],
      ["POST", "/trash", {}],
      ["POST", "/restore", {}],
      ["POST", "/preview", { asset: "bundle" }],
    ];
    for (const [method, tail, body] of verbs) {
      const foreign = await api(`/api/library/a-${ann.id}${tail}`, { method, body, ...cookie(bob.sid) });
      const unknown = await api(`/api/library/zzz${tail}`, { method, body, ...cookie(bob.sid) });
      expect([foreign.status, foreign.body], `${method}${tail}`).toEqual([404, unknown.body]);
    }
    expect(await d1("SELECT trashed_at FROM library_file WHERE id = ?", `a-${ann.id}`)).toEqual([{ trashed_at: null }]);
    const list = await api<{ files: { id: string }[] }>("/api/library", cookie(bob.sid));
    expect(list.body.files.map((f) => f.id)).toEqual([`b-${bob.id}`]);
  });

  it("LIB-04 hmac: a preview token verifies for its file and version only; a flipped byte, wrong key, unknown kid, changed version or expiry refuses; rotation accepts the previous key", async () => {
    const NOW = 1_700_000_000_000;
    const claims = { f: "file1", v: 1, a: "bundle", s: "session1" } as const;
    const good = (await mintPreview("k".repeat(32), claims, NOW)).token;
    const parts = good.split(".");
    const swap = (i: number, v: string) => parts.map((p, n) => (n === i ? v : p)).join(".");
    const flip = (s: string) => `${s.slice(0, -1)}${s.endsWith("A") ? "B" : "A"}`;
    const keys = ["k".repeat(32)];
    expect(await verifyPreview(keys, good, NOW + 1000)).toMatchObject({ ...claims, exp: NOW + 300_000 });
    for (const i of [1, 2, 3])
      expect(await verifyPreview(keys, swap(i, flip(parts[i] as string)), NOW), `part ${i}`).toBeNull();
    expect(await verifyPreview(["x".repeat(32)], good, NOW)).toBeNull();
    const other = (await mintPreview(keys[0] as string, { ...claims, v: 2 }, NOW)).token;
    expect(await verifyPreview(keys, swap(2, other.split(".")[2] as string), NOW)).toBeNull();
    expect(await verifyPreview(keys, swap(0, "p2"), NOW)).toBeNull();
    expect(await verifyPreview(keys, good, NOW + 300_000)).toBeNull();
    expect(await verifyPreview(keys, good, NOW - 1)).toBeNull();
    const old = (await mintPreview("o".repeat(32), claims, NOW)).token;
    expect(await verifyPreview(["k".repeat(32), "o".repeat(32)], old, NOW + 10_000)).not.toBeNull();
    expect(await verifyPreview(keys, old, NOW + 10_000)).toBeNull();
  });
});

// Sign-in by code, bootstrap, invites and admin invites. Public routes run with a fresh client address, so the platform
// limits and Turnstile's hostname check are live; `siteverify` stands in for Cloudflare.
// biome-ignore lint/suspicious/noExplicitAny: bodies are read by key across many shapes
type J = Record<string, any>;

const PEPPER_A = "p".repeat(40);
const VARS = {
  CODE_PEPPER: PEPPER_A,
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  // The suite holds many members; the cap's own test sets it to what is in use.
  PREVIEW_INVITE_CAP: "1000",
};
const ADMIN_ADDRESS = "admin@example.test";
const addr = (prefix = "u") => `${prefix}-${crypto.randomUUID().slice(0, 8)}@example.test`;
const as = (sid: string, extra: Record<string, string> = {}) => ({ headers: { Cookie: `${SID}=${sid}`, ...extra } });
const count = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0]?.n as number;
const sessionOf = (res: { headers: Headers }) => jar(res as unknown as Response)[SID] as string;

const post = (path: string, body: unknown, o: Record<string, unknown> = {}) => {
  siteverify.action = path.includes("/invite/") ? "invite" : "signin";
  return api<J>(path, { body, vars: VARS, ip: freshIp(), ...o });
};
const requestCode = (email: string, o: Record<string, unknown> = {}) =>
  post("/api/auth/code/request", { email, turnstile: "t" }, o);
const codeOf = (email: string) => /\b(\d{6})\b/.exec(readDevMailbox(email).at(-1)?.text ?? "")?.[1] ?? "";
const verify = (res: { body: J }, email: string, o: { next?: string | undefined; sid?: string; vars?: object } = {}) =>
  post(
    "/api/auth/code/verify",
    { challengeId: res.body.challengeId, code: codeOf(email), ...(o.next ? { next: o.next } : {}) },
    { ...(o.sid ? as(o.sid) : {}), ...(o.vars ? { vars: o.vars } : {}) },
  );
const block = async (email: string) =>
  d1(
    "INSERT INTO email_block (email_hash, reason, created_at) VALUES (?, 'banned', 1)",
    `v1:${await hmacHex(PEPPER_A, email)}`,
  );
/** A sign-in code made directly; `known` picks the other bucket, so two codes for one address can both live. */
const forcedCode = async (emailNorm: string, known = false) => {
  const r = await issueCode(dbOf(env.DB), PEPPER_A, { purpose: "signin", emailNorm, known }, 600);
  if (r.limited) throw new Error("limited");
  return { body: { challengeId: r.challengeId }, code: r.code };
};

describe("sign-in by code", () => {
  beforeEach(() => clearDevMailbox());
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')"));

  it.each([
    ["a member", async () => (await member()).email, 1],
    ["a member in the deletion grace", async () => (await member(addr(), { status: "deleting" })).email, 1],
    ["an unknown address", async () => addr(), 0],
    ["a suspended member", async () => (await member(addr(), { suspended_at: 1 })).email, 0],
    [
      "a blocked member",
      async () => {
        const m = await member();
        await block(m.email);
        return m.email;
      },
      0,
    ],
  ])(
    "AUTH-10 uniform: %s gets the same 202 and the same rows; mail leaves only when eligible",
    async (_n, make, mails) => {
      const email = await make();
      const res = await requestCode(email);
      expect([res.status, Object.keys(res.body).sort(), res.body.ttlSeconds]).toEqual([
        202,
        ["challengeId", "ttlSeconds"],
        600,
      ]);
      expect(readDevMailbox(email)).toHaveLength(mails);
      expect(
        await count("SELECT count(*) AS n FROM email_code WHERE email_norm = ? AND purpose = 'signin'", email),
      ).toBe(1);
    },
  );

  it("AUTH-10 bucket: the fourth request in 15 minutes is the same 429 for a member and an unknown address", async () => {
    for (const email of [(await member()).email, addr()]) {
      const got = [];
      for (let i = 0; i < 4; i++) got.push((await requestCode(email)).status);
      expect(got, email).toEqual([202, 202, 202, 429]);
    }
  });

  it.each([
    ["a rejected token", "bad-token", "signin", VARS],
    ["a token made for another form", "t", "report", VARS],
    ["no Turnstile secret", "t", "signin", { CODE_PEPPER: PEPPER_A, TURNSTILE_SECRET_KEY: "" }],
  ])("AUTH-10 turnstile: %s is turnstile_failed, with no row and no mail", async (_n, token, action, vars) => {
    const email = (await member()).email;
    siteverify.action = action;
    const res = await api<J>("/api/auth/code/request", { body: { email, turnstile: token }, vars, ip: freshIp() });
    expect([res.status, res.body.code]).toEqual([403, "turnstile_failed"]);
    expect(await count("SELECT count(*) AS n FROM email_code WHERE email_norm = ?", email)).toBe(0);
    expect(readDevMailbox(email)).toEqual([]);
  });

  it("AUTH-10 order: the platform limit answers before Turnstile is asked", async () => {
    const refusing = { limit: async () => ({ success: false }) } as never;
    const res = await requestCode(addr(), { vars: { ...VARS, RL_CODE: refusing } });
    expect([res.status, siteverify.calls]).toEqual([429, 0]);
  });

  it.each([
    "/api/auth/code/request",
    "/api/auth/code/verify",
    "/api/invite/peek",
    "/api/invite/accept",
    "/api/invite/verify",
    "/api/auth/passkey/options",
    "/api/auth/passkey/verify",
    "/api/email/revert",
    "/api/me/passkeys/options",
    "/api/me/passkeys",
    "/api/me/reauth/code/request",
    "/api/me/reauth/code/verify",
    "/api/me/reauth/passkey",
    "/api/me/email/request",
    "/api/me/email/verify",
  ])("AUTH-15 csrf: %s refuses a foreign Origin and a form post before Turnstile or D1", async (path) => {
    const foreign = await post(path, {}, { origin: "https://evil.example" });
    const form = await post(path, {}, { contentType: "text/plain" });
    expect([foreign.body.code, form.body.code]).toEqual(["forbidden_origin", "unsupported_media_type"]);
    expect(siteverify.calls).toBe(0);
  });

  it.each([
    ["/admin", "/admin"],
    ["https://evil.example/x", "/library"],
    ["//evil.example", "/library"],
    [undefined, "/library"],
  ])(
    "AUTH-08 rotate: a code sign-in replaces the presented session, sets the cookies, and next=%s goes to %s",
    async (next, to) => {
      const m = await member();
      const res = await requestCode(m.email);
      const done = await verify(res, m.email, { next, sid: m.sid });
      expect([done.status, done.body]).toEqual([200, { signedIn: true, next: to }]);
      const cookies = done.headers.getSetCookie();
      expect(cookies.find((c) => c.startsWith("__Host-bloop_sid="))).toMatch(/; Secure; HttpOnly; SameSite=Lax$/);
      expect(cookies.some((c) => c.startsWith("__Host-bloop_dev="))).toBe(true);
      expect(await d1("SELECT 1 FROM phone_session WHERE id_hash = ?", await hex(m.sid))).toEqual([]);
      const fresh = await d1(
        "SELECT method, reauth_at FROM phone_session WHERE id_hash = ?",
        await hex(sessionOf(done)),
      );
      expect([fresh[0]?.method, typeof fresh[0]?.reauth_at]).toEqual(["code", "number"]);
    },
  );

  it.each([
    ["suspended", (id: string) => d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", id)],
    ["blocked", async (_id: string, email: string) => void (await block(email))],
    ["locked out of the preview", () => setLaunchMode("preview", true)],
  ])("AUTH-10 reread: a code issued before the member was %s signs nobody in", async (_n, change) => {
    const m = await member();
    const res = await requestCode(m.email);
    await change(m.id, m.email);
    const done = await verify(res, m.email);
    expect([done.status, done.body.code, done.headers.getSetCookie()]).toEqual([400, "code_invalid", []]);
  });
});

describe("bootstrap", () => {
  beforeEach(async () => {
    clearDevMailbox();
    await d1("DELETE FROM app_user WHERE email_norm = ?", ADMIN_ADDRESS);
    await d1("DELETE FROM email_code WHERE email_norm = ?", ADMIN_ADDRESS);
  });

  it.each([
    ["a padded, mixed-case request", " Admin@Example.TEST ", {}],
    [
      "a padded, mixed-case ADMIN_EMAILS entry",
      "boss@example.test",
      { ADMIN_EMAILS: " Boss@Example.TEST , not an email" },
    ],
  ])(
    "AUTH-20 normalize: %s creates the one user and a code session; no passkey, no stored role",
    async (_n, typed, extra) => {
      const email = typed.trim().toLowerCase();
      const vars = { ...VARS, ...extra };
      const res = await requestCode(typed, { vars });
      expect(readDevMailbox(email)).toHaveLength(1);
      const done = await verify(res, email, { vars });
      expect(done.status).toBe(200);
      const [user] = await d1("SELECT id, tid FROM app_user WHERE email_norm = ?", email);
      expect(user?.tid).toBe("email");
      expect(await d1("SELECT method FROM phone_session WHERE user_id = ?", user?.id)).toEqual([{ method: "code" }]);
      expect(await count("SELECT count(*) AS n FROM passkey WHERE user_id = ?", user?.id)).toBe(0);
      if (email === ADMIN_ADDRESS) {
        const me = await api<J>("/api/me", cookie(sessionOf(done)));
        expect([me.body.signedIn, me.body.admin]).toEqual([true, true]);
      }
    },
  );

  it("AUTH-20 existing: a deleting row signs in as itself, a purging row refuses, and neither gets a second user", async () => {
    const old = await member(ADMIN_ADDRESS, { status: "deleting", delete_after: Date.now() + DAY });
    const res = await requestCode(ADMIN_ADDRESS);
    expect(readDevMailbox(ADMIN_ADDRESS)).toHaveLength(1);
    const done = await verify(res, ADMIN_ADDRESS);
    expect(done.status).toBe(200);
    expect(await d1("SELECT user_id FROM phone_session WHERE id_hash = ?", await hex(sessionOf(done)))).toEqual([
      { user_id: old.id },
    ]);
    await d1("UPDATE app_user SET status = 'purging' WHERE id = ?", old.id);
    clearDevMailbox();
    await requestCode(ADMIN_ADDRESS);
    expect(readDevMailbox(ADMIN_ADDRESS)).toEqual([]);
    const forced = await forcedCode(ADMIN_ADDRESS);
    const refused = await post("/api/auth/code/verify", { challengeId: forced.body.challengeId, code: forced.code });
    expect([refused.status, refused.body.code]).toEqual([400, "code_invalid"]);
    expect(await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", ADMIN_ADDRESS)).toBe(1);
  });

  it("AUTH-20 race: two valid codes verified at once create exactly one user, and the loser is code_invalid", async () => {
    const [a, b] = [await forcedCode(ADMIN_ADDRESS), await forcedCode(ADMIN_ADDRESS, true)];
    const done = await Promise.all(
      [a, b].map((c) => post("/api/auth/code/verify", { challengeId: c.body.challengeId, code: c.code })),
    );
    expect(done.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", ADMIN_ADDRESS)).toBe(1);
  });

  it("AUTH-20 admin check: a valid code for an address outside ADMIN_EMAILS creates no user", async () => {
    const email = addr("stranger");
    const forced = await forcedCode(email);
    const done = await post("/api/auth/code/verify", { challengeId: forced.body.challengeId, code: forced.code });
    expect([done.status, done.body.code]).toEqual([400, "code_invalid"]);
    expect(await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", email)).toBe(0);
  });
});

describe("invites", () => {
  let owner: string;
  const makeInvite = (sid: string, email: string, o: Record<string, unknown> = {}) =>
    post("/api/admin/invites", { email }, { ...as(sid, { "Idempotency-Key": crypto.randomUUID() }), ...o });
  const tokenOf = (link: string) => link.split("#t=")[1] as string;
  /** Accept the invite, read the code from the invitee's mailbox, verify it. */
  const acceptAndVerify = async (token: string, email: string) => {
    const accepted = await post("/api/invite/accept", { token, turnstile: "t" });
    return {
      accepted,
      verified: await post("/api/invite/verify", { challengeId: accepted.body.challengeId, code: codeOf(email) }),
    };
  };

  beforeEach(async () => {
    clearDevMailbox();
    await d1("DELETE FROM invite");
    await setLaunchMode("preview");
    owner = (await admin()).sid;
  });
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')"));

  it("INV-01 hash: the row holds the token's SHA-256 only, and the link carries it in the fragment", async () => {
    const email = addr("inv");
    const res = await makeInvite(owner, email);
    const token = tokenOf(res.body.link);
    expect([res.status, res.body.link, res.body.mailed]).toEqual([
      201,
      `http://localhost:8787/invite#t=${token}`,
      true,
    ]);
    const [row] = await d1("SELECT * FROM invite WHERE id = ?", res.body.id);
    expect(row?.token_hash).toBe(await hex(token));
    for (const [column, value] of Object.entries(row as object)) expect(String(value), column).not.toContain(token);
    expect(readDevMailbox(email)[0]?.text).toContain(`/invite#t=${token}`);
  });

  it("INV-02 bound: the peek answer has no email key, and the code goes to the invite's own address", async () => {
    const email = addr("bound");
    const token = tokenOf((await makeInvite(owner, email)).body.link);
    clearDevMailbox();
    const peek = await post("/api/invite/peek", { token });
    expect([peek.status, Object.keys(peek.body)]).toEqual([200, ["valid", "hint"]]);
    expect(JSON.stringify(peek.body)).not.toContain(email);
    expect((await post("/api/invite/accept", { token, turnstile: "t" })).status).toBe(202);
    expect(readDevMailbox().map((m) => m.to)).toEqual([email]);
  });

  it("INV-02 verify: the invite code creates the member, accepts the invite and signs in in one batch, once", async () => {
    const email = addr("new");
    const token = tokenOf((await makeInvite(owner, email)).body.link);
    const { verified } = await acceptAndVerify(token, email);
    expect([verified.status, verified.body.signedIn]).toEqual([200, true]);
    const [user] = await d1("SELECT id FROM app_user WHERE email_norm = ?", email);
    expect(await d1("SELECT user_id, accepted_at IS NOT NULL AS done FROM invite WHERE email_norm = ?", email)).toEqual(
      [{ user_id: user?.id, done: 1 }],
    );
    const me = await api<J>("/api/me", cookie(sessionOf(verified)));
    expect([me.body.signedIn, me.body.email, me.body.admin]).toEqual([true, email, false]);
    expect((await post("/api/invite/accept", { token, turnstile: "t" })).body.code).toBe("invite_dead");
  });

  it("INV-03 peek: opening the link writes nothing, and the invite works after a scanner's visits", async () => {
    const email = addr("scan");
    const token = tokenOf((await makeInvite(owner, email)).body.link);
    const snapshot = async () =>
      JSON.stringify([
        await d1("SELECT * FROM invite"),
        await d1("SELECT id FROM email_code"),
        await d1("SELECT id FROM app_user"),
      ]);
    const before = await snapshot();
    for (let i = 0; i < 3; i++) expect((await post("/api/invite/peek", { token })).status).toBe(200);
    expect(await snapshot()).toBe(before);
    expect((await acceptAndVerify(token, email)).verified.status).toBe(200);
  });

  it.each([
    ["an unknown token", { token: "A".repeat(43) }],
    ["a malformed token", { token: "x" }],
    ["a revoked invite", { set: "revoked_at = 1" }],
    ["an expired invite", { set: "expires_at = 1" }],
    ["an accepted invite", { set: "accepted_at = 1" }],
  ])(
    "INV-04 dead: %s is the unknown token's 410 on peek and accept",
    async (_n, how: { token?: string; set?: string }) => {
      let token = how.token ?? "";
      if (how.set) {
        const res = await makeInvite(owner, addr("dead"));
        await d1(`UPDATE invite SET ${how.set} WHERE id = ?`, res.body.id);
        token = tokenOf(res.body.link);
      }
      const send = (path: string, t: string) =>
        post(path, path.endsWith("peek") ? { token: t } : { token: t, turnstile: "t" });
      for (const path of ["/api/invite/peek", "/api/invite/accept"]) {
        const [got, ref] = [await send(path, token), await send(path, "B".repeat(43))];
        expect([got.status, got.body], path).toEqual([410, ref.body]);
        expect(ref.body.code).toBe("invite_dead");
      }
    },
  );

  it("INV-04 batch: an invite revoked after its code was issued makes no member", async () => {
    const email = addr("race");
    const made = await makeInvite(owner, email);
    const token = tokenOf(made.body.link);
    const accepted = await post("/api/invite/accept", { token, turnstile: "t" });
    const code = codeOf(email);
    await api(`/api/admin/invites/${made.body.id}`, { method: "DELETE", body: {}, vars: VARS, ...as(owner) });
    const verified = await post("/api/invite/verify", { challengeId: accepted.body.challengeId, code });
    expect([verified.status, verified.body.code]).toEqual([410, "invite_dead"]);
    expect(await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", email)).toBe(0);
  });

  // The in-batch guard is the only control for a revoke that lands between verify's read and its write; the route
  // cannot be paused there, so the accept statements run on an invite that is already dead.
  it("INV-04 guard: the accept batch on an invite revoked mid-verify throws and writes no member", async () => {
    const email = addr("guard");
    const made = await makeInvite(owner, email);
    await d1("UPDATE invite SET revoked_at = 1 WHERE id = ?", made.body.id);
    const db = dbOf(env.DB);
    const batch = new Sessions(db).create(
      "guard-user",
      null,
      { method: "code", label: null, reauthAt: 1 },
      acceptStatements(db, { id: made.body.id, email, emailNorm: email }, "guard-user", Date.now()),
    );
    await expect(batch).rejects.toThrow();
    expect(await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", email)).toBe(0);
  });

  it("INV-05 resend: the old link and the code issued through it die, and the new link works", async () => {
    const email = addr("again");
    const made = await makeInvite(owner, email);
    const oldToken = tokenOf(made.body.link);
    const accepted = await post("/api/invite/accept", { token: oldToken, turnstile: "t" });
    const oldCode = codeOf(email);
    const resent = await post(`/api/admin/invites/${made.body.id}/resend`, {}, as(owner));
    const newToken = tokenOf(resent.body.link);
    expect([resent.status, newToken === oldToken]).toEqual([200, false]);
    expect((await post("/api/invite/peek", { token: oldToken })).body.code).toBe("invite_dead");
    const stale = await post("/api/invite/verify", { challengeId: accepted.body.challengeId, code: oldCode });
    expect([stale.status, stale.body.code]).toEqual([410, "invite_dead"]);
    expect((await acceptAndVerify(newToken, email)).verified.status).toBe(200);
  });

  it("MODE-01 invite: in preview an invite admits an address outside TEST_EMAILS; the lockout refuses it at accept and at verify", async () => {
    const [open, locked] = [addr("pre"), addr("lock")];
    expect((await acceptAndVerify(tokenOf((await makeInvite(owner, open)).body.link), open)).verified.status).toBe(200);
    const token = tokenOf((await makeInvite(owner, locked)).body.link);
    const accepted = await post("/api/invite/accept", { token, turnstile: "t" });
    const code = codeOf(locked);
    await setLaunchMode("preview", true);
    const verified = await post("/api/invite/verify", { challengeId: accepted.body.challengeId, code });
    const again = await post("/api/invite/accept", { token, turnstile: "t" });
    expect([verified.body.code, again.body.code]).toEqual(["invite_refused", "invite_refused"]);
    expect(await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", locked)).toBe(0);
  });

  /** The admin with these passkey ages (ms) and a session proved by code, or by the last passkey. */
  const gate = async (ages: number[], proof: "code" | "passkey", reauthAgo = 0) => {
    const { id } = await admin();
    await d1("DELETE FROM passkey WHERE user_id = ?", id);
    let method = "code";
    for (const age of ages) {
      const credential = crypto.randomUUID();
      await d1(PASSKEY, credential, id, Date.now() - age);
      if (proof === "passkey") method = `passkey:${credential}`;
    }
    return session(id, Date.now() - reauthAgo, method);
  };

  it.each([
    ["no passkey yet and a code proof", [], "code", 0, 201],
    ["only a young passkey and a code proof", [HOUR], "code", 0, 201],
    ["a day-old passkey and a code proof", [2 * DAY], "code", 0, 401],
    ["a day-old passkey and its passkey proof", [2 * DAY], "passkey", 0, 201],
    ["a stale proof", [], "code", HOUR, 401],
  ] as const)("AUTH-21 gate: %s answers %s", async (_n, ages, proof, ago, status) => {
    const res = await makeInvite(await gate([...ages], proof, ago), addr("g"));
    expect(res.status).toBe(status);
    if (status === 401) expect(res.body.code).toBe("reauth_required");
  });

  it("AUTH-21 gate: a member who is not an admin, and a signed-out caller, get the unknown path's 404", async () => {
    const unknown = await unknownPath();
    const plain = await makeInvite((await member()).sid, addr());
    const out = await post(
      "/api/admin/invites",
      { email: addr() },
      { headers: { "Idempotency-Key": crypto.randomUUID() } },
    );
    expect([plain.status, plain.body, out.status, out.body]).toEqual([404, unknown.body, 404, unknown.body]);
  });

  it("AUTH-21 cap: in preview open invites plus members stop at the cap, a reissue still passes, and open mode has no cap", async () => {
    const vars = { ...VARS, PREVIEW_INVITE_CAP: String((await usedNow()) + 2) };
    const [a, b, c] = [addr(), addr(), addr()];
    const got = [];
    for (const email of [a, b, c, a]) got.push(await makeInvite(owner, email, { vars }));
    expect(got.map((r) => r.status)).toEqual([201, 201, 409, 201]);
    expect(got[2]?.body.code).toBe("invite_cap");
    await setLaunchMode("open");
    expect((await makeInvite(owner, c, { vars })).status).toBe(201);
  });

  it("AUTH-21 notice: create, resend and revoke each mail every admin, a replayed key answers the same link without mail, and each is logged", async () => {
    const email = addr("n");
    const headers = as(owner, { "Idempotency-Key": crypto.randomUUID() });
    const first = await post("/api/admin/invites", { email }, headers);
    const again = await post("/api/admin/invites", { email }, headers);
    expect([again.status, again.body.link, again.body.mailed]).toEqual([201, first.body.link, false]);
    expect((await post("/api/admin/invites", { email: addr() }, headers)).status).toBe(422);
    expect(readDevMailbox(email)).toHaveLength(1);
    expect(await count("SELECT sends AS n FROM invite WHERE id = ?", first.body.id)).toBe(1);
    await post(`/api/admin/invites/${first.body.id}/resend`, {}, as(owner));
    await api(`/api/admin/invites/${first.body.id}`, { method: "DELETE", body: {}, vars: VARS, ...as(owner) });
    const notices = readDevMailbox(ADMIN_ADDRESS).filter((m) => m.subject === "A bloop Invite Was Changed");
    expect(notices.map((m) => /was (created|resent|revoked)/.exec(m.text)?.[1])).toEqual([
      "created",
      "resent",
      "revoked",
    ]);
    expect(
      (await d1("SELECT action FROM admin_action WHERE target_id = ? ORDER BY id", first.body.id)).map((r) => r.action),
    ).toEqual(["invite.create", "invite.resend", "invite.revoke"]);
  });

  it.each([
    [
      "a blocked address",
      async () => {
        const e = addr();
        await block(e);
        return e;
      },
      403,
      "invite_refused",
    ],
    ["an existing member", async () => (await member()).email, 409, "already_member"],
    ["a malformed address", async () => "not-an-email", 400, "email_invalid"],
  ])("AUTH-21 refuse: %s", async (_n, make, status, code) => {
    const res = await makeInvite(owner, await make());
    expect([res.status, res.body.code]).toEqual([status, code]);
  });

  it("AUTH-21 key: create without an Idempotency-Key is bad_request", async () => {
    const res = await post("/api/admin/invites", { email: addr() }, as(owner));
    expect([res.status, res.body.code]).toEqual([400, "bad_request"]);
  });

  it("INV-02 session: accept refuses a request signed in as another member and creates no code", async () => {
    const email = addr("sess");
    const token = tokenOf((await makeInvite(owner, email)).body.link);
    const res = await post("/api/invite/accept", { token, turnstile: "t" }, as((await member()).sid));
    expect([res.status, res.body.code]).toEqual([403, "invite_refused"]);
    expect(await count("SELECT count(*) AS n FROM email_code WHERE email_norm = ?", email)).toBe(0);
  });

  /** The state of the open invites, as the admin list counts them: the cap tests set the cap to what is in use plus room. */
  const usedNow = () =>
    count(
      `SELECT (SELECT count(*) FROM invite WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?)
        + (SELECT count(*) FROM app_user WHERE tid = 'email') AS n`,
      Date.now(),
    );
  const keyed = (sid: string, key: string) => as(sid, { "Idempotency-Key": key });

  it.each([
    ["a resend", async (id: string) => post(`/api/admin/invites/${id}/resend`, {}, as(owner))],
    [
      "a revoke",
      async (id: string) =>
        api(`/api/admin/invites/${id}`, { method: "DELETE", body: {}, vars: VARS, ip: freshIp(), ...as(owner) }),
    ],
  ])(
    "INV-05 replay: after %s, replaying the create key reissues nothing and the old link stays dead",
    async (_n, act) => {
      const [email, key] = [addr("rep"), crypto.randomUUID()];
      const first = await post("/api/admin/invites", { email }, keyed(owner, key));
      const old = tokenOf(first.body.link);
      const second = await act(first.body.id);
      const hashBefore = (await d1("SELECT token_hash FROM invite WHERE id = ?", first.body.id))[0]?.token_hash;
      const replay = await post("/api/admin/invites", { email }, keyed(owner, key));
      const hashAfter = (await d1("SELECT token_hash FROM invite WHERE id = ?", first.body.id))[0]?.token_hash;
      expect([replay.status, hashAfter]).toEqual([201, hashBefore]);
      expect((await post("/api/invite/peek", { token: old })).body.code).toBe("invite_dead");
      // A resend moved the token: the replay answers the row without a link, and the resend's link still works.
      if (typeof second.body.link === "string") {
        expect((await post("/api/invite/peek", { token: tokenOf(second.body.link) })).status).toBe(200);
        expect(replay.body.link).toBeNull();
      } else expect(replay.body.link).toBe(first.body.link);
    },
  );

  it("INV-05 replay: a key reused after its window and after the invite closed makes a new invite with a new link, and the old link stays dead", async () => {
    const [email, key] = [addr("old"), crypto.randomUUID()];
    const first = await post("/api/admin/invites", { email }, keyed(owner, key));
    await api(`/api/admin/invites/${first.body.id}`, {
      method: "DELETE",
      body: {},
      vars: VARS,
      ip: freshIp(),
      ...as(owner),
    });
    await d1("UPDATE invite SET last_sent_at = 1 WHERE id = ?", first.body.id);
    const again = await post("/api/admin/invites", { email }, keyed(owner, key));
    expect([again.status, again.body.link === first.body.link]).toEqual([201, false]);
    expect((await post("/api/invite/peek", { token: tokenOf(first.body.link) })).body.code).toBe("invite_dead");
  });

  it.each([
    ["another address", (email: string) => ({ email: `other-${email}` })],
    ["the same address with a note", (email: string) => ({ email, note: "changed" })],
  ])("INV-05 reuse: a key sent again with %s answers 422, not the first reply", async (_name, changed) => {
    const [email, key] = [addr("reuse"), crypto.randomUUID()];
    expect((await post("/api/admin/invites", { email }, keyed(owner, key))).status).toBe(201);
    const again = await post("/api/admin/invites", changed(email), keyed(owner, key));
    expect([again.status, again.body.code]).toEqual([422, "idempotency_key_reused"]);
  });

  it("INV-05 replay: K1, then K2 for the same address, then K1 again never brings the first link back", async () => {
    const [email, k1, k2] = [addr("two"), crypto.randomUUID(), crypto.randomUUID()];
    const first = await post("/api/admin/invites", { email }, keyed(owner, k1));
    await post("/api/admin/invites", { email }, keyed(owner, k2));
    await post("/api/admin/invites", { email }, keyed(owner, k1));
    expect((await post("/api/invite/peek", { token: tokenOf(first.body.link) })).body.code).toBe("invite_dead");
  });

  it("AUTH-21 cap: an expired invite is not exempt, so recreating or resending it needs a free place, while a live reissue never does", async () => {
    const vars = { ...VARS, PREVIEW_INVITE_CAP: String((await usedNow()) + 1) };
    const [live, stale] = [addr("live"), addr("stale")];
    expect((await makeInvite(owner, live, { vars })).status).toBe(201);
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 22);
    await d1(
      "INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at, sends) VALUES (?, ?, ?, ?, 1, 2, 1)",
      id,
      await hex(id),
      stale,
      stale,
    );
    const [recreate, resend, reissue] = [
      await makeInvite(owner, stale, { vars }),
      await post(`/api/admin/invites/${id}/resend`, {}, { ...as(owner), vars }),
      await makeInvite(owner, live, { vars }),
    ];
    expect([recreate.body.code, resend.body.code, reissue.status]).toEqual(["invite_cap", "invite_cap", 201]);
  });

  it("AUTH-21 cap: parallel creates with one place left admit exactly one", async () => {
    const vars = { ...VARS, PREVIEW_INVITE_CAP: String((await usedNow()) + 1) };
    const got = await Promise.all([addr(), addr(), addr()].map((email) => makeInvite(owner, email, { vars })));
    expect(got.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it("INV-05 reissue: a create with a new key kills the codes issued through the old token", async () => {
    const email = addr("kill");
    const token = tokenOf((await makeInvite(owner, email)).body.link);
    const accepted = await post("/api/invite/accept", { token, turnstile: "t" });
    const code = codeOf(email);
    await makeInvite(owner, email);
    const done = await post("/api/invite/verify", { challengeId: accepted.body.challengeId, code });
    expect([done.status, done.body.code]).toEqual([410, "invite_dead"]);
  });

  it("INV-02 session: verify refuses a request signed in as another member, and creates no user", async () => {
    const email = addr("vsess");
    const token = tokenOf((await makeInvite(owner, email)).body.link);
    const accepted = await post("/api/invite/accept", { token, turnstile: "t" });
    const done = await post(
      "/api/invite/verify",
      { challengeId: accepted.body.challengeId, code: codeOf(email) },
      as((await member()).sid),
    );
    expect([done.status, done.body.code]).toEqual([403, "invite_refused"]);
    expect(await count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", email)).toBe(0);
  });

  it("AUTH-10 config: the public Turnstile site key and which providers are on are served, nothing else", async () => {
    const res = await api<J>("/api/auth/config", { vars: VARS, ip: freshIp() });
    expect([res.status, res.body]).toEqual([
      200,
      { turnstileSiteKey: VARS.TURNSTILE_SITE_KEY, providers: { google: false, microsoft: false } },
    ]);
  });
});

const BIND = "__Host-bloop_bind";
/** The caller's session (when given) and the ceremony's binder cookie, as the browser sends them back. */
const holding = (res: { headers: Headers }, sid?: string) => ({
  headers: {
    Cookie: [...(sid ? [`${SID}=${sid}`] : []), `${BIND}=${jar(res as unknown as Response)[BIND]}`].join("; "),
  },
});
const rejected = { status: 400, code: "passkey_invalid" };

const registerWith = async (m: { sid: string }, key: SoftKey, ceremony: Ceremony = {}, extra: object = {}) => {
  const opt = await post("/api/me/passkeys/options", {}, as(m.sid));
  const credential = await key.register(opt.body.options, ceremony);
  return post("/api/me/passkeys", { challengeId: opt.body.challengeId, credential, ...extra }, holding(opt, m.sid));
};
/** A member with this key registered. */
const enrolled = async (alg: Alg = -7) => {
  const [m, key] = [await member(), await softKey(alg)];
  expect((await registerWith(m, key)).status).toBe(201);
  return { m, key };
};
const signInOptions = () => post("/api/auth/passkey/options", {});
const signInWith = async (
  key: SoftKey,
  o: Ceremony & { counter?: number; next?: string; sid?: string; noBinder?: boolean; signWith?: SoftKey } = {},
) => {
  const opt = await signInOptions();
  const credential = await key.assert(opt.body.options, o);
  return post(
    "/api/auth/passkey/verify",
    { challengeId: opt.body.challengeId, credential, ...(o.next ? { next: o.next } : {}) },
    o.noBinder ? {} : holding(opt, o.sid),
  );
};

describe("passkeys", () => {
  beforeEach(() => clearDevMailbox());
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')"));

  const passkeysOf = (id: string) => count("SELECT count(*) AS n FROM passkey WHERE user_id = ?", id);
  const sessionsOf = (id: string) => count("SELECT count(*) AS n FROM phone_session WHERE user_id = ?", id);

  it("AUTH-11 register: the passkey is stored with its name, the device epoch moves, and the member is mailed", async () => {
    const m = await member();
    const res = await registerWith(m, await softKey(), {}, { name: "Work Laptop" });
    expect([res.status, res.body.name]).toEqual([201, "Work Laptop"]);
    const listed = await api<J[]>("/api/me/passkeys", { ...as(m.sid), vars: VARS, ip: freshIp() });
    expect(listed.body.map((p) => p.name)).toEqual(["Work Laptop"]);
    expect(await deviceEpoch(dbOf(env.DB), m.id)).toBe(1);
    expect(readDevMailbox(m.email).map((x) => x.subject)).toEqual(["A Passkey Was Added to Your bloop Account"]);
    // The epoch bump forgets known devices but not sessions: this device stays signed in, with a fresh device cookie.
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-bloop_dev="))).toBe(true);
    const me = await api<J>("/api/me", { ...as(m.sid), vars: VARS, ip: freshIp() });
    expect(me.body.signedIn).toBe(true);
  });

  it("AUTH-11 register: an admin's new passkey is mailed to every admin", async () => {
    const vars = { ...VARS, ADMIN_EMAILS: `${ADMIN_ADDRESS},second@example.test` };
    const a = await admin();
    const opt = await post("/api/me/passkeys/options", {}, { ...as(a.sid), vars });
    const credential = await (await softKey()).register(opt.body.options);
    const res = await post(
      "/api/me/passkeys",
      { challengeId: opt.body.challengeId, credential },
      { ...holding(opt, a.sid), vars },
    );
    expect(res.status).toBe(201);
    expect([ADMIN_ADDRESS, "second@example.test"].map((to) => readDevMailbox(to).length)).toEqual([1, 1]);
  });

  it("AUTH-11 register: a stale proof is reauth_required at the options and at the registration, and stores nothing", async () => {
    const m = await member();
    const stale = await session(m.id, Date.now() - DAY);
    expect((await post("/api/me/passkeys/options", {}, as(stale))).body.code).toBe("reauth_required");
    const opt = await post("/api/me/passkeys/options", {}, as(m.sid));
    const credential = await (await softKey()).register(opt.body.options);
    await d1("UPDATE phone_session SET reauth_at = ? WHERE id_hash = ?", Date.now() - DAY, await hex(m.sid));
    const res = await post("/api/me/passkeys", { challengeId: opt.body.challengeId, credential }, holding(opt, m.sid));
    expect([res.status, res.body.code, await passkeysOf(m.id)]).toEqual([401, "reauth_required", 0]);
    expect(readDevMailbox(m.email)).toEqual([]);
  });

  it("AUTH-12 register: a challenge works once; a second key on the same challenge is refused", async () => {
    const m = await member();
    const opt = await post("/api/me/passkeys/options", {}, as(m.sid));
    const send = async (key: SoftKey) =>
      post(
        "/api/me/passkeys",
        { challengeId: opt.body.challengeId, credential: await key.register(opt.body.options) },
        holding(opt, m.sid),
      );
    const [first, second] = [await send(await softKey()), await send(await softKey())];
    expect([first.status, second.status, second.body.code, await passkeysOf(m.id)]).toEqual([
      201,
      400,
      "passkey_invalid",
      1,
    ]);
  });

  it.each([
    ["no binder cookie", false],
    ["another browser's binder", true],
  ])("AUTH-12 binder: %s is passkey_invalid", async (_n, foreign) => {
    const m = await member();
    const [opt, other] = [
      await post("/api/me/passkeys/options", {}, as(m.sid)),
      await post("/api/me/passkeys/options", {}, as(m.sid)),
    ];
    const credential = await (await softKey()).register(opt.body.options);
    const headers = foreign ? holding(other, m.sid) : as(m.sid);
    const res = await post("/api/me/passkeys", { challengeId: opt.body.challengeId, credential }, headers);
    expect([res.status, res.body.code, await passkeysOf(m.id)]).toEqual([400, "passkey_invalid", 0]);
  });

  it("AUTH-12 owner: another member's challenge, and the same member's reauth challenge, cannot register a passkey", async () => {
    const [{ m: a }, b, key] = [await enrolled(), await member(), await softKey()];
    const opt = await post("/api/me/passkeys/options", {}, as(a.sid));
    const credential = await key.register(opt.body.options);
    const theirs = await post(
      "/api/me/passkeys",
      { challengeId: opt.body.challengeId, credential },
      {
        headers: { Cookie: `${SID}=${b.sid}; ${BIND}=${jar(opt as unknown as Response)[BIND]}` },
      },
    );
    const reauth = await post("/api/auth/passkey/options", { purpose: "reauth" }, as(a.sid));
    const wrongPurpose = await post(
      "/api/me/passkeys",
      {
        challengeId: reauth.body.challengeId,
        credential: await key.register({ challenge: reauth.body.options.challenge, rp: { id: "localhost" } }),
      },
      holding(reauth, a.sid),
    );
    expect([theirs.body.code, wrongPurpose.body.code, await passkeysOf(a.id), await passkeysOf(b.id)]).toEqual([
      "passkey_invalid",
      "passkey_invalid",
      1,
      0,
    ]);
  });

  it.each([
    ["another local port, as the file origin would be", { origin: "http://localhost:8788" }],
    ["another rpId", { rpId: "evil.example" }],
    ["no user verification", { uv: false }],
    ["a challenge the server did not make", { challenge: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }],
  ])("AUTH-12 register: %s is passkey_invalid and stores nothing", async (_n, ceremony) => {
    const m = await member();
    const res = await registerWith(m, await softKey(), ceremony);
    expect([res.status, res.body.code, await passkeysOf(m.id)]).toEqual([400, "passkey_invalid", 0]);
  });

  it.each([
    [
      "no extension results and no attachment",
      { clientExtensionResults: undefined, authenticatorAttachment: undefined },
    ],
    [
      "extension results and a roaming attachment",
      { clientExtensionResults: { credProps: { rk: true } }, authenticatorAttachment: "cross-platform" },
    ],
  ])("AUTH-11 lenient: a browser posting %s still registers", async (_n, shape) => {
    const m = await member();
    const opt = await post("/api/me/passkeys/options", {}, as(m.sid));
    const credential = { ...(await (await softKey()).register(opt.body.options)), ...shape };
    const res = await post("/api/me/passkeys", { challengeId: opt.body.challengeId, credential }, holding(opt, m.sid));
    expect(res.status).toBe(201);
  });

  it.each([
    [-7, 201, 200],
    [-257, 201, 200],
    [-35, 400, 400],
  ] as const)(
    "AUTH-12 algorithms: COSE %s registers as %s and signs in as %s; only ES256 and RS256 are accepted",
    async (alg, registered, signed) => {
      const [m, key] = [await member(), await softKey(alg)];
      expect((await registerWith(m, key)).status).toBe(registered);
      expect((await signInWith(key)).status).toBe(signed);
    },
  );

  it.each([
    ["/account", "/account"],
    [undefined, "/library"],
  ])(
    "AUTH-12 passkey sign-in: replaces the presented session, marks it passkey:<id>, and next=%s goes to %s",
    async (next, to) => {
      const { m, key } = await enrolled();
      const done = await signInWith(key, { ...(next ? { next } : {}), sid: m.sid });
      expect([done.status, done.body]).toEqual([200, { signedIn: true, next: to }]);
      const cookies = done.headers.getSetCookie();
      expect(cookies.some((c) => c.startsWith("__Host-bloop_sid="))).toBe(true);
      expect(cookies.some((c) => c.startsWith("__Host-bloop_dev="))).toBe(true);
      expect(await d1("SELECT 1 FROM phone_session WHERE id_hash = ?", await hex(m.sid))).toEqual([]);
      const fresh = await d1("SELECT method FROM phone_session WHERE id_hash = ?", await hex(sessionOf(done)));
      expect(fresh[0]?.method).toBe(`passkey:${key.id}`);
      const stored = await d1("SELECT sign_count, last_used_at FROM passkey WHERE id = ?", key.id);
      expect([stored[0]?.sign_count, typeof stored[0]?.last_used_at]).toEqual([1, "number"]);
    },
  );

  it("AUTH-12 passkey sign-in: an assertion works once", async () => {
    const { key } = await enrolled();
    const opt = await signInOptions();
    const body = { challengeId: opt.body.challengeId, credential: await key.assert(opt.body.options) };
    const [first, second] = [
      await post("/api/auth/passkey/verify", body, holding(opt)),
      await post("/api/auth/passkey/verify", body, holding(opt)),
    ];
    expect([first.status, second.status, second.body.code]).toEqual([200, 400, "passkey_invalid"]);
  });

  it.each([
    ["another local port, as the file origin would be", { origin: "http://localhost:8788" }],
    ["another rpId", { rpId: "evil.example" }],
    ["no user verification", { uv: false }],
    ["no binder cookie", { noBinder: true }],
  ])("AUTH-12 passkey sign-in: %s is passkey_invalid, with no session and no cookie", async (_n, ceremony) => {
    const { m, key } = await enrolled();
    const res = await signInWith(key, ceremony);
    expect([res.status, res.body.code, res.headers.getSetCookie(), await sessionsOf(m.id)]).toEqual([
      400,
      "passkey_invalid",
      [],
      1,
    ]);
  });

  it("AUTH-12 passkey sign-in: a key that signs for another credential id, an unregistered key, and a counter that went back are refused", async () => {
    const [{ key, m }, stranger] = [await enrolled(), await softKey()];
    expect((await signInWith(key, { counter: 5 })).status).toBe(200);
    const results = [
      await signInWith(key, { counter: 3 }),
      await signInWith(key, { counter: 6, signWith: stranger }),
      await signInWith(stranger),
    ];
    expect(results.map((r) => [r.status, r.body.code])).toEqual(
      [rejected, rejected, rejected].map((r) => [r.status, r.code]),
    );
    expect(await sessionsOf(m.id)).toBe(2);
  });

  it.each([["suspended", (id: string) => d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", id)]])(
    "AUTH-12 passkey sign-in: a member who is %s is refused like any bad assertion",
    async (_n, change) => {
      const { m, key } = await enrolled();
      await change(m.id);
      const res = await signInWith(key);
      expect([res.status, res.body.code, res.headers.getSetCookie()]).toEqual([400, "passkey_invalid", []]);
    },
  );

  it("AUTH-12 reauth by passkey: the member's own credential makes a fresh proof, keeps the public id and marks the method", async () => {
    const { m, key } = await enrolled();
    const stale = await session(m.id, Date.now() - DAY);
    const [before] = await d1("SELECT public_id FROM phone_session WHERE id_hash = ?", await hex(stale));
    const opt = await post("/api/auth/passkey/options", { purpose: "reauth" }, as(stale));
    expect(opt.body.options.allowCredentials.map((c: J) => c.id)).toEqual([key.id]);
    const done = await post(
      "/api/me/reauth/passkey",
      { challengeId: opt.body.challengeId, credential: await key.assert(opt.body.options) },
      holding(opt, stale),
    );
    expect([done.status, done.body]).toEqual([200, { reauthed: true }]);
    const [after] = await d1(
      "SELECT public_id, method, reauth_at FROM phone_session WHERE id_hash = ?",
      await hex(sessionOf(done)),
    );
    expect([after?.public_id, after?.method, (after?.reauth_at as number) > Date.now() - 60_000]).toEqual([
      before?.public_id,
      `passkey:${key.id}`,
      true,
    ]);
    expect(await d1("SELECT 1 FROM phone_session WHERE id_hash = ?", await hex(stale))).toEqual([]);
  });

  it("AUTH-12 reauth by passkey: another member's credential, even validly signed, proves nothing", async () => {
    const [{ m: a, key: keyA }, { key: keyB }] = [await enrolled(), await enrolled()];
    const sid = await session(a.id, Date.now() - DAY);
    const opt = await post("/api/auth/passkey/options", { purpose: "reauth" }, as(sid));
    const res = await post(
      "/api/me/reauth/passkey",
      { challengeId: opt.body.challengeId, credential: await keyB.assert(opt.body.options) },
      holding(opt, sid),
    );
    const [row] = await d1("SELECT method FROM phone_session WHERE id_hash = ?", await hex(sid));
    expect([res.status, res.body.code, row?.method]).toEqual([400, "passkey_invalid", "code"]);
    expect(keyA.id).not.toBe(keyB.id);
  });

  it("AUTH-11 reauth by code: a code mailed to the member makes a fresh proof, keeps the public id, and unlocks a C+R write", async () => {
    const m = await member();
    const stale = await session(m.id, Date.now() - DAY);
    const [before] = await d1("SELECT public_id FROM phone_session WHERE id_hash = ?", await hex(stale));
    const drop = () =>
      api(`/api/me/passkeys/x`, { method: "DELETE", body: {}, vars: VARS, ip: freshIp(), ...as(stale) });
    expect((await drop()).body).toMatchObject({ code: "reauth_required" });
    const asked = await post("/api/me/reauth/code/request", {}, as(stale));
    expect([asked.status, readDevMailbox(m.email).map((x) => x.subject)]).toEqual([
      202,
      ["Your bloop Confirmation Code"],
    ]);
    const done = await post(
      "/api/me/reauth/code/verify",
      { challengeId: asked.body.challengeId, code: codeOf(m.email) },
      as(stale),
    );
    expect([done.status, done.body]).toEqual([200, { reauthed: true }]);
    const [after] = await d1(
      "SELECT public_id, method, reauth_at FROM phone_session WHERE id_hash = ?",
      await hex(sessionOf(done)),
    );
    expect([after?.public_id, after?.method, (after?.reauth_at as number) > Date.now() - 60_000]).toEqual([
      before?.public_id,
      "code",
      true,
    ]);
    const fresh = sessionOf(done);
    const after2 = await api(`/api/me/passkeys/x`, {
      method: "DELETE",
      body: {},
      vars: VARS,
      ip: freshIp(),
      ...as(fresh),
    });
    expect(after2.status).toBe(404);
  });

  it("AUTH-11 reauth by code: another member's code does not reauth this session", async () => {
    const [a, b] = [await member(), await member()];
    const stale = await session(a.id, Date.now() - DAY);
    const asked = await post("/api/me/reauth/code/request", {}, as(b.sid));
    const res = await post(
      "/api/me/reauth/code/verify",
      { challengeId: asked.body.challengeId, code: codeOf(b.email) },
      as(stale),
    );
    const [row] = await d1("SELECT reauth_at FROM phone_session WHERE id_hash = ?", await hex(stale));
    expect([res.status, res.body.code, (row?.reauth_at as number) < Date.now() - HOUR]).toEqual([
      400,
      "code_invalid",
      true,
    ]);
  });
});

describe("AUTH-14 email change", () => {
  beforeEach(() => clearDevMailbox());

  const ask = (sid: string, email: string) => post("/api/me/email/request", { email }, as(sid));
  /** The whole change, from the member's session: the answer, and the revert token from the old address's mail. */
  const change = async (m: { sid: string; email: string }, to: string) => {
    const asked = await ask(m.sid, to);
    const done = await post(
      "/api/me/email/verify",
      { challengeId: asked.body.challengeId, code: codeOf(to) },
      as(m.sid),
    );
    const token = /#revert=([\w.-]+)/.exec(readDevMailbox(m.email).at(-1)?.text ?? "")?.[1] ?? "";
    return { done, token };
  };

  it("AUTH-14 change: the new address gets the code, the account moves, other devices sign out, this one stays, and the old address is told", async () => {
    const m = await member();
    const otherDevice = await session(m.id);
    const to = addr("new");
    const asked = await ask(m.sid, to);
    expect([asked.status, Object.keys(asked.body).sort()]).toEqual([202, ["challengeId", "ttlSeconds"]]);
    expect([readDevMailbox(m.email), readDevMailbox(to).map((x) => x.subject)]).toEqual([
      [],
      ["Confirm Your New Email for bloop"],
    ]);
    const done = await post(
      "/api/me/email/verify",
      { challengeId: asked.body.challengeId, code: codeOf(to) },
      as(m.sid),
    );
    expect([done.status, done.body]).toEqual([200, { email: to }]);
    expect(done.headers.getSetCookie().some((c) => c.startsWith("__Host-bloop_dev="))).toBe(true);
    const [row] = await d1("SELECT email, email_norm, device_epoch FROM app_user WHERE id = ?", m.id);
    expect(row).toEqual({ email: to, email_norm: to, device_epoch: 1 });
    expect(
      [
        await d1("SELECT 1 FROM phone_session WHERE id_hash = ?", await hex(m.sid)),
        await d1("SELECT 1 FROM phone_session WHERE id_hash = ?", await hex(otherDevice)),
      ].map((r) => r.length),
    ).toEqual([1, 0]);
    const notice = readDevMailbox(m.email);
    expect(notice.map((x) => x.subject)).toEqual(["Your bloop Email Was Changed"]);
    expect(notice[0]?.text).toContain(`${to.slice(0, 1)}•••@example.test`);
    const [revert] = await d1("SELECT expires_at FROM email_code WHERE user_id = ? AND purpose = 'email_revert'", m.id);
    expect(Math.abs((revert?.expires_at as number) - (Date.now() + 7 * DAY))).toBeLessThan(HOUR);
  });

  it.each([
    ["an address that is a member's", async () => (await member()).email, 0],
    [
      "a blocked address",
      async () => {
        const e = addr();
        await block(e);
        return e;
      },
      0,
    ],
    ["a free address", async () => addr(), 1],
  ])(
    "AUTH-14 request: %s gets the same 202 and the same row; mail leaves only for a free address",
    async (_n, make, mails) => {
      const m = await member();
      const to = await make();
      const res = await ask(m.sid, to);
      expect([res.status, Object.keys(res.body).sort()]).toEqual([202, ["challengeId", "ttlSeconds"]]);
      expect(readDevMailbox(to)).toHaveLength(mails);
      expect(
        await count("SELECT count(*) AS n FROM email_code WHERE user_id = ? AND purpose = 'email_change'", m.id),
      ).toBe(1);
    },
  );

  it("AUTH-14 fresh: request and verify both need a fresh proof, and a refused verify changes nothing", async () => {
    const m = await member();
    const to = addr("new");
    const asked = await ask(m.sid, to);
    await d1("UPDATE phone_session SET reauth_at = ? WHERE id_hash = ?", Date.now() - DAY, await hex(m.sid));
    const [again, done] = [
      await ask(m.sid, addr()),
      await post("/api/me/email/verify", { challengeId: asked.body.challengeId, code: codeOf(to) }, as(m.sid)),
    ];
    expect([again.body.code, done.body.code]).toEqual(["reauth_required", "reauth_required"]);
    expect((await d1("SELECT email_norm FROM app_user WHERE id = ?", m.id))[0]?.email_norm).toBe(m.email);
  });

  it("AUTH-14 owner: another member cannot finish this member's change", async () => {
    const [a, b] = [await member(), await member()];
    const to = addr("new");
    const asked = await ask(a.sid, to);
    const res = await post(
      "/api/me/email/verify",
      { challengeId: asked.body.challengeId, code: codeOf(to) },
      as(b.sid),
    );
    expect([res.status, res.body.code]).toEqual([400, "code_invalid"]);
    expect((await d1("SELECT email_norm FROM app_user WHERE id = ?", a.id))[0]?.email_norm).toBe(a.email);
  });

  it("AUTH-14 revert: the old address's link puts the address back, signs every device out, mails the old address, and works once", async () => {
    const m = await member();
    const to = addr("new");
    const { token } = await change(m, to);
    expect(token).not.toBe("");
    const back = await post("/api/email/revert", { token });
    expect([back.status, back.body]).toEqual([200, { reverted: true }]);
    expect((await d1("SELECT email_norm FROM app_user WHERE id = ?", m.id))[0]?.email_norm).toBe(m.email);
    expect(await count("SELECT count(*) AS n FROM phone_session WHERE user_id = ?", m.id)).toBe(0);
    expect(readDevMailbox(m.email).map((x) => x.subject)).toEqual([
      "Your bloop Email Was Changed",
      "Your bloop Email Is Back",
    ]);
    const again = await post("/api/email/revert", { token });
    expect([again.status, again.body.code]).toEqual([400, "code_invalid"]);
  });

  it("AUTH-14 chain: a second change waits for the first one's revert link, and after A to B to C the first link still restores A", async () => {
    const m = await member();
    const { token } = await change(m, addr("b"));
    expect((await ask(m.sid, addr("c"))).body.code).toBe("forbidden");
    // The state a second change would leave: its own revert code, and the address moved on.
    const issued = await issueCode(
      dbOf(env.DB),
      PEPPER_A,
      { purpose: "email_revert", emailNorm: addr("b"), newEmailNorm: addr("c"), userId: m.id },
      600,
    );
    expect(issued.limited).toBe(false);
    await d1("UPDATE app_user SET email = ?, email_norm = ? WHERE id = ?", addr("c"), addr("c"), m.id);
    const back = await post("/api/email/revert", { token });
    expect([back.status, (await d1("SELECT email_norm FROM app_user WHERE id = ?", m.id))[0]?.email_norm]).toEqual([
      200,
      m.email,
    ]);
  });

  it("AUTH-14 revert: every passkey is removed, one from before the change too, and none can sign in again", async () => {
    const m = await member();
    const [before, after] = [await softKey(), await softKey()];
    await registerWith(m, before);
    const { token } = await change(m, addr("new"));
    expect((await registerWith(m, after)).status).toBe(201);
    expect((await post("/api/email/revert", { token })).status).toBe(200);
    expect(await count("SELECT count(*) AS n FROM passkey WHERE user_id = ?", m.id)).toBe(0);
    expect([(await signInWith(before)).status, (await signInWith(after)).status]).toEqual([400, 400]);
    expect(readDevMailbox(m.email).at(-1)?.text).toContain("Every passkey on the account was removed");
  });
});
