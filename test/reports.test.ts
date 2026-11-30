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
const siteverify = { action: "report", calls: 0 };

beforeEach(async () => {
  await d1("DELETE FROM report");
  clearDevMailbox();
  siteverify.action = "report";
  siteverify.calls = 0;
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (
      String(input instanceof Request ? input.url : input) !==
      "https://challenges.cloudflare.com/turnstile/v0/siteverify"
    )
      return real(input, init);
    siteverify.calls++;
    const good = ((init as RequestInit).body as FormData).get("response") !== "bad-token";
    return Response.json(
      good ? { success: true, hostname: "localhost", action: siteverify.action } : { success: false },
    );
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const count = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0]?.n as number;
const send = (body: Record<string, unknown>, o: { key?: string; vars?: Record<string, string>; ip?: string } = {}) =>
  api<J>("/api/reports", {
    body: {
      category: "illegal_content",
      detail: "A slide shows a thing it should not.",
      turnstile: "t",
      ...body,
    },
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
    siteverify.action = action;
    const res = await send({ turnstile: token, detail: `spam ${crypto.randomUUID()}` }, { vars });
    expect([res.status, res.body.code]).toEqual([403, "turnstile_failed"]);
    expect(await count("SELECT count(*) AS n FROM report WHERE detail LIKE 'spam %'")).toBe(0);
    expect(readDevMailbox("admin@example.test")).toEqual([]);
  });

  it("OSA-06 order: the platform limit answers before Turnstile is asked", async () => {
    const refusing = { limit: async () => ({ success: false }) } as never;
    const res = await send({}, { vars: { ...TURNSTILE, RL_REPORT: refusing }, ip: freshIp() });
    expect([res.status, siteverify.calls]).toEqual([429, 0]);
  });

  it.each([
    ["an unknown category", { category: "spite" }],
    ["no detail", { detail: "   " }],
    ["a detail over 1,000 characters", { detail: "x".repeat(1001) }],
    ["an address that is not one", { email: "not-an-address" }],
    ["a key the form does not have", { fileId: "f1" }],
  ])("OSA-06 shape: %s is refused with no row", async (_n, body) => {
    const before = await count("SELECT count(*) AS n FROM report");
    const res = await send(body);
    expect(res.status).toBe(400);
    expect(await count("SELECT count(*) AS n FROM report")).toBe(before);
  });

  it.each([
    ["a library file on show", { source: "library", ref: "LIBFILE1:3" }, "LIBFILE1"],
    ["a guest file on show", { source: "guest", ref: "g/abc" }, null],
  ])("OSA-06 a report from a Screen with %s takes its file id from the Screen object", async (_n, file, expected) => {
    const scr = await screen("live");
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at) VALUES (?1, ?2, 'live', 'owner', 1)",
      `s-${scr.ref}`,
      scr.ref,
    );
    await runInDurableObject(screenObject(scr.ref), (inst) => {
      const self = inst as unknown as { m: { session: unknown } };
      self.m = {
        ...self.m,
        session: {
          items: [{ id: "i1", kind: "file", name: "a.pptx", type: "pptx", ...file }],
          shown: { item: "i1", page: 1, present: false },
        },
      };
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
    const res = await send({
      category: "child_safety",
      detail: "private words",
      email: " Ada@Example.test ",
      s: ref,
    });
    expect([res.status, res.body]).toEqual([201, { received: true }]);
    expect(
      await d1(
        "SELECT channel, session_id, file_id, reporter_email, category FROM report WHERE detail = 'private words'",
      ),
    ).toEqual([
      {
        channel: "screen",
        session_id: "s-new",
        file_id: null,
        reporter_email: "ada@example.test",
        category: "child_safety",
      },
    ]);
    const [mail] = readDevMailbox("admin@example.test");
    expect(mail?.subject).toBe("New bloop Report");
    expect(mail?.text).toContain("child safety report");
    expect(mail?.text).not.toContain("private words");
  });

  it.each([
    ["with a key", crypto.randomUUID()],
    ["without a key", undefined],
  ])("OSA-01 a report made through the route %s can be dismissed by an admin", async (_n, key) => {
    const detail = `triage ${crypto.randomUUID()}`;
    expect((await send({ detail }, key ? { key } : {})).status).toBe(201);
    const [row] = await d1("SELECT id FROM report WHERE detail = ?", detail);
    const owner = await admin();
    const res = await api<J>(`/api/admin/reports/${row?.id}/resolve`, {
      body: { action: "dismiss", reason: "checked" },
      ...cookie(owner.sid),
    });
    expect(res.status).toBe(200);
    expect(await d1("SELECT status, resolution FROM report WHERE id = ?", row?.id)).toEqual([
      { status: "resolved", resolution: "dismissed" },
    ]);
  });

  /** Moves the clock to a minute into the next mail window. */
  const alignToWindow = () => later(10 * 60_000 - (Date.now() % (10 * 60_000)) + 60_000);

  it.each([
    ["three reports inside one window mail once", [0, 1, 2], "illegal_content", 1],
    ["a steady trickle mails once per window, not once ever", [0, 6, 12, 18], "illegal_content", 2],
    ["a child-safety report always mails", [0, 1, 2], "child_safety", 3],
  ])("OSA-06 flood: %s", async (_n, minutes, category, mails) => {
    alignToWindow();
    let at = 0;
    for (const m of minutes) {
      later((m - at) * 60_000);
      at = m;
      expect((await send({ category, detail: `flood ${m}` })).status).toBe(201);
    }
    expect(readDevMailbox("admin@example.test")).toHaveLength(mails);
  });

  it("a resent form with the same key is the same report: one row, one mail", async () => {
    const key = crypto.randomUUID();
    const detail = `once ${key}`;
    const first = await send({ detail }, { key });
    const again = await send({ detail }, { key });
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(await count("SELECT count(*) AS n FROM report WHERE detail = ?", detail)).toBe(1);
    expect(readDevMailbox("admin@example.test")).toHaveLength(1);
  });
});

