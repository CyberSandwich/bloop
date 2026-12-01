// Reports and the Tally waitlist webhook, at the route: OSA-06 (report spam) and WAIT-01 (a forged or stale webhook).
// `siteverify` stands in for Cloudflare's Turnstile; every other limit and check is the Worker's own.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { hmacHex } from "../src/worker/ids.ts";
import { admin, api, cookie, d1, freshIp, later, screen, screenObject } from "./harness.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are read by key across shapes
type J = Record<string, any>;

const TURNSTILE = {
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
};
let siteverifyAction = "report";

beforeEach(async () => {
  await d1("DELETE FROM report");
  clearDevMailbox();
  siteverifyAction = "report";
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== "https://challenges.cloudflare.com/turnstile/v0/siteverify") return real(input, init);
    const good = ((init as RequestInit).body as FormData).get("response") !== "bad-token";
    const verdict = { success: true, hostname: "localhost", action: siteverifyAction };
    return Response.json(good ? verdict : { success: false });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const count = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0]?.n as number;
const mails = () => readDevMailbox("admin@example.test");
const send = (body: Record<string, unknown>, o: { key?: string; vars?: Record<string, string>; ip?: string } = {}) =>
  api<J>("/api/reports", {
    body: { category: "illegal_content", detail: "A slide shows a thing it should not.", turnstile: "t", ...body },
    vars: o.vars ?? TURNSTILE,
    ...(o.key ? { headers: { "Idempotency-Key": o.key } } : {}),
    ...(o.ip ? { ip: o.ip } : {}),
  });

describe("reports", () => {
  it.each([
    ["a rejected token", "bad-token", "report", TURNSTILE],
    ["a token made for the sign-in form", "t", "signin", TURNSTILE],
    ["no Turnstile secret", "t", "report", { TURNSTILE_SECRET_KEY: "" }],
  ])("OSA-06 turnstile: %s is turnstile_failed, with no row and no mail", async (_n, token, action, vars) => {
    siteverifyAction = action;
    const res = await send({ turnstile: token, detail: `spam ${crypto.randomUUID()}` }, { vars });
    expect([res.status, res.body.code]).toEqual([403, "turnstile_failed"]);
    expect(await count("SELECT count(*) AS n FROM report WHERE detail LIKE 'spam %'")).toBe(0);
    expect(mails()).toEqual([]);
  });

  it("OSA-06 order: the platform limit answers before Turnstile, so a bad token under the limit is 429", async () => {
    const refusing = { limit: async () => ({ success: false }) } as never;
    const res = await send({ turnstile: "bad-token" }, { vars: { ...TURNSTILE, RL_REPORT: refusing }, ip: freshIp() });
    expect(res.status).toBe(429);
  });

  it.each([
    ["an unknown category", { category: "spite" }],
    ["no detail", { detail: "   " }],
    ["a detail over 1,000 characters", { detail: "x".repeat(1001) }],
    ["an address that is not one", { email: "not-an-address" }],
    ["a key the form does not have", { fileId: "f1" }],
  ])("OSA-06 shape: %s is refused with no row", async (_n, body) => {
    const before = await count("SELECT count(*) AS n FROM report");
    expect((await send(body)).status).toBe(400);
    expect(await count("SELECT count(*) AS n FROM report")).toBe(before);
  });

  it.each([
    ["a library file on show", { source: "library", ref: "LIBFILE1:3" }, "LIBFILE1"],
    ["a guest file on show", { source: "guest", ref: "g/abc" }, null],
  ])("OSA-06 a report from a Screen with %s takes its file id from the Screen object", async (_n, file, expected) => {
    const scr = await screen("live");
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at) VALUES ('s-' || ?1, ?1, 'live', 'owner', 1)",
      scr.ref,
    );
    await runInDurableObject(screenObject(scr.ref), (inst) => {
      const self = inst as unknown as { m: { session: unknown } };
      const items = [{ id: "i1", kind: "file", name: "a.pptx", type: "pptx", ...file }];
      self.m = { ...self.m, session: { items, shown: { item: "i1", page: 1, present: false } } };
    });
    const detail = `shown ${crypto.randomUUID()}`;
    expect((await send({ detail, s: scr.ref })).status).toBe(201);
    expect(await d1("SELECT file_id FROM report WHERE detail = ?", detail)).toEqual([{ file_id: expected }]);
  });

  it("a report from a Screen names its session, never a file, and the admin mail holds nothing the reporter typed", async () => {
    const ref = "Zm9vYmFyYmF6cXV4MTIzNA";
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at) VALUES ('s-old', ?1, 'live', 'owner', 1), ('s-new', ?1, 'live', 'owner', 2)",
      ref,
    );
    const res = await send({ category: "child_safety", detail: "private words", email: " Ada@Example.test ", s: ref });
    expect([res.status, res.body]).toEqual([201, { received: true }]);
    const [row] = await d1("SELECT * FROM report WHERE detail = 'private words'");
    const want = { channel: "screen", session_id: "s-new", file_id: null, reporter_email: "ada@example.test" };
    expect(row).toMatchObject({ ...want, category: "child_safety" });
    const [mail] = mails();
    expect(mail?.subject).toBe("New bloop Report");
    expect(mail?.text).toContain("child safety report");
    expect(mail?.text).not.toContain("private words");
  });

  it.each([
    ["with a key, sent twice, is one row", crypto.randomUUID()],
    ["without a key", undefined],
  ])("OSA-01 OSA-06 a report made through the route %s and can be dismissed by an admin", async (_n, key) => {
    const detail = `triage ${crypto.randomUUID()}`;
    for (const _ of key ? [1, 2] : [1]) expect((await send({ detail }, key ? { key } : {})).status).toBe(201);
    const rows = await d1("SELECT id FROM report WHERE detail = ?", detail);
    expect(rows).toHaveLength(1);
    const owner = await admin();
    const dismiss = { body: { action: "dismiss", reason: "checked" }, ...cookie(owner.sid) };
    expect((await api<J>(`/api/admin/reports/${rows[0]?.id}/resolve`, dismiss)).status).toBe(200);
    const [after] = await d1("SELECT status, resolution FROM report WHERE id = ?", rows[0]?.id);
    expect(after).toEqual({ status: "resolved", resolution: "dismissed" });
  });

  it.each([
    ["three reports inside one window mail once", [0, 1, 2], "illegal_content", 1],
    ["a steady trickle mails once per window, not once ever", [0, 6, 12, 18], "illegal_content", 2],
    ["a child-safety report always mails", [0, 1, 2], "child_safety", 3],
  ])("OSA-06 flood: %s", async (_n, minutes, category, expected) => {
    // A minute into the next 10-minute mail window.
    later(10 * 60_000 - (Date.now() % (10 * 60_000)) + 60_000);
    let at = 0;
    for (const m of minutes) {
      later((m - at) * 60_000);
      at = m;
      expect((await send({ category, detail: `flood ${m}` })).status).toBe(201);
    }
    expect(mails()).toHaveLength(expected);
  });
});

