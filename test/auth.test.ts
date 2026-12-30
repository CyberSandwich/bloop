// Sign-in, sessions, the token vault, account isolation, admin and the page gate. Project `graph`: FILE_SOURCE=graph,
// with a fake Entra token endpoint (a spy on the platform fetch; the Worker runs in this isolate).
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error: a text import, which the test bundler answers
import termsSource from "../content/terms.md?raw";
import { GIB } from "../public/js/shared/units.js";
import { deviceEpoch, isKnown, issueCode, newDeviceValue, verifyCode } from "../src/worker/auth/codes.ts";
import { dbOf } from "../src/worker/auth/db.ts";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { maskEmail } from "../src/worker/auth/email-norm.ts";
import { acceptStatements } from "../src/worker/auth/invites.ts";
import { type Member, requireStepUp } from "../src/worker/auth/member.ts";
import { Sessions } from "../src/worker/auth/sessions.ts";
import { type Refresh, Vault } from "../src/worker/auth/vault.ts";
import type { Config } from "../src/worker/config.ts";
import { hmacHex } from "../src/worker/ids.ts";
import { buildExport, takeSnapshot } from "../src/worker/library/export.ts";
import { mintPreview, verifyPreview } from "../src/worker/library/preview.ts";
import { libDbOf } from "../src/worker/library/store.ts";
import { adminRoutes } from "../src/worker/routes/admin.ts";
import { COSTLY_FLIPS } from "../src/worker/spend/caps.ts";
import { spendStub } from "../src/worker/spend/guard.ts";
import { type Alg, type Ceremony, type SoftKey, softKey } from "./authenticator.ts";
import {
  admin,
  api,
  call,
  claim,
  cookie,
  DEMO_IDS,
  d1,
  fetchLink,
  freshIp,
  hex,
  later,
  logs,
  member,
  pick,
  problemOf,
  request,
  screen,
  session,
  setLaunchMode,
} from "./harness.ts";

const TID = "11111111-2222-3333-4444-555555555555";
const AUTHORITY = "http://127.0.0.1:9";
const [DAY, HOUR] = [86_400_000, 3_600_000];
const [SID, OAUTH, BIND] = ["__Host-bloop_sid", "__Host-bloop_oauth", "__Host-bloop_bind"];
const PASSKEY =
  "INSERT INTO passkey (id, user_id, public_key, sign_count, backed_up, name, created_at) VALUES (?, ?, x'00', 0, 1, 'Passkey', ?)";
const keyOf = (byte: number) => btoa(String.fromCharCode(...new Uint8Array(32).fill(byte)));
const refusing = { limit: async () => ({ success: false }) } as never;

const url64 = (text: string) => btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const b64 = (o: unknown) => url64(JSON.stringify(o));
const unknownPath = () => api("/api/no-such-path");
const count = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0]?.n as number;
const users = (email: string) => count("SELECT count(*) AS n FROM app_user WHERE email_norm = ?", email);
const emailOf = async (id: string) => (await d1("SELECT email_norm FROM app_user WHERE id = ?", id))[0]?.email_norm;

/** The Turnstile siteverify stand-in: the action the next token claims. */
const siteverify = { action: "signin" };

/** What the fake token endpoint answers next: it redeems only this app's code grant with the authorize request's verifier. */
const idp = { nonce: "", challenge: "", claims: {} as Record<string, unknown> };

beforeEach(async () => {
  idp.claims = {};
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      const ok = ((init as RequestInit).body as FormData).get("response") !== "bad-token";
      const answer = ok ? { success: true, hostname: "localhost", action: siteverify.action } : { success: false };
      return Response.json(answer);
    }
    if (!url.startsWith(AUTHORITY)) return real(input, init);
    const q = new URLSearchParams(String(init?.body ?? ""));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(q.get("code_verifier") ?? ""));
    const grant = [q.get("grant_type"), q.get("client_secret"), url64(String.fromCharCode(...new Uint8Array(digest)))];
    if (JSON.stringify(grant) !== JSON.stringify(["authorization_code", `app-${"c".repeat(12)}`, idp.challenge])) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const [iat, oid] = [Math.floor(Date.now() / 1000), `oid-${crypto.randomUUID()}`];
    const who = { iss: `${AUTHORITY}/${TID}/v2.0`, aud: "client-id-1", sub: "sub-1", tid: TID, oid };
    const claims = { ...who, preferred_username: "someone@example.test", nonce: idp.nonce, iat, exp: iat + 3600 };
    const id_token = `${b64({ alg: "RS256" })}.${b64({ ...claims, ...idp.claims })}.c2ln`;
    const tokens = { token_type: "Bearer", access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 };
    return Response.json({ ...tokens, scope: "openid Files.Read", id_token });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const jar = (res: { headers: Headers }): Record<string, string> =>
  Object.fromEntries(res.headers.getSetCookie().map((c) => (c.split(";")[0] as string).split(/=(.*)/s).slice(0, 2)));
const sessionOf = (res: { headers: Headers }) => jar(res)[SID] as string;
const hit = async (path: string, headers: Record<string, string> = {}) => {
  const res = await fetchLink(`http://localhost:8787${path}`, { headers });
  await res.clone().text();
  return res;
};

async function start(vars?: Record<string, string>) {
  const res = vars ? await call(request("/auth/start"), vars) : await hit("/auth/start");
  const location = new URL(res.headers.get("Location") as string);
  return { res, location, oauth: jar(res)[OAUTH] as string, state: location.searchParams.get("state") as string };
}
type Started = Awaited<ReturnType<typeof start>>;

async function signIn(claims: Record<string, unknown> = {}, presenting?: string) {
  const s = await start();
  idp.nonce = s.location.searchParams.get("nonce") as string;
  idp.challenge = s.location.searchParams.get("code_challenge") as string;
  idp.claims = claims;
  const Cookie = [`${OAUTH}=${s.oauth}`, ...(presenting ? [`${SID}=${presenting}`] : [])].join("; ");
  const res = await hit(`/auth/callback?code=auth-code&state=${s.state}`, { Cookie });
  return { res, session: jar(res)[SID] as string };
}
const me = async (value?: string) => (await api<{ signedIn: boolean }>("/api/me", value ? cookie(value) : {})).body;
const signedIn = async (...values: string[]) => {
  const out: boolean[] = [];
  for (const value of values) out.push((await me(value)).signedIn);
  return out;
};

describe("sign-in, sessions and cookies", () => {
  it("AUTH-06 scope and AUTH-05 cookie: the authorize redirect holds exactly ENTRA_SCOPES, PKCE S256, state and nonce, sealed in a __Host- cookie; session mode drops offline_access", async () => {
    const { res, location, oauth, state } = await start();
    const q = Object.fromEntries(location.searchParams);
    const authorize = "http://127.0.0.1:9/organizations/oauth2/v2.0/authorize";
    expect([res.status, location.origin + location.pathname]).toEqual([302, authorize]);
    expect(q).toMatchObject({ scope: "openid offline_access Files.Read", code_challenge_method: "S256" });
    expect(q.redirect_uri).toBe("http://localhost:8787/auth/callback");
    const random = [String(q.state).length > 20, String(q.nonce).length > 20];
    expect([...random, "client_secret" in q]).toEqual([true, true, false]);
    const raw = res.headers.getSetCookie();
    const [pair, ...attrs] = (raw[0] as string).split("; ");
    expect([raw.length, pair]).toEqual([1, expect.stringMatching(/^__Host-bloop_oauth=[A-Za-z0-9_-]+$/)]);
    expect(attrs.sort()).toEqual(["HttpOnly", "Max-Age=600", "Path=/", "SameSite=Lax", "Secure"]);
    expect(atob(oauth.replaceAll("-", "+").replaceAll("_", "/"))).not.toContain(state);
    expect((await start({ TOKEN_MODE: "session" })).location.searchParams.get("scope")).toBe("openid Files.Read");
  });

  const tampered = (s: Started) => `${s.oauth.slice(0, -2)}${s.oauth.endsWith("AA") ? "BB" : "AA"}`;
  it.each([
    ["no oauth cookie", () => ({ query: "code=x&state=y" })],
    ["a wrong state", (s: Started) => ({ query: "code=x&state=attacker", sealed: s.oauth })],
    ["a missing state", (s: Started) => ({ query: "code=x", sealed: s.oauth })],
    ["a tampered cookie", (s: Started) => ({ query: `code=x&state=${s.state}`, sealed: tampered(s) })],
    ["a sign-in 601 s old", (s: Started) => ({ query: `code=x&state=${s.state}`, sealed: s.oauth, ms: 601_000 })],
  ])("AUTH-03 state: %s gives 400 and sets no cookie", async (_name, build) => {
    const { query, sealed, ms } = build(await start()) as { query: string; sealed?: string; ms?: number };
    if (ms) later(ms);
    const res = await hit(`/auth/callback?${query}`, sealed ? { Cookie: `${OAUTH}=${sealed}` } : {});
    expect([res.status, res.headers.getSetCookie()]).toEqual([400, []]);
  });

  it.each([
    ["an issuer naming another tenant", { iss: `${AUTHORITY}/99999999-8888-7777-6666-555555555555/v2.0` }],
    ["an issuer on another host", { iss: `https://evil.example/${TID}/v2.0` }],
    ["a tid that is not a GUID", { tid: "not-a-guid", iss: `${AUTHORITY}/not-a-guid/v2.0` }],
    ["no oid", { oid: undefined }],
  ])("AUTH-04 iss: %s gives 401 and no session", async (_name, claims) => {
    const { res, session: value } = await signIn(claims);
    expect([res.status, value]).toEqual([401, undefined]);
  });

  it("AUTH-05 cookie: a good callback sets one session cookie with the attributes, clears the oauth cookie, stores only the SHA-256", async () => {
    const { res, session: value } = await signIn();
    const raw = res.headers.getSetCookie();
    expect([res.status, res.headers.get("Location"), raw.length]).toEqual([302, "/a", 2]);
    const [pair, ...attrs] = (raw.find((c) => c.startsWith(`${SID}=`)) as string).split("; ");
    expect(pair).toMatch(/^__Host-bloop_sid=[A-Za-z0-9_-]{43}$/);
    expect(attrs.sort()).toEqual(["HttpOnly", "Max-Age=7776000", "Path=/", "SameSite=Lax", "Secure"]);
    expect(raw).toContain("__Host-bloop_oauth=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax");
    const digest = await hex(value);
    const stored = await d1("SELECT id_hash FROM phone_session WHERE id_hash IN (?, ?)", digest, value);
    expect([stored, (await me(value)).signedIn]).toEqual([[{ id_hash: digest }], true]);
  });

  it("AUTH-05 cookie: 30 days idle ends a session, a use keeps it alive, 90 days ends it however often it is used", async () => {
    const [idle, used] = [(await signIn()).session, (await signIn()).session];
    const aliveIn = async (days: number, value: string) => {
      later(days * DAY);
      return (await me(value)).signedIn;
    };
    const seen = [await aliveIn(20, used), await aliveIn(20, idle), await aliveIn(0, used)];
    seen.push(await aliveIn(20, used), await aliveIn(25, used), await aliveIn(6, used));
    expect(seen).toEqual([true, false, true, true, true, false]);
  });

  it("AUTH-08 rotate: signing in again replaces the presented session; a planted pre-auth value is never adopted", async () => {
    const first = (await signIn()).session;
    const second = (await signIn({}, first)).session;
    const planted = (await member()).sid;
    const victim = (await signIn({}, planted)).session;
    expect(await signedIn(first, second, planted, victim)).toEqual([false, true, false, true]);
  });
});

describe("the token vault", () => {
  const grant = { refreshToken: "refresh-secret-1", accessToken: "access-secret-1", scope: "openid Files.Read" };
  const noRefresh: Refresh = () => Promise.reject(new Error("refresh must not be called"));
  const vaultOf = (keys: Record<string, string>, current: string) =>
    new Vault(dbOf(env.DB), { keys, current }, () => Date.now());
  const hexOf = (v: unknown) => JSON.stringify(v instanceof ArrayBuffer ? [...new Uint8Array(v)] : v);
  const stored = async (vault: Vault) => {
    const id = (await member()).id;
    await vault.store(id, { ...grant, accessExpiresAt: Date.now() + HOUR });
    return id;
  };

  it("AUTH-01 vault: ciphertext only at rest; a row copied to another user, a tampered ciphertext or wrapped key, an unknown kid all fail", async () => {
    const vault = vaultOf({ k1: keyOf(1) }, "k1");
    const a = await stored(vault);
    const [row] = await d1("SELECT * FROM token_grant WHERE user_id = ?", a);
    const dump = JSON.stringify(Object.values(row as object).map(hexOf));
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
      const id = await stored(vault);
      await d1(`UPDATE token_grant SET ${column} = x'00' || substr(${column}, 2) WHERE user_id = ?`, id);
      await expect(vault.accessToken(id, noRefresh), column).rejects.toThrow();
    }
    const unknownKid = vaultOf({ k9: keyOf(2) }, "k9").accessToken(await stored(vault), noRefresh);
    await expect(unknownKid).rejects.toThrow(/unknown KEK/);
  });

  it("AUTH-02 cas: concurrent refreshes leave one consistent row and both callers a working token", async () => {
    const vault = vaultOf({ k1: keyOf(1) }, "k1");
    const u = await stored(vault);
    later(2 * HOUR);
    let n = 1;
    const refresh: Refresh = async () => {
      n += 1;
      await Promise.resolve();
      return { ok: true, accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresAt: Date.now() + 3 * HOUR };
    };
    const results = await Promise.all([vault.accessToken(u, refresh), vault.accessToken(u, refresh)]);
    expect(await d1("SELECT version FROM token_grant WHERE user_id = ?", u)).toEqual([{ version: 2 }]);
    const now = await vault.accessToken(u, noRefresh);
    expect(results).toEqual([now, now]);
  });
});