const SECRET = "tally-signing-secret-for-tests";
const sign = async (secret: string, text: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)))),
  );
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
        {
          key: "q3",
          label: "Your role",
          type: "INPUT_TEXT",
          value: o.role ?? "Teacher",
        },
      ],
    },
  });
const hook = (text: string, signature: string | null, vars: Record<string, string> = HOOK_VARS) =>
  api<J>("/api/hooks/tally", {
    body: text,
    vars,
    headers: signature === null ? {} : { "Tally-Signature": signature },
  });
const waiting = (email: string) => d1("SELECT email_norm, source, answers FROM waitlist WHERE email_norm = ?", email);
const addr = () => `w-${crypto.randomUUID().slice(0, 8)}@example.test`;
const DAY = 86_400_000;

describe("Tally webhook", () => {
  it("WAIT-01 accepts a signed body: the address, its source and answers land in the waitlist, and a resend updates the row", async () => {
    const email = addr();
    const body = payload(email);
    expect((await hook(body, await sign(SECRET, body))).status).toBe(200);
    expect(await waiting(email)).toEqual([
      {
        email_norm: email,
        source: "landing",
        answers: '{"Your role":"Teacher"}',
      },
    ]);
    const next = payload(email, { role: "Admin" });
    expect((await hook(next, await sign(SECRET, next))).status).toBe(200);
    expect(await waiting(email)).toEqual([
      {
        email_norm: email,
        source: "landing",
        answers: '{"Your role":"Admin"}',
      },
    ]);
  });

  it.each([
    ["no signature", async () => null, HOOK_VARS],
    ["a signature under another secret", (body: string) => sign("another-secret", body), HOOK_VARS],
    ["a signature of another body", () => sign(SECRET, "another body"), HOOK_VARS],
    ["a signature that is not base64", async () => "%%%", HOOK_VARS],
    [
      "no secret configured, even for a body signed with the secret",
      (body: string) => sign(SECRET, body),
      { ...HOOK_VARS, TALLY_SIGNING_SECRET: "" },
    ],
  ])("WAIT-01 forged: %s is refused and writes nothing", async (_n, signature, vars) => {
    const email = addr();
    const body = payload(email);
    const res = await hook(body, await signature(body), vars);
    expect([res.status, await waiting(email)]).toEqual([401, []]);
  });

  it.each([
    ["older than the retry window", Date.now() - 3 * DAY],
    ["from the future", Date.now() + DAY],
  ])("WAIT-01 stale: a validly signed body %s is refused and writes nothing", async (_n, at) => {
    const email = addr();
    const body = payload(email, { at });
    const res = await hook(body, await sign(SECRET, body));
    expect([res.status, await waiting(email)]).toEqual([400, []]);
  });

  it("WAIT-01 replay: a signed body sent again after its row was deleted does not bring the row back", async () => {
    const email = addr();
    const body = payload(email);
    const signature = await sign(SECRET, body);
    expect((await hook(body, signature)).status).toBe(200);
    await d1("DELETE FROM waitlist WHERE email_norm = ?", email);
    expect((await hook(body, signature)).status).toBe(200);
    expect(await waiting(email)).toEqual([]);
  });

  it("WAIT-01 blocked: a blocked address is acknowledged so Tally does not retry, and is not stored", async () => {
    const email = addr();
    await d1(
      "INSERT INTO email_block (email_hash, reason, created_at) VALUES (?, 'banned', 1)",
      `v1:${await hmacHex(HOOK_VARS.CODE_PEPPER, email)}`,
    );
    const body = payload(email);
    const res = await hook(body, await sign(SECRET, body));
    expect([res.status, await waiting(email)]).toEqual([200, []]);
  });
});