const SECRET = "tally-signing-secret-for-tests";
const sign = async (secret: string, text: string) => {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text)))));
};
const HOOK_VARS = { TALLY_SIGNING_SECRET: SECRET, CODE_PEPPER: "p".repeat(40) };
const payload = (email: string, o: { at?: number; role?: string } = {}) =>
  JSON.stringify({
    eventId: crypto.randomUUID(),
    eventType: "FORM_RESPONSE",
    createdAt: new Date(o.at ?? Date.now()).toISOString(),
    data: {
      fields: [
        { key: "q1", label: "Email", type: "INPUT_EMAIL", value: email },
        { key: "q2", label: "source", type: "HIDDEN_FIELDS", value: "landing" },
        { key: "q3", label: "Your role", type: "INPUT_TEXT", value: o.role ?? "Teacher" },
      ],
    },
  });
const hook = (text: string, signature: string | null, vars: Record<string, string> = HOOK_VARS) =>
  api<J>("/api/hooks/tally", { body: text, vars, headers: signature === null ? {} : { "Tally-Signature": signature } });
const waiting = (email: string) => d1("SELECT email_norm, source, answers FROM waitlist WHERE email_norm = ?", email);
const addr = () => `w-${crypto.randomUUID().slice(0, 8)}@example.test`;
const DAY = 86_400_000;

describe("Tally webhook", () => {
  it("WAIT-01 a signed body lands in the waitlist, a resend updates the row, and a replay after the row's deletion does not bring it back", async () => {
    const email = addr();
    const row = (role: string) => [{ email_norm: email, source: "landing", answers: `{"Your role":"${role}"}` }];
    const body = payload(email);
    expect((await hook(body, await sign(SECRET, body))).status).toBe(200);
    expect(await waiting(email)).toEqual(row("Teacher"));
    const next = payload(email, { role: "Admin" });
    const signature = await sign(SECRET, next);
    expect((await hook(next, signature)).status).toBe(200);
    expect(await waiting(email)).toEqual(row("Admin"));
    await d1("DELETE FROM waitlist WHERE email_norm = ?", email);
    expect((await hook(next, signature)).status).toBe(200);
    expect(await waiting(email)).toEqual([]);
  });

  const signed = (body: string) => sign(SECRET, body);
  it.each([
    ["forged: no signature", async () => null, HOOK_VARS, 0, 401],
    ["forged: a signature under another secret", (body: string) => sign("another-secret", body), HOOK_VARS, 0, 401],
    ["forged: a signature of another body", () => sign(SECRET, "another body"), HOOK_VARS, 0, 401],
    ["forged: a signature that is not base64", async () => "%%%", HOOK_VARS, 0, 401],
    ["no secret configured, for a signed body", signed, { ...HOOK_VARS, TALLY_SIGNING_SECRET: "" }, 0, 401],
    ["stale: a signed body older than the retry window", signed, HOOK_VARS, -3 * DAY, 400],
    ["stale: a signed body from the future", signed, HOOK_VARS, DAY, 400],
    ["blocked: a blocked address is acknowledged so Tally does not retry", signed, HOOK_VARS, 0, 200],
  ])("WAIT-01 %s, and nothing is written", async (name, signature, vars, offset, status) => {
    const email = addr();
    if (name.startsWith("blocked"))
      await d1(
        "INSERT INTO email_block (email_hash, reason, created_at) VALUES (?, 'banned', 1)",
        `v1:${await hmacHex(HOOK_VARS.CODE_PEPPER, email)}`,
      );
    const body = payload(email, { at: Date.now() + offset });
    const res = await hook(body, await signature(body), vars);
    expect([res.status, await waiting(email)]).toEqual([status, []]);
  });
});