describe("sign-out, disconnect and account writes", () => {
  const write = (path: string, value: string, method = "POST") => api(path, { method, body: {}, ...cookie(value) });
  const cookieNames = (res: { headers: Headers }) => res.headers.getSetCookie().map((c) => c.split("=")[0]);

  it("AUTH-07 disconnect: deletes the grant and every session of the user and writes grant.deleted", async () => {
    const oid = `oid-${crypto.randomUUID()}`;
    const [a, b] = [(await signIn({ oid })).session, (await signIn({ oid })).session];
    const [{ id }] = (await d1("SELECT id FROM app_user WHERE oid = ?", oid)) as [{ id: string }];
    const grants = () => count("SELECT count(*) AS n FROM token_grant WHERE user_id = ?", id);
    expect([await grants(), (await write("/api/me/disconnect", a)).status]).toEqual([1, 200]);
    expect([...(await signedIn(a, b)), await grants()]).toEqual([false, false, 0]);
    const types = (await d1("SELECT type FROM audit_event WHERE session_id = ?", `user:${id}`)).map((r) => r.type);
    expect(types).toEqual(expect.arrayContaining(["grant.created", "grant.deleted"]));
  });

  it("AUTH-13 signout-all: ends every session of the member and clears the device cookie; a plain sign-out keeps the device", async () => {
    const [m, other] = [await member(), await member()];
    const second = await session(m.id);
    const res = await write("/api/me/signout-all", m.sid);
    expect([res.status, cookieNames(res)]).toEqual([200, [SID, "__Host-bloop_in", "__Host-bloop_dev"]]);
    expect(await signedIn(m.sid, second, other.sid)).toEqual([false, false, true]);
    expect(cookieNames(await write("/api/me/signout", other.sid))).toEqual([SID, "__Host-bloop_in"]);
  });

  it("AUTH-18 epoch: a device value minted before sign out everywhere, a passkey removal or a deletion request is refused after it; a plain sign-out keeps it", async () => {
    const pepper = "p".repeat(32);
    const m = await member();
    const epoch = () => deviceEpoch(dbOf(env.DB), m.id);
    const known = async (value: string) => isKnown(value, pepper, m.id, await epoch());
    const mint = async () => newDeviceValue(pepper, m.id, await epoch());
    let device = await mint();
    expect(await known(device)).toBe(true);
    await write("/api/me/signout", m.sid);
    expect(await known(device)).toBe(true);

    const fresh = await session(m.id);
    await d1(PASSKEY, "cred-1", m.id, 0);
    const remove = async (id: string) => (await write(`/api/me/passkeys/${id}`, fresh, "DELETE")).status;
    expect([await remove("cred-2"), await known(device)]).toEqual([404, true]);
    expect([await remove("cred-1"), await known(device)]).toEqual([204, false]);

    device = await mint();
    expect([(await write("/api/me/signout-all", fresh)).status, await known(device)]).toEqual([200, false]);

    device = await mint();
    expect([(await write("/api/me", await session(m.id), "DELETE")).status, await known(device)]).toEqual([200, false]);
    expect(await d1("SELECT status FROM app_user WHERE id = ?", m.id)).toEqual([{ status: "deleting" }]);
  });

  it.each([
    ["POST", "/api/me/signout"],
    ["POST", "/api/me/signout-all"],
    ["POST", "/api/me/disconnect"],
    ["DELETE", "/api/me"],
  ])("AUTH-15 csrf: %s %s needs the Origin, a JSON body, no unknown key and a session", async (method, path) => {
    const m = await member();
    const c = cookie(m.sid);
    const send = async (o: Record<string, unknown>) => {
      const res = await api<{ code?: string }>(path, { method, body: {}, ...c, ...o });
      return [res.status, res.body.code];
    };
    expect(await send({ origin: "https://evil.example" })).toEqual([403, "forbidden_origin"]);
    expect(await send({ origin: null })).toEqual([403, "forbidden_origin"]);
    expect((await send({ headers: { ...c.headers, "Sec-Fetch-Site": "cross-site" } }))[0]).toBe(403);
    expect((await send({ contentType: "text/plain" }))[0]).toBe(415);
    expect((await send({ body: { extra: 1 } }))[0]).toBe(400);
    expect((await send({ headers: {} }))[1]).toBe("auth_required");
    expect((await me(m.sid)).signedIn).toBe(true);
    expect(await d1("SELECT status FROM app_user WHERE id = ?", m.id)).toEqual([{ status: "active" }]);
  });
});

describe("AUTH-09 email codes", () => {
  const PEPPER = "p".repeat(32);
  const issued = async () => {
    const emailNorm = `c${crypto.randomUUID()}@example.test`;
    const r = await issueCode(dbOf(env.DB), PEPPER, { purpose: "signin", emailNorm }, 600);
    if (r.limited) throw new Error("limited");
    return r;
  };
  const verify = (r: { challengeId: string; code: string }, code = r.code) =>
    verifyCode(dbOf(env.DB), PEPPER, { id: r.challengeId, purpose: "signin", code }, Date.now());

  it("AUTH-09 attempts: 10 parallel wrong guesses leave attempts at 5, and the right code on the 6th is refused", async () => {
    const r = await issued();
    const wrong = String((Number(r.code) + 1) % 1_000_000).padStart(6, "0");
    const results = await Promise.all(Array.from({ length: 10 }, () => verify(r, wrong)));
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
  const NOW = 1_800_000_000_000;
  const passkey = async (userId: string, age: number) => {
    const id = crypto.randomUUID();
    await d1(PASSKEY, id, userId, NOW - age);
    return `passkey:${id}`;
  };
  /** The step-up answer for this session method at NOW: null passes, else the problem code. */
  type StepOptions = { admin?: boolean; reauthAt?: number; relax?: boolean };
  const step = async (userId: string, method: string, o: StepOptions = {}) => {
    const proof = { hash: "h", publicId: null, reauthAt: o.reauthAt ?? NOW, method };
    const who = { userId, admin: o.admin ?? true, session: proof } as Member;
    const res = await requireStepUp(who, dbOf(env.DB), { account: { reauthSeconds: 600 } } as Config, NOW, o.relax);
    return res ? (await problemOf(res)).code : null;
  };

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
    const expected = `blocks breakers/reset invites invites/:id invites/:id/resend members members/:id/close members/:id/email members/:id/hold members/:id/quota members/:id/release members/:id/suspend members/:id/unsuspend
      reports reports/:id/enable reports/:id/hold reports/:id/nca reports/:id/release reports/:id/resolve settings/:key spend status stop view`;
    expect(paths.sort()).toEqual(expected.split(/\s+/).map((p) => `/api/admin/${p}`));
    const unknown = await unknownPath();
    expect(unknown.status).toBe(404);
    const [plain, owner] = [await member(), await admin()];
    const asks: Record<string, unknown>[] = [
      { ...cookie(plain.sid) },
      {},
      { ...cookie(plain.sid), origin: "https://evil.example" },
      { ...cookie(plain.sid), contentType: "text/plain" },
      { ...cookie(plain.sid), vars: { RL_ADMIN: refusing, RL_MEMBER_IP: refusing }, ip: freshIp() },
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
    const [owner, other] = [(await admin()).id, (await member()).id];
    const old = await passkey(owner, 30 * DAY);
    expect([await step(owner, old), await step(owner, await passkey(owner, DAY))]).toEqual([null, null]);
    const young = [await passkey(owner, DAY - 1), await passkey(other, 30 * DAY)];
    for (const method of ["code", ...young, "passkey:removed", "passkey:"]) {
      expect(await step(owner, method), method).toBe("reauth_required");
    }
    const stale = await step(owner, old, { reauthAt: NOW - 601_000 });
    expect([stale, await step(owner, old, { admin: false })]).toEqual(["reauth_required", "not_found"]);
  });

  it("SITE-10 step-up: the relaxed age still needs this member's passkey, a passkey proof and a fresh one", async () => {
    const owner = (await admin()).id;
    const young = await passkey(owner, 1000);
    const relaxed = (method: string, reauthAt = NOW) => step(owner, method, { relax: true, reauthAt });
    const got = [await relaxed(young), await relaxed("code"), await relaxed(`passkey:${crypto.randomUUID()}`)];
    got.push(await relaxed(young, NOW - 601_000));
    expect(got).toEqual([null, "reauth_required", "reauth_required", "reauth_required"]);
  });

  it.each([
    ["off", {}, "reauth_required"],
    ["on and local", { vars: { DEV_LOCAL: "1" } }, null],
    ["on and a non-loopback client", { vars: { DEV_LOCAL: "1" }, ip: "203.0.113.7" }, "reauth_required"],
  ])("SITE-10 step-up: DEV_LOCAL %s answers a passkey registered a minute ago with %s", async (_name, ask, code) => {
    const res = await view((await admin({ passkeyAge: 60_000 })).sid, ask);
    expect((res.body as { code?: string }).code ?? null).toBe(code);
  });

  it("AUTH-16 members paging: pages by a validated keyset cursor, so members tied on created_at are each listed once", async () => {
    const owner = await admin();
    // 105 members sharing one created_at: only the id breaks the tie between pages.
    for (let i = 0; i < 105; i++) await member(undefined, { created_at: 9_000_000_000_000 });
    const list = (after?: string) =>
      api<{ members: { id: string }[]; next: string | null }>(
        `/api/admin/members${after === undefined ? "" : `?after=${encodeURIComponent(after)}`}`,
        cookie(owner.sid),
      );
    const seen: string[] = [];
    for (let page = await list(); ; page = await list(page.body.next ?? "")) {
      seen.push(...page.body.members.map((m) => m.id));
      if (!page.body.next) break;
    }
    const [total] = await d1("SELECT count(*) AS n FROM app_user WHERE email_norm IS NOT NULL");
    expect([new Set(seen).size, seen.length]).toEqual([total?.n, total?.n]);
    for (const bad of ["", "x", "1.short", "-1.AAAAAAAAAAAAAAAAAAAAAA", "1.AAAAAAAAAAAAAAAAAAAAAA'--"]) {
      expect((await list(bad)).status, bad).toBe(400);
    }
  });

  it("OSA-05 admin view: the admin_action row is written before the cookie; a refused call writes none", async () => {
    const owner = await admin();
    const actions = () => count("SELECT count(*) AS n FROM admin_action");
    const before = await actions();
    expect([(await view((await member()).sid)).status, await actions()]).toEqual([404, before]);
    const on = await view(owner.sid, { body: { open: true, reason: "check open" } });
    expect(on.body).toEqual({ viewing: true });
    expect(on.headers.getSetCookie()[0]).toMatch(/^__Host-bloop_view=open; Max-Age=28800; Path=\/; Secure; HttpOnly;/);
    const [last] = await d1("SELECT action, admin_user_id, reason FROM admin_action ORDER BY id DESC LIMIT 1");
    expect(last).toEqual({ action: "view.open", admin_user_id: owner.id, reason: "check open" });
  });

  it("OSA-05 suspend: the log row and the change are one batch: a failed log undoes the change, a refused change logs nothing", async () => {
    const [owner, target] = [await admin(), await member()];
    const suspend = (id = target.id) =>
      api(`/api/admin/members/${id}/suspend`, { body: { reason: "abuse report" }, ...cookie(owner.sid) });
    const logged = () => d1("SELECT action, admin_user_id, reason FROM admin_action WHERE action = 'member.suspend'");
    const suspendedAt = async () =>
      (await d1("SELECT suspended_at FROM app_user WHERE id = ?", target.id))[0]?.suspended_at;
    const earlier = (await logged()).length;
    await d1("CREATE TRIGGER no_log BEFORE INSERT ON admin_action BEGIN SELECT RAISE(ABORT, 'no log'); END");
    try {
      await suspend().catch(() => null);
    } finally {
      await d1("DROP TRIGGER no_log");
    }
    expect([await suspendedAt(), (await logged()).length]).toEqual([null, earlier]);
    expect([(await suspend()).status, (await suspendedAt()) !== null]).toEqual([200, true]);
    // Already suspended, and an admin address: refused, nothing written.
    expect([(await suspend()).status, (await suspend(owner.id)).status]).toEqual([400, 403]);
    const row = { action: "member.suspend", admin_user_id: owner.id, reason: "abuse report" };
    expect((await logged()).slice(earlier)).toEqual([row]);
  });

  it("OSA-05 change address: logged with its reason, every session and passkey ends, both addresses are told, a taken one is refused", async () => {
    const [owner, target, other] = [await admin(), await member(), await member()];
    const [next, lost] = [`new-${target.email}`, target.email];
    const change = (email: string) =>
      api(`/api/admin/members/${target.id}/email`, {
        body: { email, reason: "mailbox gone" },
        vars: VARS,
        ...cookie(owner.sid),
      });
    const state = async () => [
      (await d1("SELECT email_norm FROM app_user WHERE id = ?", target.id))[0]?.email_norm,
      (await d1("SELECT 1 FROM phone_session WHERE user_id = ?", target.id)).length,
    ];
    const logged = () =>
      d1("SELECT admin_user_id, reason FROM admin_action WHERE action = 'member.email' AND target_id = ?", target.id);
    clearDevMailbox();
    expect([(await change(other.email)).status, (await change(ADMIN_ADDRESS)).status]).toEqual([409, 403]);
    expect([await state(), await logged()]).toEqual([[lost, 1], []]);

    expect((await change(await blocked())).status).toBe(403);

    for (const [what, body] of [
      ["email", { email: next, reason: "x" }],

      ["quota", { quotaBytes: 10 * GIB, reason: "x" }],

      ["close", { reason: "x" }],
    ] as const) {
      const res = await api(`/api/admin/members/${owner.id}/${what}`, { body, vars: VARS, ...cookie(owner.sid) });

      expect(res.status, what).toBe(403);
    }

    await d1(
      "INSERT INTO oidc_identity (id, provider, issuer, subject, user_id, created_at) VALUES (?1, 'google', 'i', ?1, ?1, 0)",

      target.id,
    );

    const revert = await issueCode(
      dbOf(env.DB),

      PEPPER_A,

      { purpose: "email_revert", emailNorm: `old-${lost}`, newEmailNorm: lost, userId: target.id },

      600,
    );

    if (revert.limited) throw new Error("limited");

    await d1(
      "INSERT INTO passkey (id, user_id, public_key, sign_count, backed_up, name, created_at) VALUES (?, ?, x'00', 0, 1, 'P', 0)",
      target.id,
      target.id,
    );
    expect((await change(next.toUpperCase())).body).toEqual({ id: target.id, email: next, mailed: true });

    expect((await post("/api/email/revert", { token: `${revert.challengeId}.${revert.code}` })).status).not.toBe(200);

    expect(await d1("SELECT 1 FROM oidc_identity WHERE user_id = ?", target.id)).toEqual([]);

    expect(await state()).toEqual([next, 0]);
    expect(await d1("SELECT 1 FROM passkey WHERE user_id = ?", target.id)).toEqual([]);
    const moved = `${maskEmail(lost)} -> ${maskEmail(next)}: mailbox gone`;

    expect(await logged()).toEqual([{ admin_user_id: owner.id, reason: moved }]);

    await vi.waitFor(() => expect([readDevMailbox(lost).length, readDevMailbox(next).length]).toEqual([1, 1]));
  });

  it("OSA-05 change address: an admin's change overtaken by the member's own, or a revert by an admin's, changes nothing", async () => {
    const [owner, target] = [await admin(), await member()];

    const sessions = new Sessions(dbOf(env.DB));

    const [first, next] = [target.email, `next-${target.email}`];

    // The member moves first, keeping the session in hand.

    await sessions.changeEmail({ userId: target.id, from: first, to: next, keepHash: await hex(target.sid) });

    const left = () =>
      d1(
        "SELECT device_epoch, (SELECT count(*) FROM phone_session WHERE user_id = app_user.id) AS n FROM app_user WHERE id = ?",
        target.id,
      );

    const before = await left();

    const log = {
      at: 1,
      adminUserId: owner.id,
      action: "member.email",
      targetKind: "user",
      targetId: target.id,
      reason: "x",
    };

    const late = { userId: target.id, from: first, to: next, keepHash: null, dropPasskeys: true, log };

    expect(await sessions.changeEmail(late)).toBe(false);

    // A revert that read the epoch before something else moved the account.

    const stale = { userId: target.id, from: null, to: first, keepHash: null, dropPasskeys: true, epoch: -1 };

    expect(await sessions.changeEmail(stale)).toBe(false);

    expect(await left()).toEqual(before);

    expect(await d1("SELECT 1 FROM admin_action WHERE target_id = ?", target.id)).toEqual([]);
  });

  it("OSA-05 raise storage and close: each is logged with its reason, and a refused call writes neither", async () => {
    const [owner, target] = [await admin(), await member()];
    const act = (action: string, body: object) =>
      api(`/api/admin/members/${target.id}/${action}`, { body, ...cookie(owner.sid) });
    const row = async () => (await d1("SELECT quota_bytes, status FROM app_user WHERE id = ?", target.id))[0];
    const logged = () => d1("SELECT action, reason FROM admin_action WHERE target_id = ? ORDER BY id", target.id);
    expect((await act("quota", { quotaBytes: 1, reason: "low" })).status).toBe(400);
    expect([await row(), await logged()]).toEqual([{ quota_bytes: null, status: "active" }, []]);
    expect((await act("quota", { quotaBytes: 10 * GIB, reason: "big course" })).status).toBe(200);
    expect((await act("close", { reason: "left" })).status).toBe(200);
    expect((await act("close", { reason: "again" })).status).toBe(400);
    expect(await row()).toEqual({ quota_bytes: 10 * GIB, status: "deleting" });
    expect(await d1("SELECT 1 FROM phone_session WHERE user_id = ?", target.id)).toEqual([]);
    expect(await logged()).toEqual([
      { action: "member.quota", reason: `quota=${10 * GIB}: big course` },
      { action: "member.close", reason: "left" },
    ]);
  });

  it("OSA-05 unsuspend gives the suspended time back to every clock, so a pause never hastens a deletion", async () => {
    const owner = await admin();
    const due = Date.now() + 10 * DAY;
    const target = await member(undefined, { delete_after: due, suspended_at: Date.now() - 5 * DAY });
    const res = await api(`/api/admin/members/${target.id}/unsuspend`, { body: { reason: "x" }, ...cookie(owner.sid) });
    const [row] = await d1("SELECT suspended_at, delete_after FROM app_user WHERE id = ?", target.id);
    expect([res.status, row?.suspended_at]).toEqual([200, null]);
    expect(Number(row?.delete_after) - due).toBeGreaterThanOrEqual(5 * DAY - 1000);
  });

  /** Vars whose member limiter and D1 note, in order, which was touched. */
  function metered() {
    const seen: string[] = [];
    const limiter = {
      limit: async () => {
        seen.push("meter");
        return { success: true };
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
    return { seen, vars: { RL_MEMBER_IP: limiter, RL_UPLOAD_IP: limiter, DB: spy as never } };
  }

  it("AUTH-19 meter: every member and admin route, with a live or a forged cookie, spends an address limit before it touches D1", async () => {
    type Glob = { glob: (p: string, o: object) => object };
    const modules = Object.values((import.meta as unknown as Glob).glob("../src/worker/routes/*.ts", { eager: true }));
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
        const body = method === "GET" ? undefined : {};
        await api(path, { method, body, headers, ip: freshIp(), vars }).catch(() => 0);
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
  ] as const)("MODE-01 gate: every form of /open is the unknown 404 in %s (lockout %s)", async (mode, lockout) => {
    await setLaunchMode(mode, lockout);
    const unknown = await page("/no-such-page");
    expect(unknown.status).toBe(404);
    for (const form of ["/open/", "/open", "/Open/", "/OPEN/x", "/%6Fpen/", "//open/", "/./open/", "/%5Copen/"]) {
      const res = await page(form);
      expect([res.status, res.body], form).toEqual([404, unknown.body]);
    }
    expect((await page("/privacy")).status).toBe(200);
  });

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
    // A browser navigation to a member page is asked to sign in, uncached; /admin and the prompt's own file stay unknown.
    const browser = { headers: { Accept: "text/html" } };
    for (const base of ["/library", "/account"]) {
      const res = await page(base, undefined, browser);
      expect([res.status, res.headers.get("Cache-Control"), res.body], base).toEqual([
        403,
        "private, no-store",
        expect.stringContaining("Access Restricted"),
      ]);
    }
    for (const path of ["/admin", "/restricted"]) {
      const res = await page(path, undefined, browser);
      expect([res.status, res.body], path).toEqual([404, unknown.body]);
    }
    await setLaunchMode("open");
    expect((await page("/library")).status).toBe(200);
  });

  it("MODE-01 gate: in preview a member sees /library and /account privately and only an admin sees /admin; the lockout admits only admin and test addresses", async () => {
    await setLaunchMode("preview");
    const plain = (await member()).sid;
    const [owner, tester] = [await byEmail("admin@example.test"), await byEmail("test@example.test")];
    const res = await page("/library", plain);
    expect([res.status, res.headers.get("Cache-Control")]).toEqual([200, "private, no-store"]);
    await setLaunchMode("preview", true);
    const locked = [plain, owner, tester].map(async (sid) => (await page("/library", sid)).status);
    expect(await Promise.all(locked)).toEqual([404, 200, 200]);
    await setLaunchMode("open");
    expect((await page("/library", plain)).status).toBe(200);
  });

  // Who opens /account, /library and /admin in a browser, in preview and in open. Restricted: the 403 page that asks to log in.
  const [SHOWN, ASKED, UNKNOWN] = [200, 403, 404];
  const grace = { status: "deleting", delete_after: Date.now() + DAY };
  const sidOf = (columns: Record<string, string | number>) => async () => (await member(undefined, columns)).sid;
  it.each<[string, () => Promise<string | undefined>, number[], number[]]>([
    ["nobody logged in", async () => undefined, [ASKED, ASKED, UNKNOWN], [ASKED, ASKED, UNKNOWN]],
    ["a member", sidOf({}), [SHOWN, SHOWN, UNKNOWN], [ASKED, ASKED, UNKNOWN]],
    ["an admin", () => byEmail("admin@example.test"), [SHOWN, SHOWN, SHOWN], [SHOWN, SHOWN, SHOWN]],
    ["a member whose deletion is scheduled", sidOf(grace), [SHOWN, ASKED, UNKNOWN], [ASKED, ASKED, UNKNOWN]],
    ["a suspended member", sidOf({ suspended_at: 1 }), [ASKED, ASKED, UNKNOWN], [ASKED, ASKED, UNKNOWN]],
    [
      "a suspended member whose deletion is scheduled",
      sidOf({ ...grace, suspended_at: 1 }),
      [ASKED, ASKED, UNKNOWN],
      [ASKED, ASKED, UNKNOWN],
    ],
    ["a member being purged", sidOf({ status: "purging" }), [ASKED, ASKED, UNKNOWN], [ASKED, ASKED, UNKNOWN]],
    ["an Entra user", sidOf({ tid: TID }), [ASKED, ASKED, UNKNOWN], [ASKED, ASKED, UNKNOWN]],
    [
      "a member whose session expired",
      async () => {
        const { id, sid } = await member();
        await d1("UPDATE phone_session SET expires_at = 1 WHERE user_id = ?", id);
        return sid;
      },
      [ASKED, ASKED, UNKNOWN],
      [ASKED, ASKED, UNKNOWN],
    ],
  ])("MODE-01 gate: who sees what: %s", async (_who, make, preview, locked) => {
    const sid = await make();
    const seen = async () => {
      const headers = { Accept: "text/html", ...(sid ? cookie(sid).headers : {}) };
      const pages = ["/account", "/library", "/admin"].map((path) => page(path, undefined, { headers }));
      return (await Promise.all(pages)).map((res) => res.status);
    };
    await setLaunchMode("preview");
    expect(await seen()).toEqual(preview);
    await setLaunchMode("preview", true);
    expect(await seen()).toEqual(locked);
    // In open the pages show to anyone, and hold nothing: their API asks who is there.
    await setLaunchMode("open");
    expect(await seen()).toEqual([SHOWN, SHOWN, SHOWN]);
  });

  it.each(["preview", "open"] as const)(
    "in %s the home page's account button follows the sign-in hint",
    async (mode) => {
      await setLaunchMode(mode);
      const out = await page("/");
      const back = await page("/", undefined, { headers: { Cookie: "__Host-bloop_in=1" } });
      expect(out.body).toContain('href="/signin" data-account>Log In<');
      expect(back.body).toContain('href="/account" data-account>Account<');
    },
  );

  it.each(["preview", "open"] as const)(
    "MODE-01 gate: in %s the old /files address is the unknown 404 to everyone, an admin included",
    async (mode) => {
      await setLaunchMode(mode);
      const [plain, owner] = [(await member()).sid, await byEmail("admin@example.test")];
      for (const sid of [undefined, "A".repeat(43), plain, owner]) {
        const unknown = await page("/no-such-page", sid);
        for (const form of ["/files", "/files/", "/files.html", "/FILES", "/files/index.html"]) {
          const res = await page(form, sid);
          expect([res.status, res.body], form).toEqual([404, unknown.body]);
        }
      }
    },
  );
});

describe("accounts and the screens", () => {
  it("PAIR-15 auth-first: a signed-out owner claim on a live code is auth_required and spends nothing; signed in, the same code claims", async () => {
    const live = await screen("live");
    const without = await claim(live.code);
    expect([without.status, without.body]).toMatchObject([401, { code: "auth_required" }]);
    const state = await api<{ state: string; code: { code: string } }>("/api/screen/state", { auth: live.sid });
    expect([state.body.state, state.body.code.code]).toEqual(["waiting", live.code]);
    const inside = await claim(live.code, "owner", cookie((await signIn()).session));
    expect([inside.status, inside.body.needsAuth, inside.body.choices?.length]).toEqual([200, false, 3]);
  });

  it("PAIR-07 member: 30 rooms behind one address claim and add a first file after one phone there typed ten wrong codes; a member's own ten follow the account, not the address", async () => {
    const ip = freshIp();
    // The count of wrong codes is under test, not the platform's count of claims a minute.
    const vars = { RL_CLAIM: { limit: async () => ({ success: true }) } } as never;
    const guess = (i: number) => "ABCDEFGHJK".charAt(i).repeat(6);
    for (let i = 0; i < 10; i++) expect((await claim(guess(i), "owner", { ip, vars })).status).toBe(404);
    // Signed out, an owner is asked to sign in, whether or not the code exists; a guest waits.
    const there = (await screen("live", freshIp())).code;
    for (const code of [guess(0), there]) expect((await claim(code, "owner", { ip, vars })).status).toBe(401);
    expect((await claim(there, "guest", { ip, vars })).status).toBe(429);
    const got: number[] = [];
    for (let room = 0; room < 30; room++) {
      const { code } = await screen("live", freshIp());
      const claimed = await claim(code, "owner", { ip, vars, ...cookie((await member()).sid) });
      got.push(claimed.status);
      if (claimed.status !== 200) continue;
      await pick(claimed.body.pid);
      const body = JSON.stringify({ name: "a.pdf", bytes: 10, fingerprint: "a".repeat(64) });
      const sized = { headers: { "Content-Length": String(body.length) } };
      got.push((await api("/api/stage", { body, auth: claimed.body.pid, ip, ...sized })).status);
    }
    expect(got).toEqual(Array.from({ length: 30 }, () => [200, 201]).flat());

    const [guesser, colleague] = [cookie((await member()).sid), cookie((await member()).sid)];
    const elsewhere = freshIp();
    for (let i = 0; i < 10; i++) await claim(guess(i), "owner", { ip: elsewhere, vars, ...guesser });
    const { code } = await screen("live", freshIp());
    expect((await claim(code, "owner", { ip: freshIp(), vars, ...guesser })).status).toBe(429);
    expect((await claim(code, "owner", { ip: elsewhere, vars, ...colleague })).status).toBe(200);
  });

  // Break: a member who claims as a guest is counted, and refused, with the guests.
  it("COST-16 a signed-in member's claim as a guest counts on nobody's share", async () => {
    const used = async () => (await spendStub(env as never).snapshot()).counters.guest_claim.day;
    const before = await used();
    const claimed = await claim((await screen("live")).code, "guest", cookie((await signIn()).session));
    expect([claimed.status, await used()]).toEqual([200, before]);
  });

  it("SRC-04 and DEMO-01: a demo screen ignores a valid session cookie and uses the demo account; a live listing without a session is auth_required", async () => {
    const signed = cookie((await signIn()).session);
    const claimed = await claim((await screen("demo")).code, "owner", signed);
    expect(claimed.body.needsAuth).toBe(false);
    await pick(claimed.body.pid);
    const listing = await api<{ items: { id: string }[] }>("/api/files", { auth: claimed.body.pid, ...signed });
    expect(listing.body.items.map((i) => i.id)).toEqual(DEMO_IDS);
    const liveClaim = await claim((await screen("live")).code, "owner", signed);
    const unauth = await api("/api/files", { auth: liveClaim.body.pid });
    expect([unauth.status, unauth.body]).toMatchObject([401, { code: "auth_required" }]);
  });

  it("LIB-04 hmac: a preview token verifies for its file and version only; a flipped byte, wrong key, unknown kid, changed version or expiry refuses; rotation accepts the previous key", async () => {
    const NOW = 1_700_000_000_000;
    const claims = { f: "file1", v: 1, a: "bundle", s: "session1" } as const;
    const keys = ["k".repeat(32)];
    const good = (await mintPreview("k".repeat(32), claims, NOW)).token;
    const parts = good.split(".");
    const swap = (i: number, v: string) => parts.map((p, n) => (n === i ? v : p)).join(".");
    const flip = (s: string) => `${s.slice(0, -1)}${s.endsWith("A") ? "B" : "A"}`;
    expect(await verifyPreview(keys, good, NOW + 1000)).toMatchObject({ ...claims, exp: NOW + 300_000 });
    const other = (await mintPreview("k".repeat(32), { ...claims, v: 2 }, NOW)).token;
    const refused = [
      ...[1, 2, 3].map((i) => [keys, swap(i, flip(parts[i] as string)), NOW] as const),
      [["x".repeat(32)], good, NOW],
      [keys, swap(2, other.split(".")[2] as string), NOW],
      [keys, swap(0, "p2"), NOW],
      [keys, good, NOW + 300_000],
      [keys, good, NOW - 1],
    ] as const;
    for (const [i, [k, token, at]] of refused.entries())
      expect(await verifyPreview([...k], token, at), `${i}`).toBeNull();
    const old = (await mintPreview("o".repeat(32), claims, NOW)).token;
    expect(await verifyPreview(["k".repeat(32), "o".repeat(32)], old, NOW + 10_000)).not.toBeNull();
    expect(await verifyPreview(keys, old, NOW + 10_000)).toBeNull();
  });
});

// Sign-in by code, bootstrap, invites and admin invites. Public routes run with a fresh client address, so the platform
// limits and Turnstile's hostname check are live; `siteverify` stands in for Cloudflare.
// biome-ignore lint/suspicious/noExplicitAny: bodies are read by key across many shapes
type J = Record<string, any>;
type Reply = { status: number; headers: Headers; body: J };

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
const keyed = (sid: string, key: string = crypto.randomUUID()) => ({
  headers: { Cookie: `${SID}=${sid}`, "Idempotency-Key": key },
});

const post = (path: string, body: unknown, o: Record<string, unknown> = {}) => {
  siteverify.action = path.includes("/invite/") ? "invite" : "signin";
  return api<J>(path, { body, vars: VARS, ip: freshIp(), ...o });
};
const requestCode = (email: string, o: Record<string, unknown> = {}) =>
  post("/api/auth/code/request", { email, turnstile: "t" }, o);
const codeOf = (email: string) => /\b(\d{6})\b/.exec(readDevMailbox(email).at(-1)?.text ?? "")?.[1] ?? "";
const redeem = (path: string, asked: { body: J }, code: string, o: Record<string, unknown> = {}) =>
  post(path, { challengeId: asked.body.challengeId, code }, o);
type CodeOptions = { next?: string | undefined; sid?: string; vars?: object };
const verify = (asked: { body: J }, email: string, o: CodeOptions = {}) => {
  const body = { challengeId: asked.body.challengeId, code: codeOf(email), ...(o.next ? { next: o.next } : {}) };
  return post("/api/auth/code/verify", body, { ...(o.sid ? cookie(o.sid) : {}), ...(o.vars ? { vars: o.vars } : {}) });
};
/** Puts the address on the block list and returns it. */
const blocked = async (email = addr()) => {
  const hash = `v1:${await hmacHex(PEPPER_A, email)}`;
  await d1("INSERT INTO email_block (email_hash, reason, created_at) VALUES (?, 'banned', 1)", hash);
  return email;
};
/** A sign-in code made directly; `known` picks the other bucket, so two codes for one address can both live. */
const forcedCode = async (emailNorm: string, known = false) => {
  const r = await issueCode(dbOf(env.DB), PEPPER_A, { purpose: "signin", emailNorm, known }, 600);
  if (r.limited) throw new Error("limited");
  return { body: { challengeId: r.challengeId }, code: r.code };
};
const verifyForced = (c: { body: J; code: string }) => redeem("/api/auth/code/verify", c, c.code);

/** Open invites plus email members, as the cap counts them: a cap test sets the cap to this plus room. */
const used = `SELECT (SELECT count(*) FROM invite WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ?)
  + (SELECT count(*) FROM app_user WHERE tid = 'email') AS n`;
const capped = async (room: number) => {
  const cap = (await count(used, Date.now())) + room;
  return { vars: { ...VARS, PREVIEW_INVITE_CAP: String(cap) } };
};

describe("sign-in by code", () => {
  beforeEach(() => clearDevMailbox());
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')"));

  it.each([
    ["a member", async () => (await member()).email, 1],
    ["a member in the deletion grace", async () => (await member(addr(), { status: "deleting" })).email, 1],
    ["an unknown address", async () => addr(), 0],
    ["a suspended member", async () => (await member(addr(), { suspended_at: 1 })).email, 0],
    ["a blocked member", async () => (await member(await blocked())).email, 0],
  ])("AUTH-10 uniform: %s gets the same 202 and rows; mail leaves only when eligible", async (_n, make, mails) => {
    const email = await make();
    const res = await requestCode(email);
    const shape = [res.status, Object.keys(res.body).sort(), res.body.ttlSeconds];
    expect(shape).toEqual([202, ["challengeId", "ttlSeconds"], 600]);
    const sql = "SELECT count(*) AS n FROM email_code WHERE email_norm = ? AND purpose = 'signin'";
    expect([readDevMailbox(email).length, await count(sql, email)]).toEqual([mails, 1]);
  });

  // Break: the month's budget stop reaches sign-in.
  it("COST-16 with the month's stop on, a member still gets a code and signs in, and the costly parts stay off", async () => {
    const flip = "INSERT INTO setting (key, value, updated_at) VALUES (?, ?, 0)";
    for (const f of COSTLY_FLIPS) await d1(flip, f.switch, f.value);
    try {
      const { email, sid } = await member();
      expect((await verify(await requestCode(email), email)).status).toBe(200);
      const body = { name: "a.pdf", bytes: 10, fingerprint: "a".repeat(64) };
      const add = await api<J>("/api/uploads", { body, ...cookie(sid) });
      expect([add.status, add.body.code]).toEqual([503, "service_busy"]);
    } finally {
      for (const f of COSTLY_FLIPS) await d1("DELETE FROM setting WHERE key = ?", f.switch);
    }
  });

  it("AUTH-10 bucket: the fourth request in 15 minutes is the same 429 for a member and an unknown address", async () => {
    for (const email of [(await member()).email, addr()]) {
      const got = [];
      for (let i = 0; i < 4; i++) got.push((await requestCode(email)).status);
      expect(got, email).toEqual([202, 202, 202, 429]);
    }
  });

  it("AUTH-09 shared address: thirty people behind one address sign in within a minute, by mailed code after asking for a passkey; the address still meets its limit", async () => {
    const ip = freshIp();
    const got: number[] = [];
    let last: Reply | undefined;
    for (let i = 0; i < 30; i++) {
      const { email } = await member();
      got.push((await api("/api/auth/config", { vars: VARS, ip })).status);
      got.push((await post("/api/auth/passkey/options", {}, { ip })).status);
      last = await requestCode(email, { ip });
      got.push(last.status, (await redeem("/api/auth/code/verify", last, codeOf(email), { ip })).status);
    }
    expect(got).toEqual(Array.from({ length: 30 }, () => [200, 200, 202, 200]).flat());
    // A minute's boundary can fall inside the run, so the refusal comes within one more minute's allowance.
    let more = 0;
    while (more < 61 && (await redeem("/api/auth/code/verify", last as Reply, "000000", { ip })).status !== 429) more++;
    expect(more).toBeLessThan(61);
  });

  it("AUTH-09 mail cap: one address gets 40 sign-in codes mailed in a day and no more, and the answer never says so", async () => {
    const ip = freshIp();
    const vars = { ...VARS, RL_CODE: { limit: async () => ({ success: true }) } };
    let mailed = 0;
    for (let i = 0; i < 42; i++) {
      const { email } = await member();
      expect((await requestCode(email, { ip, vars })).status).toBe(202);
      mailed += readDevMailbox(email).length;
    }
    expect(mailed).toBe(40);
  });

  const failed = [403, "turnstile_failed"];
  it.each([
    ["a rejected token", "bad-token", "signin", VARS, failed],
    ["a token made for another form", "t", "report", VARS, failed],
    ["no Turnstile secret", "t", "signin", { CODE_PEPPER: PEPPER_A, TURNSTILE_SECRET_KEY: "" }, failed],
    // Turnstile would refuse this token too: a 429 shows the limit answered before Turnstile was asked.
    ["AUTH-10 order: a rejected token over the limit", "bad-token", "signin", { ...VARS, RL_CODE: refusing }, [429]],
  ])("AUTH-10 turnstile: %s is refused with no row and no mail", async (_n, token, action, vars, answer) => {
    const email = (await member()).email;
    siteverify.action = action;
    const res = await api<J>("/api/auth/code/request", { body: { email, turnstile: token }, vars, ip: freshIp() });
    expect([res.status, res.body.code].slice(0, answer.length)).toEqual(answer);
    expect(await count("SELECT count(*) AS n FROM email_code WHERE email_norm = ?", email)).toBe(0);
    expect(readDevMailbox(email)).toEqual([]);
  });

  const writes = `/api/auth/code/request /api/auth/code/verify /api/invite/peek /api/invite/accept /api/invite/verify
    /api/auth/passkey/options /api/auth/passkey/verify /api/email/revert /api/me/passkeys/options /api/me/passkeys
    /api/me/reauth/code/request /api/me/reauth/code/verify /api/me/reauth/passkey /api/me/email/request
    /api/me/email/verify`;
  it.each(writes.split(/\s+/))("AUTH-15 csrf: %s refuses a foreign Origin and a form post first", async (path) => {
    const foreign = await post(path, {}, { origin: "https://evil.example" });
    const form = await post(path, {}, { contentType: "text/plain" });
    expect([foreign.body.code, form.body.code]).toEqual(["forbidden_origin", "unsupported_media_type"]);
  });

  it.each([
    ["/admin", "/admin"],
    ["https://evil.example/x", "/library"],
    ["//evil.example", "/library"],
    ["/library?f=Ab3_-Zz9Ab3_-Zz9Ab3_-Z", "/library?f=Ab3_-Zz9Ab3_-Zz9Ab3_-Z"],
    ["/library?f=Ab3_-Zz9Ab3_-Zz9Ab3_-Z&next=//evil.example", "/library"],
    [undefined, "/library"],
  ])("AUTH-08 rotate: a code sign-in replaces the presented session, and next=%s goes to %s", async (next, to) => {
    const m = await member();
    const done = await verify(await requestCode(m.email), m.email, { next, sid: m.sid });
    expect([done.status, done.body]).toEqual([200, { signedIn: true, next: to }]);
    const cookies = done.headers.getSetCookie();
    expect(cookies.find((c) => c.startsWith("__Host-bloop_sid="))).toMatch(/; Secure; HttpOnly; SameSite=Lax$/);
    expect(cookies.some((c) => c.startsWith("__Host-bloop_dev="))).toBe(true);
    expect(await d1("SELECT 1 FROM phone_session WHERE id_hash = ?", await hex(m.sid))).toEqual([]);
    const sql = "SELECT method, reauth_at FROM phone_session WHERE id_hash = ?";
    const [fresh] = await d1(sql, await hex(sessionOf(done)));
    expect([fresh?.method, typeof fresh?.reauth_at]).toEqual(["code", "number"]);
  });

  it.each([
    ["suspended", (id: string) => d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", id)],
    ["blocked", async (_id: string, email: string) => void (await blocked(email))],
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
    ["a padded ADMIN_EMAILS entry", "boss@example.test", { ADMIN_EMAILS: " Boss@Example.TEST , not an email" }],
  ])("AUTH-20 normalize: %s creates the one admin user and a code session, no passkey", async (_n, typed, extra) => {
    const email = typed.trim().toLowerCase();
    const vars = { ...VARS, ...extra };
    const res = await requestCode(typed, { vars });
    expect(readDevMailbox(email)).toHaveLength(1);
    const done = await verify(res, email, { vars });
    const [user] = await d1("SELECT id, tid FROM app_user WHERE email_norm = ?", email);
    expect([done.status, user?.tid]).toEqual([200, "email"]);
    expect(await d1("SELECT method FROM phone_session WHERE user_id = ?", user?.id)).toEqual([{ method: "code" }]);
    expect(await count("SELECT count(*) AS n FROM passkey WHERE user_id = ?", user?.id)).toBe(0);
    const me = await api<J>("/api/me", { ...cookie(sessionOf(done)), vars });
    expect([me.body.signedIn, me.body.admin]).toEqual([true, true]);
  });

  it("AUTH-20 existing: a deleting row signs in as itself, a purging row refuses, and neither gets a second user", async () => {
    const old = await member(ADMIN_ADDRESS, { status: "deleting", delete_after: Date.now() + DAY });
    const res = await requestCode(ADMIN_ADDRESS);
    expect(readDevMailbox(ADMIN_ADDRESS)).toHaveLength(1);
    const done = await verify(res, ADMIN_ADDRESS);
    const owner = await d1("SELECT user_id FROM phone_session WHERE id_hash = ?", await hex(sessionOf(done)));
    // Whatever page was asked for: /account is where the deletion is canceled.
    expect([done.status, done.body.next, owner]).toEqual([200, "/account", [{ user_id: old.id }]]);
    await d1("UPDATE app_user SET status = 'purging' WHERE id = ?", old.id);
    clearDevMailbox();
    await requestCode(ADMIN_ADDRESS);
    expect(readDevMailbox(ADMIN_ADDRESS)).toEqual([]);
    const refused = await verifyForced(await forcedCode(ADMIN_ADDRESS));
    expect([refused.status, refused.body.code, await users(ADMIN_ADDRESS)]).toEqual([400, "code_invalid", 1]);
  });

  it("AUTH-20 race and admin check: two valid codes verified at once create exactly one user; a valid code outside ADMIN_EMAILS creates none", async () => {
    const codes = [await forcedCode(ADMIN_ADDRESS), await forcedCode(ADMIN_ADDRESS, true)];
    const done = await Promise.all(codes.map(verifyForced));
    expect([done.map((r) => r.status).sort(), await users(ADMIN_ADDRESS)]).toEqual([[200, 400], 1]);
    const email = addr("stranger");
    const stranger = await verifyForced(await forcedCode(email));
    expect([stranger.status, stranger.body.code, await users(email)]).toEqual([400, "code_invalid", 0]);
  });
});

describe("beta sign-up", () => {
  const turn = (value: "on" | "off") =>
    d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('signup', ?, 0)", value);
  const state = async (vars: Record<string, string>) =>
    (await api<J>("/api/auth/config", { vars, ip: freshIp() })).body.signup;
  beforeEach(async () => {
    clearDevMailbox();
    await d1("DELETE FROM invite");
    await turn("on");
  });
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('signup', 'preview_lockout', 'launch_mode')"));

  it("AUTH-31 sign-up: a new address becomes a member by its code, once, and then signs in as itself", async () => {
    const email = addr("new");
    const done = await verify(await requestCode(email), email);
    expect([done.status, (await me(sessionOf(done))).signedIn, await users(email)]).toEqual([200, true, 1]);
    const again = await verify(await requestCode(email), email);
    expect([again.status, await users(email)]).toEqual([200, 1]);
  });

  it.each([
    ["a blocked address", async () => blocked(), async () => {}],
    ["any address under the lockout", async () => addr(), () => setLaunchMode("preview", true)],
    ["a suspended member", async () => (await member(addr(), { suspended_at: 1 })).email, async () => {}],
    ["a switch turned off after the request", async () => addr(), () => turn("off")],
  ])("AUTH-31 refused: %s holds a valid code and gets no account", async (_n, make, change) => {
    const email = await make();
    const before = await users(email);
    const code = await forcedCode(email);
    await change();
    const res = await verifyForced(code);
    expect([res.status, res.body.code, await users(email)]).toEqual([400, "code_invalid", before]);
  });

  it.each(["off", "admin_only"])(
    "AUTH-31 mail switch %s: sign-up reads off, since no code could reach a new address",
    async (mail) => {
      const { vars } = await capped(1);
      expect([await state(vars), await state({ ...vars, SWITCH_EMAIL: mail })]).toEqual(["open", "off"]);
    },
  );

  it("AUTH-31 cap: racing for the last place makes one member; then the page says full and no code is mailed", async () => {
    const o = await capped(1);
    expect(await state(o.vars)).toBe("open");
    const codes = [await forcedCode(addr()), await forcedCode(addr()), await forcedCode(addr())];
    const done = await Promise.all(codes.map((c) => redeem("/api/auth/code/verify", c, c.code, o)));
    expect(done.map((r) => r.body.code ?? r.status).sort()).toEqual([200, "signup_full", "signup_full"]);
    const late = addr("late");
    expect([(await requestCode(late, o)).status, readDevMailbox(late).length]).toEqual([202, 0]);
    expect(await state(o.vars)).toBe("full");
  });

  it("AUTH-31 invite: an invited address signs up through its own invite, so it needs no second place", async () => {
    const email = addr("invited");
    const sql = `INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at, sends)
      VALUES (?, ?, ?, ?, 1, ?, 1)`;
    await d1(sql, "i".repeat(22), "h".repeat(64), email, email, Date.now() + DAY);
    const o = await capped(0);
    const done = await verify(await requestCode(email, o), email, o);
    const open = "SELECT count(*) AS n FROM invite WHERE email_norm = ? AND accepted_at IS NULL";
    expect([done.status, await users(email), await count(open, email)]).toEqual([200, 1, 0]);
  });

  it.each(["hour", "day"])(
    "AUTH-31 mail: with the %s's new-address allowance spent, a member and an invited person still get a code, a new address none, and the answers match",
    async (period) => {
      const guard = spendStub(env as never);
      await guard.setOverrides({ [`email_stranger_${period}`]: 0 });
      try {
        const invitee = addr("invited");
        const sql = `INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at, sends)
          VALUES (?, ?, ?, ?, 1, ?, 1)`;
        await d1(sql, period.padEnd(22, "j"), period.padEnd(64, "k"), invitee, invitee, Date.now() + DAY);
        const got = [];
        for (const email of [(await member()).email, invitee, addr("new")]) {
          const res = await requestCode(email);
          got.push([res.status, Object.keys(res.body).sort(), readDevMailbox(email).length]);
        }
        expect(got).toEqual([1, 1, 0].map((mails) => [202, ["challengeId", "ttlSeconds"], mails]));
      } finally {
        await guard.setOverrides({});
      }
    },
  );
});

describe("invites", () => {
  let owner: string;
  const makeInvite = (sid: string, email: string, o: Record<string, unknown> = {}) =>
    post("/api/admin/invites", { email }, { ...keyed(sid), ...o });
  const tokenOf = (link: string) => link.split("#t=")[1] as string;
  const invited = async (email: string) => {
    const made = await makeInvite(owner, email);
    return { id: made.body.id as string, token: tokenOf(made.body.link) };
  };
  const peek = (token: string) => post("/api/invite/peek", { token });
  const accept = (token: string, o: Record<string, unknown> = {}) =>
    post("/api/invite/accept", { token, turnstile: "t" }, o);
  const inviteVerify = (accepted: Reply, code: string, o: Record<string, unknown> = {}) =>
    redeem("/api/invite/verify", accepted, code, o);
  const acceptAndVerify = async (token: string, email: string) => inviteVerify(await accept(token), codeOf(email));
  const resend = (id: string, o: Record<string, unknown> = {}) =>
    post(`/api/admin/invites/${id}/resend`, {}, { ...cookie(owner), ...o });
  const revoke = (id: string) =>
    api(`/api/admin/invites/${id}`, { method: "DELETE", body: {}, vars: VARS, ip: freshIp(), ...cookie(owner) });
  const tokenHash = async (id: string) => (await d1("SELECT token_hash FROM invite WHERE id = ?", id))[0]?.token_hash;

  beforeEach(async () => {
    clearDevMailbox();
    await d1("DELETE FROM invite");
    await setLaunchMode("preview");
    owner = (await admin()).sid;
  });
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')"));

  it("INV-05 shared address: ten people behind one address accept their invites within a minute", async () => {
    const ip = freshIp();
    const got: number[] = [];
    for (let i = 0; i < 10; i++) {
      const email = addr("room");
      // The admin of the file is one person with one budget (RL_ADMIN), which these ten must not spend.
      const admins = { limit: async () => ({ success: true }) };
      const made = await makeInvite(owner, email, { vars: { ...VARS, RL_ADMIN: admins } });
      const token = tokenOf(made.body.link);
      got.push((await post("/api/invite/peek", { token }, { ip })).status);
      const accepted = await accept(token, { ip });
      got.push(accepted.status, (await inviteVerify(accepted, codeOf(email), { ip })).status);
    }
    expect(got).toEqual(Array.from({ length: 10 }, () => [200, 202, 200]).flat());
  });

  it("INV-01 hash: the row holds the token's SHA-256 only, and the link carries it in the fragment", async () => {
    const email = addr("inv");
    const res = await makeInvite(owner, email);
    const token = tokenOf(res.body.link);
    expect(res).toMatchObject({ status: 201, body: { link: `http://localhost:8787/invite#t=${token}`, mailed: true } });
    const [row] = await d1("SELECT * FROM invite WHERE id = ?", res.body.id);
    expect(row?.token_hash).toBe(await hex(token));
    for (const [column, value] of Object.entries(row as object)) expect(String(value), column).not.toContain(token);
    expect(readDevMailbox(email)[0]?.text).toContain(`/invite#t=${token}`);
  });

  it("INV-02 bound and INV-03 peek: peeks write nothing and name no address, the code goes to the invite's own address, and it makes the member, accepts the invite and signs in, once", async () => {
    const email = addr("new");
    const { token } = await invited(email);
    clearDevMailbox();
    const tables = ["SELECT * FROM invite", "SELECT id FROM email_code", "SELECT id FROM app_user"];
    const snapshot = async () => JSON.stringify(await Promise.all(tables.map((sql) => d1(sql))));
    const before = await snapshot();
    const peeks = [await peek(token), await peek(token), await peek(token)];
    expect(peeks.map((p) => [p.status, Object.keys(p.body)])).toEqual(Array(3).fill([200, ["valid", "hint"]]));
    expect([JSON.stringify(peeks[0]?.body).includes(email), await snapshot()]).toEqual([false, before]);
    const accepted = await accept(token);
    expect([accepted.status, readDevMailbox().map((m) => m.to)]).toEqual([202, [email]]);
    const verified = await inviteVerify(accepted, codeOf(email));
    expect([verified.status, verified.body.signedIn]).toEqual([200, true]);
    const [user] = await d1("SELECT id FROM app_user WHERE email_norm = ?", email);
    const [row] = await d1("SELECT user_id, accepted_at IS NOT NULL AS done FROM invite WHERE email_norm = ?", email);
    expect(row).toEqual({ user_id: user?.id, done: 1 });
    const me = await api<J>("/api/me", cookie(sessionOf(verified)));
    expect([me.body.signedIn, me.body.email, me.body.admin]).toEqual([true, email, false]);
    expect((await accept(token)).body.code).toBe("invite_dead");
  });

  it.each([
    ["an unknown token", "A".repeat(43), ""],
    ["a malformed token", "x", ""],
    ["a revoked invite", "", "revoked_at = 1"],
    ["an expired invite", "", "expires_at = 1"],
    ["an accepted invite", "", "accepted_at = 1"],
  ])("INV-04 dead: %s is the unknown token's 410 on peek and accept", async (_n, given, set) => {
    const made = set ? await invited(addr("dead")) : null;
    if (made) await d1(`UPDATE invite SET ${set} WHERE id = ?`, made.id);
    const token = made?.token ?? given;
    for (const send of [peek, accept]) {
      const [got, ref] = [await send(token), await send("B".repeat(43))];
      expect([got.status, got.body, ref.body.code], send.name).toEqual([410, ref.body, "invite_dead"]);
    }
  });

  it.each([
    ["INV-04 a revoke", async (id: string) => void (await revoke(id))],
    ["INV-05 a resend", async (id: string) => (await resend(id)).body.link as string],
    ["INV-05 a reissue", async (_: string, email: string) => (await makeInvite(owner, email)).body.link as string],
  ])("%s after the code was issued kills the old link and its code; a new link works", async (_n, act) => {
    const email = addr("kill");
    const { id, token } = await invited(email);
    const accepted = await accept(token);
    const code = codeOf(email);
    const link = await act(id, email);
    const stale = await inviteVerify(accepted, code);
    const dead = [stale.status, stale.body.code, (await peek(token)).body.code, await users(email)];
    expect(dead).toEqual([410, "invite_dead", "invite_dead", 0]);
    if (typeof link !== "string") return;
    expect(tokenOf(link)).not.toBe(token);
    expect((await acceptAndVerify(tokenOf(link), email)).status).toBe(200);
  });

  // The in-batch guard is the only control for a revoke that lands between verify's read and its write; the route
  // cannot be paused there, so the accept statements run on an invite that is already dead.
  it("INV-04 guard: the accept batch on an invite revoked mid-verify throws and writes no member", async () => {
    const email = addr("guard");
    const { id } = await invited(email);
    await d1("UPDATE invite SET revoked_at = 1 WHERE id = ?", id);
    const db = dbOf(env.DB);
    const accept = acceptStatements(db, { id, email, emailNorm: email }, "guard-user", Date.now());
    const batch = new Sessions(db).create("guard-user", null, { method: "code", label: null, reauthAt: 1 }, accept);
    await expect(batch).rejects.toThrow();
    expect(await users(email)).toBe(0);
  });

  it("MODE-01 invite: in preview an invite admits an address outside TEST_EMAILS; the lockout refuses it at accept and at verify", async () => {
    const [open, locked] = [addr("pre"), addr("lock")];
    expect((await acceptAndVerify((await invited(open)).token, open)).status).toBe(200);
    const barred = addr("bar");
    const barredToken = (await invited(barred)).token;
    await blocked(barred);
    expect((await accept(barredToken)).body.code).toBe("invite_not_admitted");
    const { token } = await invited(locked);
    const accepted = await accept(token);
    const code = codeOf(locked);
    await setLaunchMode("preview", true);
    const [verified, again] = [await inviteVerify(accepted, code), await accept(token)];
    const want = ["invite_not_admitted", "invite_not_admitted", 0];
    expect([verified.body.code, again.body.code, await users(locked)]).toEqual(want);
  });

  it("INV-02 session: accept and verify refuse a request signed in as another member, and make no code or user", async () => {
    const email = addr("sess");
    const { token } = await invited(email);
    const other = cookie((await member()).sid);
    const refused = await accept(token, other);
    const codes = await count("SELECT count(*) AS n FROM email_code WHERE email_norm = ?", email);
    expect([refused.status, refused.body.code, codes]).toEqual([403, "invite_refused", 0]);
    const done = await inviteVerify(await accept(token), codeOf(email), other);
    expect([done.status, done.body.code, await users(email)]).toEqual([403, "invite_refused", 0]);
  });

  /** The admin with these passkey ages (ms) and a session proved by code, or by the last passkey. */
  const gate = async (ages: readonly number[], proof: "code" | "passkey", reauthAgo: number) => {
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
    const res = await makeInvite(await gate(ages, proof, ago), addr("g"));
    expect([res.status, res.body.code]).toEqual([status, status === 401 ? "reauth_required" : undefined]);
  });

  it("AUTH-21 cap: in preview open invites plus members stop at the cap, a reissue still passes, and open mode has no cap", async () => {
    const vars = await capped(2);
    const [a, b, c] = [addr(), addr(), addr()];
    const got = [];
    for (const email of [a, b, c, a]) got.push(await makeInvite(owner, email, vars));
    expect([...got.map((r) => r.status), got[2]?.body.code]).toEqual([201, 201, 409, 201, "invite_cap"]);
    await setLaunchMode("open");
    expect((await makeInvite(owner, c, vars)).status).toBe(201);
  });

  it("AUTH-21 cap: an expired invite is not exempt, so recreating or resending it needs a free place, while a live reissue never does", async () => {
    const vars = await capped(1);
    const [live, stale] = [addr("live"), addr("stale")];
    expect((await makeInvite(owner, live, vars)).status).toBe(201);
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 22);
    const sql = `INSERT INTO invite (id, token_hash, email_norm, email, created_at, expires_at, sends)
      VALUES (?, ?, ?, ?, 1, 2, 1)`;
    await d1(sql, id, await hex(id), stale, stale);
    const got = [await makeInvite(owner, stale, vars), await resend(id, vars), await makeInvite(owner, live, vars)];
    expect([got[0]?.body.code, got[1]?.body.code, got[2]?.status]).toEqual(["invite_cap", "invite_cap", 201]);
    // A refused reissue logs nothing: its log row shares the write's batch and names the row holding the new token.
    expect(await count("SELECT count(*) AS n FROM admin_action WHERE target_id = ?", id)).toBe(0);
  });

  it("AUTH-21 cap: parallel creates with one place left admit exactly one", async () => {
    const vars = await capped(1);
    const got = await Promise.all([addr(), addr(), addr()].map((email) => makeInvite(owner, email, vars)));
    expect(got.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  // Break: an address put on the block list after its invite is still mailed a link.
  it("AUTH-21 a resend to a blocked address is refused and mails nothing", async () => {
    const email = addr();
    const made = await makeInvite(owner, email);
    await blocked(email);
    clearDevMailbox();
    expect((await resend(made.body.id)).body.code).toBe("invite_refused");
    expect(readDevMailbox(email)).toEqual([]);
  });

  // Break: a resend whose answer was lost is sent again, mails a second link and kills the first.
  it("AUTH-21 a resend with a key answers the same link again without a second mail", async () => {
    const made = await makeInvite(owner, addr());
    const key = crypto.randomUUID();
    const first = await resend(made.body.id, keyed(owner, key));
    clearDevMailbox();
    const again = await resend(made.body.id, keyed(owner, key));
    expect([first.status, again.status, again.body.link, again.body.mailed]).toEqual([
      200,
      200,
      first.body.link,
      false,
    ]);
    expect(await d1("SELECT sends FROM invite WHERE id = ?", made.body.id)).toEqual([{ sends: 2 }]);
    const other = await makeInvite(owner, addr());
    expect((await resend(other.body.id, keyed(owner, key))).body.code).toBe("idempotency_key_reused");
  });

  it("AUTH-21 notice: create, resend and revoke each mail every admin, a replayed key answers the same link without mail, and each is logged", async () => {
    const email = addr("n");
    const headers = keyed(owner);
    const first = await post("/api/admin/invites", { email }, headers);
    const again = await post("/api/admin/invites", { email }, headers);
    expect([again.status, again.body.link, again.body.mailed]).toEqual([201, first.body.link, false]);
    // INV-05 reuse: the key sent again with another address, or the same address with a note, is not the first reply.
    for (const changed of [{ email: addr() }, { email, note: "changed" }]) {
      const reused = await post("/api/admin/invites", changed, headers);
      expect([reused.status, reused.body.code]).toEqual([422, "idempotency_key_reused"]);
    }
    expect(readDevMailbox(email)).toHaveLength(1);
    expect(await count("SELECT sends AS n FROM invite WHERE id = ?", first.body.id)).toBe(1);
    await resend(first.body.id);
    await revoke(first.body.id);
    const notices = readDevMailbox(ADMIN_ADDRESS).filter((m) => m.subject === "A Bloop Invite Was Changed");
    const actions = await d1("SELECT action FROM admin_action WHERE target_id = ? ORDER BY id", first.body.id);
    const changes = notices.map((m) => /was (created|resent|revoked)/.exec(m.text)?.[1]);
    expect(changes).toEqual(["created", "resent", "revoked"]);
    expect(actions.map((r) => r.action)).toEqual(["invite.create", "invite.resend", "invite.revoke"]);
  });

  it.each([
    ["a blocked address", blocked, 403, "invite_refused", true],
    ["an existing member", async () => (await member()).email, 409, "already_member", true],
    ["a malformed address", async () => "not-an-email", 400, "email_invalid", true],
    ["a create without an Idempotency-Key", async () => addr(), 400, "bad_request", false],
  ])("AUTH-21 refuse: %s", async (_n, make, status, code, withKey) => {
    const res = await post("/api/admin/invites", { email: await make() }, withKey ? keyed(owner) : cookie(owner));
    expect([res.status, res.body.code]).toEqual([status, code]);
  });

  it.each([
    ["a resend", (id: string) => resend(id)],
    ["a revoke", (id: string) => revoke(id)],
  ])("INV-05 replay: after %s, the create key's replay reissues nothing; the old link stays dead", async (_n, act) => {
    const [email, key] = [addr("rep"), crypto.randomUUID()];
    const first = await post("/api/admin/invites", { email }, keyed(owner, key));
    const second = (await act(first.body.id)) as Reply;
    const hashBefore = await tokenHash(first.body.id);
    const replay = await post("/api/admin/invites", { email }, keyed(owner, key));
    expect([replay.status, await tokenHash(first.body.id)]).toEqual([201, hashBefore]);
    expect((await peek(tokenOf(first.body.link))).body.code).toBe("invite_dead");
    // The token moved or the invite closed: the replay answers the row without a link, and a newer link still works.
    expect(replay.body.link).toBeNull();
    if (typeof second.body.link === "string") expect((await peek(tokenOf(second.body.link))).status).toBe(200);
  });

  it("INV-05 replay: a key reused after its window and after the invite closed makes a new invite with a new link, and the old link stays dead", async () => {
    const [email, key] = [addr("old"), crypto.randomUUID()];
    const first = await post("/api/admin/invites", { email }, keyed(owner, key));
    await revoke(first.body.id);
    await d1("UPDATE invite_idem SET created_at = 1 WHERE invite_id = ?", first.body.id);
    const again = await post("/api/admin/invites", { email }, keyed(owner, key));
    expect([again.status, again.body.link === first.body.link]).toEqual([201, false]);
    expect((await peek(tokenOf(first.body.link))).body.code).toBe("invite_dead");
  });

  it("INV-05 replay: K1, then K2 for the same address, then K1 again never brings the first link back", async () => {
    const [email, k1, k2] = [addr("two"), crypto.randomUUID(), crypto.randomUUID()];
    const first = await post("/api/admin/invites", { email }, keyed(owner, k1));
    const second = await post("/api/admin/invites", { email }, keyed(owner, k2));
    const hashBefore = await tokenHash(first.body.id);
    const replay = await post("/api/admin/invites", { email }, keyed(owner, k1));
    expect([replay.status, replay.body.link, replay.body.mailed]).toEqual([201, null, false]);
    expect(await tokenHash(first.body.id)).toBe(hashBefore);
    expect(readDevMailbox(email)).toHaveLength(2);
    expect((await peek(tokenOf(first.body.link))).body.code).toBe("invite_dead");
    expect((await peek(tokenOf(second.body.link))).status).toBe(200);
  });

  it("AUTH-10 config: the Turnstile site key, which providers are on and the sign-up state are served, nothing else", async () => {
    const res = await api<J>("/api/auth/config", { vars: VARS, ip: freshIp() });
    const providers = { google: false, microsoft: false };
    expect([res.status, res.body]).toEqual([
      200,
      { turnstileSiteKey: "1x00000000000000000000AA", providers, signup: "off" },
    ]);
  });
});

/** The caller's session (when given) and the ceremony's binder cookie, as the browser sends them back. */
const holding = (res: { headers: Headers }, sid?: string) => ({
  headers: { Cookie: [...(sid ? [`${SID}=${sid}`] : []), `${BIND}=${jar(res)[BIND]}`].join("; ") },
});
const passkeyOptions = (sid: string, o: Record<string, unknown> = {}) =>
  post("/api/me/passkeys/options", {}, { ...cookie(sid), ...o });
const registration = (opt: Reply, credential: unknown, sid: string, o: Record<string, unknown> = {}) =>
  post("/api/me/passkeys", { challengeId: opt.body.challengeId, credential }, { ...holding(opt, sid), ...o });
const registerWith = async (m: { sid: string }, key: SoftKey, ceremony: Ceremony = {}, extra: object = {}) => {
  const opt = await passkeyOptions(m.sid);
  const credential = await key.register(opt.body.options, ceremony);
  return post("/api/me/passkeys", { challengeId: opt.body.challengeId, credential, ...extra }, holding(opt, m.sid));
};
/** A member with this key registered. */
const enrolled = async (alg: Alg = -7) => {
  const [m, key] = [await member(), await softKey(alg)];
  expect((await registerWith(m, key)).status).toBe(201);
  return { m, key };
};
type Assertion = Ceremony & { counter?: number; signWith?: SoftKey };
type SignInOptions = Assertion & { next?: string; sid?: string; noBinder?: boolean };
const signInWith = async (key: SoftKey, o: SignInOptions = {}) => {
  const opt = await post("/api/auth/passkey/options", {});
  const credential = await key.assert(opt.body.options, o);
  const body = { challengeId: opt.body.challengeId, credential, ...(o.next ? { next: o.next } : {}) };
  return post("/api/auth/passkey/verify", body, o.noBinder ? {} : holding(opt, o.sid));
};
const BAD_CEREMONIES: [string, SignInOptions][] = [
  ["another local port, as the file origin would be", { origin: "http://localhost:8788" }],
  ["another rpId", { rpId: "evil.example" }],
  ["no user verification", { uv: false }],
];

describe("passkeys", () => {
  beforeEach(() => clearDevMailbox());
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('launch_mode', 'preview_lockout')"));

  const passkeysOf = (id: string) => count("SELECT count(*) AS n FROM passkey WHERE user_id = ?", id);
  const sessionsOf = (id: string) => count("SELECT count(*) AS n FROM phone_session WHERE user_id = ?", id);
  const publicIdOf = async (sid: string) =>
    (await d1("SELECT public_id FROM phone_session WHERE id_hash = ?", await hex(sid)))[0]?.public_id;
  /** What a reauth left: the session's public id, its method, whether the proof is fresh, and whether the stale one is gone. */
  const proofAfter = async (done: Reply, stale: string) => {
    const sql = "SELECT public_id, method, reauth_at FROM phone_session WHERE id_hash = ?";
    const [row] = await d1(sql, await hex(sessionOf(done)));
    const gone = (await d1("SELECT 1 FROM phone_session WHERE id_hash = ?", await hex(stale))).length === 0;
    return [row?.public_id, row?.method, (row?.reauth_at as number) > Date.now() - 60_000, gone];
  };

  it("AUTH-11 register: the passkey is stored with its name, the device epoch moves, and the member is mailed", async () => {
    const m = await member();
    const res = await registerWith(m, await softKey(), {}, { name: "Work Laptop" });
    expect([res.status, res.body.name]).toEqual([201, "Work Laptop"]);
    const listed = await api<J[]>("/api/me/passkeys", { ...cookie(m.sid), vars: VARS, ip: freshIp() });
    expect([listed.body.map((p) => p.name), await deviceEpoch(dbOf(env.DB), m.id)]).toEqual([["Work Laptop"], 1]);
    expect(readDevMailbox(m.email).map((x) => x.subject)).toEqual(["A Passkey Was Added to Your Bloop Account"]);
    // The epoch bump forgets known devices but not sessions: this device stays signed in, with a fresh device cookie.
    expect(res.headers.getSetCookie().some((c) => c.startsWith("__Host-bloop_dev="))).toBe(true);
    expect((await me(m.sid)).signedIn).toBe(true);
  });

  const [mac, phone] = ["Macintosh; Intel Mac OS X 10_15_7", "iPhone; CPU iPhone OS 27_0 like Mac OS X"];
  it.each([
    [mac, "platform", "Mac"],
    [phone, "platform", "iPhone"],
    ["Windows NT 10.0; Win64; x64", undefined, "Windows"],
    [mac, "cross-platform", "Passkey"],
    ["a device nobody knows", "platform", "Passkey"],
  ])("AUTH-11 register: a passkey made on %s (%s) is called %s", async (device, authenticatorAttachment, name) => {
    const m = await member();
    const opt = await passkeyOptions(m.sid);
    const credential = { ...(await (await softKey()).register(opt.body.options)), authenticatorAttachment };
    const headers = { ...holding(opt, m.sid).headers, "User-Agent": `Mozilla/5.0 (${device})` };
    expect((await registration(opt, credential, m.sid, { headers })).body.name).toBe(name);
  });

  it("AUTH-11 register: an admin's new passkey is mailed to every admin", async () => {
    const vars = { vars: { ...VARS, ADMIN_EMAILS: `${ADMIN_ADDRESS},second@example.test` } };
    const a = await admin();
    const opt = await passkeyOptions(a.sid, vars);
    const res = await registration(opt, await (await softKey()).register(opt.body.options), a.sid, vars);
    expect(res.status).toBe(201);
    expect([ADMIN_ADDRESS, "second@example.test"].map((to) => readDevMailbox(to).length)).toEqual([1, 1]);
  });

  it("AUTH-11 register: a stale proof is reauth_required at the options and at the registration, and stores nothing", async () => {
    const m = await member();
    expect((await passkeyOptions(await session(m.id, Date.now() - DAY))).body.code).toBe("reauth_required");
    const opt = await passkeyOptions(m.sid);
    const credential = await (await softKey()).register(opt.body.options);
    await d1("UPDATE phone_session SET reauth_at = ? WHERE id_hash = ?", Date.now() - DAY, await hex(m.sid));
    const res = await registration(opt, credential, m.sid);
    const got = [res.status, res.body.code, await passkeysOf(m.id), readDevMailbox(m.email)];
    expect(got).toEqual([401, "reauth_required", 0, []]);
  });

  it("AUTH-12 binder and owner: no binder, another browser's binder, another member's session and a reauth challenge cannot register; a challenge works once", async () => {
    const [{ m: a }, b] = [await enrolled(), await member()];
    /** A registration on a fresh challenge (registration or reauth), sent with the cookies `headers` picks. */
    const attempt = async (headers: (opt: Reply) => Record<string, unknown>, purpose = "") => {
      const opt = purpose
        ? await post("/api/auth/passkey/options", { purpose }, cookie(a.sid))
        : await passkeyOptions(a.sid);
      const credential = await (await softKey()).register({
        challenge: opt.body.options.challenge,
        rp: { id: "localhost" },
      });
      return (await post("/api/me/passkeys", { challengeId: opt.body.challengeId, credential }, headers(opt))).body
        .code;
    };
    const other = await passkeyOptions(a.sid);
    const refused = [await attempt(() => cookie(a.sid)), await attempt(() => holding(other, a.sid))];
    refused.push(await attempt((opt) => holding(opt, b.sid)), await attempt((opt) => holding(opt, a.sid), "reauth"));
    expect(refused).toEqual(Array(4).fill("passkey_invalid"));
    const opt = await passkeyOptions(a.sid);
    const send = async () => registration(opt, await (await softKey()).register(opt.body.options), a.sid);
    expect([(await send()).status, (await send()).body.code]).toEqual([201, "passkey_invalid"]);
    expect([await passkeysOf(a.id), await passkeysOf(b.id)]).toEqual([2, 0]);
  });

  const forged: [string, SignInOptions] = ["a challenge the server did not make", { challenge: "A".repeat(43) }];
  it.each([...BAD_CEREMONIES, forged])("AUTH-12 register: %s is passkey_invalid and stores nothing", async (_n, o) => {
    const m = await member();
    const res = await registerWith(m, await softKey(), o);
    expect([res.status, res.body.code, await passkeysOf(m.id)]).toEqual([400, "passkey_invalid", 0]);
  });

  const roaming = { clientExtensionResults: { credProps: { rk: true } }, authenticatorAttachment: "cross-platform" };
  it.each([
    ["no extension results, no attachment", { clientExtensionResults: undefined, authenticatorAttachment: undefined }],
    ["extension results and a roaming attachment", roaming],
  ])("AUTH-11 lenient: a browser posting %s still registers", async (_n, shape) => {
    const m = await member();
    const opt = await passkeyOptions(m.sid);
    const credential = { ...(await (await softKey()).register(opt.body.options)), ...shape };
    expect((await registration(opt, credential, m.sid)).status).toBe(201);
  });

  it.each([
    [-7, 201, 200],
    [-257, 201, 200],
    [-35, 400, 400],
  ] as const)("AUTH-12 algorithms: COSE %s registers as %s and signs in as %s", async (alg, registered, signed) => {
    const [m, key] = [await member(), await softKey(alg)];
    expect([(await registerWith(m, key)).status, (await signInWith(key)).status]).toEqual([registered, signed]);
  });

  it.each([
    ["/account", "/account"],
    [undefined, "/library"],
  ])("AUTH-12 passkey sign-in: replaces the session as passkey:<id>; next=%s goes to %s", async (next, to) => {
    const { m, key } = await enrolled();
    const done = await signInWith(key, { ...(next ? { next } : {}), sid: m.sid });
    expect([done.status, done.body]).toEqual([200, { signedIn: true, next: to }]);
    const cookies = done.headers.getSetCookie().map((c) => c.split("=")[0]);
    expect(cookies).toEqual(expect.arrayContaining([SID, "__Host-bloop_dev"]));
    expect(await d1("SELECT 1 FROM phone_session WHERE id_hash = ?", await hex(m.sid))).toEqual([]);
    const [fresh] = await d1("SELECT method FROM phone_session WHERE id_hash = ?", await hex(sessionOf(done)));
    const [stored] = await d1("SELECT sign_count, last_used_at FROM passkey WHERE id = ?", key.id);
    const got = [fresh?.method, stored?.sign_count, typeof stored?.last_used_at];
    expect(got).toEqual([`passkey:${key.id}`, 1, "number"]);
  });

  it("AUTH-12 passkey sign-in: a member whose deletion is scheduled goes to /account, whatever page was asked for", async () => {
    const { m, key } = await enrolled();
    await d1("UPDATE app_user SET status = 'deleting', delete_after = ? WHERE id = ?", Date.now() + DAY, m.id);
    expect((await signInWith(key, { next: "/library" })).body).toEqual({ signedIn: true, next: "/account" });
  });

  it("AUTH-12 passkey sign-in: an assertion works once", async () => {
    const { key } = await enrolled();
    const opt = await post("/api/auth/passkey/options", {});
    const body = { challengeId: opt.body.challengeId, credential: await key.assert(opt.body.options) };
    const first = await post("/api/auth/passkey/verify", body, holding(opt));
    const second = await post("/api/auth/passkey/verify", body, holding(opt));
    expect([first.status, second.status, second.body.code]).toEqual([200, 400, "passkey_invalid"]);
  });

  const badSignIn: [string, SignInOptions][] = [...BAD_CEREMONIES, ["no binder cookie", { noBinder: true }]];
  it.each(badSignIn)("AUTH-12 passkey sign-in: %s is passkey_invalid, with no session and no cookie", async (_n, o) => {
    const { m, key } = await enrolled();
    const res = await signInWith(key, o);
    const got = [res.status, res.body.code, res.headers.getSetCookie(), await sessionsOf(m.id)];
    expect(got).toEqual([400, "passkey_invalid", [], 1]);
  });

  it.each([
    ["another local port", { origin: "http://localhost:8788" }, "origin_mismatch"],
    ["another rpId", { rpId: "evil.example" }, "rpid_mismatch"],
    ["no user verification", { uv: false }, "user_unverified"],
    ["no binder cookie", { noBinder: true }, "no_binder"],
  ] as [string, SignInOptions, string][])(
    "AUTH-12 passkey sign-in: %s logs one refusal line with its reason",
    async (_n, o, reason) => {
      const { key } = await enrolled();
      const seen = logs();
      await signInWith(key, o);
      expect(seen.lines.map((l) => JSON.parse(l))).toEqual([{ evt: "passkey_refused", purpose: "signin", reason }]);
    },
  );

  it("AUTH-12 passkey sign-in: a key that signs for another credential id, an unregistered key, a counter that went back, and a suspended member are refused", async () => {
    const [{ key, m }, stranger] = [await enrolled(), await softKey()];
    expect((await signInWith(key, { counter: 5 })).status).toBe(200);
    const results = [
      await signInWith(key, { counter: 3 }),
      await signInWith(key, { counter: 6, signWith: stranger }),
      await signInWith(stranger),
    ];
    await d1("UPDATE app_user SET suspended_at = 1 WHERE id = ?", m.id);
    results.push(await signInWith(key, { counter: 7 }));
    const answers = results.map((r) => [r.status, r.body.code, r.headers.getSetCookie()]);
    expect(answers).toEqual(Array(4).fill([400, "passkey_invalid", []]));
    expect(await sessionsOf(m.id)).toBe(2);
  });

  it("AUTH-12 reauth by passkey: the member's own credential makes a fresh proof, keeps the public id and marks the method; another member's credential proves nothing", async () => {
    const [{ m, key }, { key: foreign }] = [await enrolled(), await enrolled()];
    const stale = await session(m.id, Date.now() - DAY);
    const before = await publicIdOf(stale);
    const reauth = async (k: SoftKey) => {
      const opt = await post("/api/auth/passkey/options", { purpose: "reauth" }, cookie(stale));
      expect(opt.body.options.allowCredentials.map((c: J) => c.id)).toEqual([key.id]);
      const credential = await k.assert(opt.body.options);
      return post("/api/me/reauth/passkey", { challengeId: opt.body.challengeId, credential }, holding(opt, stale));
    };
    const refused = await reauth(foreign);
    const [row] = await d1("SELECT method FROM phone_session WHERE id_hash = ?", await hex(stale));
    expect([refused.status, refused.body.code, row?.method]).toEqual([400, "passkey_invalid", "code"]);
    const done = await reauth(key);
    expect([done.status, done.body]).toEqual([200, { reauthed: true }]);
    expect(await proofAfter(done, stale)).toEqual([before, `passkey:${key.id}`, true, true]);
  });

  it("AUTH-11 reauth by code: a code mailed to the member makes a fresh proof, keeps the public id, and unlocks a C+R write; another member's code does not", async () => {
    const [m, b] = [await member(), await member()];
    const stale = await session(m.id, Date.now() - DAY);
    const before = await publicIdOf(stale);
    const drop = async (sid: string) => {
      const res = await post("/api/me/passkeys/x", {}, { method: "DELETE", ...cookie(sid) });
      return [res.status, res.body.code];
    };
    expect(await drop(stale)).toEqual([401, "reauth_required"]);
    const theirs = await post("/api/me/reauth/code/request", {}, cookie(b.sid));
    const refused = await redeem("/api/me/reauth/code/verify", theirs, codeOf(b.email), cookie(stale));
    const got = [refused.status, refused.body.code, await drop(stale)];
    expect(got).toEqual([400, "code_invalid", [401, "reauth_required"]]);
    const asked = await post("/api/me/reauth/code/request", {}, cookie(stale));
    const subjects = readDevMailbox(m.email).map((x) => x.subject);
    expect([asked.status, subjects]).toEqual([202, ["Your Bloop Confirmation Code"]]);
    const done = await redeem("/api/me/reauth/code/verify", asked, codeOf(m.email), cookie(stale));
    expect([done.status, done.body]).toEqual([200, { reauthed: true }]);
    expect(await proofAfter(done, stale)).toEqual([before, "code", true, true]);
    expect((await drop(sessionOf(done)))[0]).toBe(404);
  });
});

describe("AUTH-14 email change", () => {
  beforeEach(() => clearDevMailbox());

  const ask = (sid: string, email: string) => post("/api/me/email/request", { email }, cookie(sid));
  const confirm = (asked: Reply, to: string, sid: string) =>
    redeem("/api/me/email/verify", asked, codeOf(to), cookie(sid));
  /** The whole change, from the member's session: the answer, and the revert token from the old address's mail. */
  const change = async (m: { sid: string; email: string }, to: string) => {
    const done = await confirm(await ask(m.sid, to), to, m.sid);
    const token = /#revert=([\w.-]+)/.exec(readDevMailbox(m.email).at(-1)?.text ?? "")?.[1] ?? "";
    return { done, token };
  };

  it("AUTH-14 change: the new address gets the code, the account moves, other devices sign out, this one stays, and the old address is told", async () => {
    const m = await member();
    const otherDevice = await session(m.id);
    const to = addr("new");
    const asked = await ask(m.sid, to);
    expect([asked.status, Object.keys(asked.body).sort()]).toEqual([202, ["challengeId", "ttlSeconds"]]);
    const mail = [readDevMailbox(m.email), readDevMailbox(to).map((x) => x.subject)];
    expect(mail).toEqual([[], ["Confirm Your New Email for Bloop"]]);
    const done = await confirm(asked, to, m.sid);
    expect([done.status, done.body]).toEqual([200, { email: to }]);
    expect(done.headers.getSetCookie().some((c) => c.startsWith("__Host-bloop_dev="))).toBe(true);
    const [row] = await d1("SELECT email, email_norm, device_epoch FROM app_user WHERE id = ?", m.id);
    expect(row).toEqual({ email: to, email_norm: to, device_epoch: 1 });
    expect(await signedIn(m.sid, otherDevice)).toEqual([true, false]);
    const notice = readDevMailbox(m.email);
    expect(notice.map((x) => x.subject)).toEqual(["Your Bloop Email Was Changed"]);
    expect(notice[0]?.text).toContain(`${to.slice(0, 1)}•••@example.test`);
    const [revert] = await d1("SELECT expires_at FROM email_code WHERE user_id = ? AND purpose = 'email_revert'", m.id);
    expect(Math.abs((revert?.expires_at as number) - (Date.now() + 7 * DAY))).toBeLessThan(HOUR);
  });

  it.each([
    ["an address that is a member's", async () => (await member()).email, 0],
    ["a blocked address", blocked, 0],
    ["a free address", async () => addr(), 1],
  ])("AUTH-14 request: %s gets the same 202 and row; mail leaves only for a free address", async (_n, make, mails) => {
    const [m, to] = [await member(), await make()];
    const res = await ask(m.sid, to);
    expect([res.status, Object.keys(res.body).sort()]).toEqual([202, ["challengeId", "ttlSeconds"]]);
    const sql = "SELECT count(*) AS n FROM email_code WHERE user_id = ? AND purpose = 'email_change'";
    expect([readDevMailbox(to).length, await count(sql, m.id)]).toEqual([mails, 1]);
  });

  it("AUTH-31 revert: while the old address can still take its account back, it cannot sign up as a new member", async () => {
    const m = await member();
    const { token } = await change(m, addr("new"));
    await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('signup', 'on', 0)");
    const refused = await verifyForced(await forcedCode(m.email));
    await d1("DELETE FROM setting WHERE key = 'signup'");
    expect([refused.body.code, await users(m.email)]).toEqual(["code_invalid", 0]);
    expect([(await post("/api/email/revert", { token })).status, await emailOf(m.id)]).toEqual([200, m.email]);
  });

  it("AUTH-14 owner and fresh: another member cannot finish this member's change; request and verify both need a fresh proof; a refused verify changes nothing", async () => {
    const [m, b] = [await member(), await member()];
    const to = addr("new");
    const asked = await ask(m.sid, to);
    const theirs = await confirm(asked, to, b.sid);
    expect([theirs.status, theirs.body.code]).toEqual([400, "code_invalid"]);
    await d1("UPDATE phone_session SET reauth_at = ? WHERE id_hash = ?", Date.now() - DAY, await hex(m.sid));
    const [again, done] = [await ask(m.sid, addr()), await confirm(asked, to, m.sid)];
    expect([again.body.code, done.body.code]).toEqual(["reauth_required", "reauth_required"]);
    expect([await emailOf(m.id), await emailOf(b.id)]).toEqual([m.email, b.email]);
  });

  it("AUTH-14 revert: the old address's link puts the address back, signs every device out, removes every passkey (one from before the change too), mails the old address, and works once", async () => {
    const m = await member();
    const [before, after] = [await softKey(), await softKey()];
    await registerWith(m, before);
    const { token } = await change(m, addr("new"));
    expect([token === "", (await registerWith(m, after)).status]).toEqual([false, 201]);
    const back = await post("/api/email/revert", { token });
    expect([back.status, back.body, await emailOf(m.id)]).toEqual([200, { reverted: true }, m.email]);
    const left = await count("SELECT count(*) AS n FROM passkey WHERE user_id = ?", m.id);
    expect([left, await count("SELECT count(*) AS n FROM phone_session WHERE user_id = ?", m.id)]).toEqual([0, 0]);
    expect([(await signInWith(before)).status, (await signInWith(after)).status]).toEqual([400, 400]);
    const mail = readDevMailbox(m.email).filter((x) => x.subject.startsWith("Your Bloop Email"));
    expect(mail.map((x) => x.subject)).toEqual(["Your Bloop Email Was Changed", "Your Bloop Email Is Back"]);
    expect(mail[1]?.text).toContain("Every passkey on the account was removed");
    const again = await post("/api/email/revert", { token });
    expect([again.status, again.body.code]).toEqual([400, "code_invalid"]);
  });

  it("AUTH-14 chain: a second change waits for the first one's revert link, and after A to B to C the first link still restores A", async () => {
    const m = await member();
    const { token } = await change(m, addr("b"));
    expect((await ask(m.sid, addr("c"))).body.code).toBe("forbidden");
    // The state a second change would leave: its own revert code, and the address moved on.
    const revert = { purpose: "email_revert", emailNorm: addr("b"), newEmailNorm: addr("c"), userId: m.id } as const;
    expect((await issueCode(dbOf(env.DB), PEPPER_A, revert, 600)).limited).toBe(false);
    await d1("UPDATE app_user SET email = ?, email_norm = ? WHERE id = ?", addr("c"), addr("c"), m.id);
    const back = await post("/api/email/revert", { token });
    expect([back.status, await emailOf(m.id)]).toEqual([200, m.email]);
  });
});

describe("terms a new member accepted", () => {
  beforeEach(async () => {
    clearDevMailbox();
    await d1("DELETE FROM invite");
    await d1("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('signup', 'on', 0)");
  });
  afterEach(() => d1("DELETE FROM setting WHERE key IN ('signup', 'preview_lockout', 'launch_mode')"));

  /** The `terms` fields of the member's export, from data.json as the archive holds it. */
  const exported = async (email: string) => {
    const id = (await d1("SELECT id FROM app_user WHERE email_norm = ?", email))[0]?.id as string;
    const snapshot = await takeSnapshot(libDbOf(env.DB), id, [], 1, Date.now());
    const { archive } = await buildExport(snapshot, "k".repeat(40));
    // data.json is the one stored run of the archive that is a JSON object.
    const stored = archive.segments.map(({ source }) =>
      "bytes" in source ? new TextDecoder().decode(source.bytes) : "",
    );
    const { account } = JSON.parse(stored.find((text) => text.startsWith("{")) as string);
    return [account.termsVersion, account.termsAcceptedAt] as [string | null, number | null];
  };

  it.each(["preview", "open"] as const)("AUTH-31 %s: the export holds the version the page showed", async (mode) => {
    const written = new RegExp(`^:::${mode}$[^]*?^version: (.+)$`, "m").exec(termsSource as string)?.[1];
    await setLaunchMode(mode);
    const shown = /Version (\d+\.\d+)\b/.exec(await (await hit("/terms")).text())?.[1];
    const email = addr("terms");
    const before = Date.now();
    expect((await verify(await requestCode(email), email)).status).toBe(200);
    const [version, at] = await exported(email);
    expect([written, shown, version]).toEqual([expect.any(String), written, written]);
    expect(at).toBeGreaterThanOrEqual(before);
  });

  it("AUTH-31 older rows: a member from before has no version and no time", async () => {
    expect(await exported((await member(addr())).email)).toEqual([null, null]);
  });
});
