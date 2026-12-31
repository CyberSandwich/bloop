// Reports and the Tally waitlist webhook, at the route: OSA-06 (report spam) and WAIT-01 (a forged or stale webhook).
// `siteverify` stands in for Cloudflare's Turnstile; every other limit and check is the Worker's own.
import { createExecutionContext, runInDurableObject, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dbOf } from "../src/worker/auth/db.ts";
import { clearDevMailbox, readDevMailbox } from "../src/worker/auth/email.ts";
import { configFor } from "../src/worker/config.ts";
import { hmacHex, newRef } from "../src/worker/ids.ts";
import worker from "../src/worker/index.ts";
import { COPIES_MAX_BYTES, holdFiles, releaseHolds, settleHolds } from "../src/worker/library/hold.ts";
import { isWithheld } from "../src/worker/moderation/told.ts";
import { tellUntoldReports } from "../src/worker/moderation/untold.ts";
import { bucketOf, R2GuestDrop } from "../src/worker/seams/guest-drop/r2.ts";
import { spendFor } from "../src/worker/spend/guard.ts";
import {
  admin,
  api,
  cookie,
  d1,
  freshIp,
  later,
  member,
  request,
  screen,
  screenObject,
  session,
  setLaunchMode,
  stagePut,
} from "./harness.ts";
import { approveAs, as, libraryFile, listed, pairedMember } from "./library-live.ts";
import { validPdf } from "./zip-builder.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are read by key across shapes
type J = Record<string, any>;

const TURNSTILE = {
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
};
let siteverifyAction = "report";
/** Each case takes a day of its own, so it has the admin's whole allowance of report mails. */
let day = 0;

beforeEach(async () => {
  await d1("DELETE FROM report");
  clearDevMailbox();
  later(++day * 86_400_000);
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

/** Filed with the National Crime Agency, whatever this site made of it. */
const NCA = { category: "other", nca_ref: "NCA-1", resolution: "dismissed" };
const count = async (sql: string, ...binds: unknown[]) => (await d1(sql, ...binds))[0]?.n as number;
const mails = () => readDevMailbox("admin@example.test");
/** What a Screen's link says besides `s`: the first item of the session approved at 1, as `showing` stages it. */
const PRESSED = "1.i1";
const send = (body: Record<string, unknown>, o: { key?: string; vars?: Record<string, string>; ip?: string } = {}) =>
  api<J>("/api/reports", {
    body: {
      ...{ category: "illegal_content", detail: "A slide shows a thing it should not.", turnstile: "t" },
      ...(body.s ? { on: PRESSED } : {}),
      ...body,
    },
    vars: o.vars ?? TURNSTILE,
    ...(o.key ? { headers: { "Idempotency-Key": o.key } } : {}),
    ...(o.ip ? { ip: o.ip } : {}),
  });

/** Puts `file` on show on `ref`'s screen, in a session of `userId`'s. */
async function showing(ref: string, file: { source: string; ref: string }, userId: string | null = null) {
  await d1(
    "INSERT INTO session (id, screen_ref, mode, kind, claimed_at, user_id) VALUES (?1, ?2, 'live', ?3, 1, ?4)",
    ...[`of-${file.ref.slice(2)}`, ref, userId ? "owner" : "guest", userId],
  );
  await runInDurableObject(screenObject(ref), (inst) => {
    const self = inst as unknown as { m: { session: unknown } };
    const items = [{ id: "i1", kind: "file", name: "a.pdf", type: "pdf", ...file }];
    self.m = { ...self.m, session: { approvedAt: 1, items, shown: { item: "i1", page: 1, present: false } } };
  });
}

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

  it.each([
    ["a detail over 1,000 characters", { detail: "x".repeat(1001) }],
    ["a key the form does not have", { fileId: "f1" }],
    ["words where the item's id belongs", { s: "Zm9vYmFyYmF6cXV4MTIzNA", on: "1.the third slide" }],
  ])("OSA-06 shape: %s is refused with no row", async (_n, body) => {
    const before = await count("SELECT count(*) AS n FROM report");
    expect((await send(body)).status).toBe(400);
    expect(await count("SELECT count(*) AS n FROM report")).toBe(before);
  });

  it.each([
    ["a library file on show", { source: "library", ref: "LIBFILE1:3" }, "LIBFILE1", ""],
    // Break: one that is no file leaves nothing of itself, or the names typed into it go into the report.
    [
      "a wheel on show",
      { kind: "module", module: "wheel", title: "Ada and Ben", ref: "WHEEL1:2" },
      "WHEEL1",
      "On the Screen: wheel.\n",
    ],
    [
      "a link on show",
      { kind: "link", title: "Ada", url: "https://example.com/a", ref: "l" },
      null,
      "On the Screen: a link to https://example.com/a\n",
    ],
  ])("OSA-06 a report from a Screen with %s says what stands there", async (_n, file, expected, line) => {
    const scr = await screen("live");
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at) VALUES ('s-' || ?1, ?1, 'live', 'owner', 1)",
      scr.ref,
    );
    await runInDurableObject(screenObject(scr.ref), (inst) => {
      const self = inst as unknown as { m: { session: unknown } };
      const items = [{ id: "i1", kind: "file", name: "a.pptx", type: "pptx", ...file }];
      self.m = { ...self.m, session: { approvedAt: 1, items, shown: { item: "i1", page: 1, present: false } } };
    });
    const detail = `shown ${crypto.randomUUID()}`;
    expect((await send({ detail, s: scr.ref })).status).toBe(201);
    expect(await d1("SELECT file_id, detail FROM report")).toEqual([{ file_id: expected, detail: line + detail }]);
  });

  // Break: the presenter moves on while the form is filled in, and the next file is the one reported, copied and judged.
  it.each([
    ["the item it was pressed on, no longer on the stage", "1.i1", "LIBFILE1", ""],
    ["another session's item of the same id", "2.i1", null, "On the Screen when this was sent: file LIBFILE2.\n"],
  ])("OSA-06 a report whose link names %s takes no other for it", async (_n, on, expected, line) => {
    const scr = await screen("live");
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at) VALUES ('s-' || ?1, ?1, 'live', 'owner', 1)",
      scr.ref,
    );
    await runInDurableObject(screenObject(scr.ref), (inst) => {
      const self = inst as unknown as { m: { session: unknown } };
      const items = [1, 2].map((n) => {
        const ref = `LIBFILE${n}:1`;
        return { id: `i${n}`, kind: "file", name: "a.pdf", type: "pdf", source: "library", ref };
      });
      self.m = { ...self.m, session: { approvedAt: 1, items, shown: { item: "i2", page: 1, present: false } } };
    });
    expect((await send({ detail: "x", s: scr.ref, on })).status).toBe(201);
    expect(await d1("SELECT file_id, detail FROM report")).toEqual([{ file_id: expected, detail: `${line}x` }]);
  });

  // Break: who presses End first, as the help says to, reports nothing; or the next person's file on that Screen.
  it("OSA-06 a report sent after End names its own session and the files it had, and nothing of the next one", async () => {
    const { m, scr, pid } = await pairedMember();
    const file = await libraryFile(m.id, {}, "theirs");
    await listed(pid, m.sid);
    const approved = await approveAs(pid, m.sid, [file.ref]);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const view = (await api<J>("/api/screen/state", { auth: scr.sid })).body;
    expect((await api("/api/screen/end", { auth: scr.sid, body: {} })).status).toBe(200);
    const [mine] = await d1("SELECT id FROM session WHERE screen_ref = ?", scr.ref);
    await showing(scr.ref, { source: "library", ref: "NEXTFILE:1" }, m.id);
    const on = `${view.approvedAt}.${view.items[0].id}`;
    expect((await send({ detail: "x", s: scr.ref, on })).status).toBe(201);
    expect(await d1("SELECT session_id, file_id, detail FROM report")).toEqual([
      {
        session_id: mine?.id,
        file_id: null,
        detail: `The session had ended when this was sent. Files in that session: file ${file.id}.\nx`,
      },
    ]);
  });

  // Break: the tick or the address stops being asked for, or a report with neither is turned away.
  it("an intimate image report by or for the person in it needs the tick and an address; any other is taken without", async () => {
    const image = (body: Record<string, unknown>) =>
      send({ category: "intimate_image", detail: "on a slide", ...body });
    const email = "ada@example.test";
    const refused = [{ standing: "self", declared: true }, { standing: "acting", email }, { standing: "self" }];
    for (const body of refused) expect((await image(body)).status, JSON.stringify(body)).toBe(400);
    expect(await count("SELECT count(*) AS n FROM report")).toBe(0);
    const taken = [
      { standing: "self", declared: true, email },
      { standing: "acting", declared: true, email },
    ];
    for (const body of [...taken, { standing: "neither" }, {}])
      expect((await image(body)).status, JSON.stringify(body)).toBe(201);
    expect((await d1("SELECT detail FROM report")).map((r) => r.detail).sort()).toEqual([
      "By someone acting for the person in it. Declared true. on a slide",
      "Did not say who is in it. on a slide",
      "Neither of the person reporting nor for the person in it. on a slide",
      "Of the person reporting. Declared true. on a slide",
    ]);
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
    expect(mail?.subject).toBe("Urgent Bloop Report: Child Safety");
    expect(mail?.text).toContain("child safety report");
    expect(mail?.text).not.toContain("private words");
  });

  it("a reporter's address is in the admin's list, and in no answer to anyone else", async () => {
    const email = "reporter@example.test";
    const sent = await send({ category: "intimate_image", standing: "self", declared: true, email });
    const path = "/api/admin/reports";
    expect((await api<J>(path, cookie((await admin()).sid))).body.reports).toMatchObject([{ email }]);
    const others = [sent, await api(path), await api(path, cookie(await session((await member()).id)))];
    expect(others.map((r) => r.status)).toEqual([201, 404, 404]);
    expect(JSON.stringify(others.map((r) => r.body))).not.toContain(email);
  });

  it("OSA-01 OSA-06 a report made through the route with a key, sent twice, is one row and can be dismissed by an admin", async () => {
    const key = crypto.randomUUID();
    const detail = `triage ${crypto.randomUUID()}`;
    for (const _ of [1, 2]) expect((await send({ detail }, { key })).status).toBe(201);
    const rows = await d1("SELECT id FROM report WHERE detail = ?", detail);
    expect(rows).toHaveLength(1);
    const owner = await admin();
    const dismiss = { body: { action: "dismiss", reason: "checked" }, ...cookie(owner.sid) };
    expect((await api<J>(`/api/admin/reports/${rows[0]?.id}/resolve`, dismiss)).status).toBe(200);
    const [after] = await d1("SELECT status, resolution FROM report WHERE id = ?", rows[0]?.id);
    expect(after).toEqual({ status: "resolved", resolution: "dismissed" });
  });

  it.each([
    ["three reports inside one window mail once", [0, 1, 2], "illegal_content", 1, "New Bloop Report"],
    ["a steady trickle mails once per window", [0, 6, 12, 18], "illegal_content", 2, "New Bloop Report"],
    ["a child-safety report always mails", [0, 1, 2], "child_safety", 3, "Urgent Bloop Report: Child Safety"],
    ["an intimate image always mails", [0, 1, 2], "intimate_image", 3, "Urgent Bloop Report: Intimate Image"],
  ])("OSA-06 flood: %s", async (_n, minutes, category, expected, subject) => {
    // A minute into the next 10-minute mail window.
    later(10 * 60_000 - (Date.now() % (10 * 60_000)) + 60_000);
    let at = 0;
    for (const m of minutes) {
      later((m - at) * 60_000);
      at = m;
      expect((await send({ category, detail: `flood ${m}` })).status).toBe(201);
    }
    expect(mails().map((m) => m.subject)).toEqual(Array(expected).fill(subject));
  });

  it("OSA-06 mail: past the allowance of report mails one says more are waiting, and every report is kept", async () => {
    for (let i = 0; i < 13; i++) {
      expect((await send({ category: "child_safety", detail: `report ${i}` }, { ip: freshIp() })).status).toBe(201);
    }
    expect(await count("SELECT count(*) AS n FROM report")).toBe(13);
    const subjects = mails().map((m) => m.subject);
    expect(subjects).toEqual([
      ...Array(10).fill("Urgent Bloop Report: Child Safety"),
      "Bloop Reports Open: 11 Child Safety, 0 Other",
    ]);
  });

  // Break: a member learns of a suspension or a disabled file from nothing but a refusal, or learns of a child abuse report.
  it.each([
    ["illegal_content", 1],
    ["child_safety", 0],
  ])(
    "Terms 7.5: disabling, suspending and closing over a %s report each send the member %i mail, and the answer says so",
    async (category, sent) => {
      const owner = await admin();
      const m = await member();
      const file = await libraryFile(m.id, {}, "hello");
      const id = crypto.randomUUID().replaceAll("-", "").slice(0, 22);
      await d1(
        "INSERT INTO report (id, created_at, channel, category, detail, file_id) VALUES (?, ?, 'site', ?, 'x', ?)",
        ...[id, Date.now(), category, file.id],
      );
      const act = (path: string, body: object) =>
        api<J>(`/api/admin/${path}`, {
          body: { ...body, reason: "the admin's own note" },
          vars: HOOK_VARS,
          ...cookie(owner.sid),
        });
      const told = { mailed: sent === 1, withheld: sent === 0 };
      expect((await act(`reports/${id}/resolve`, { action: "disable" })).body).toMatchObject(told);
      expect((await act(`members/${m.id}/suspend`, {})).body).toMatchObject(told);
      expect((await act(`members/${m.id}/close`, {})).body).toMatchObject(told);
      const got = readDevMailbox(m.email);
      expect(got.map((mail) => mail.subject)).toEqual(
        sent
          ? [
              "A File of Yours Was Disabled",
              "Your Bloop Account Is Suspended",
              expect.stringContaining("Will Be Deleted"),
            ]
          : [],
      );
      for (const { text } of got) {
        expect(text).toMatch(/\/terms#7\.[34]\n/);
        expect(text).toContain("reply to this email and say why");
        expect(text).not.toContain("own note");
      }
    },
  );

  // Break: a mail names a section of the other launch mode's Terms, which says something else or is not there.
  it.each(["preview", "open"] as const)(
    "Terms 7.5 in %s mode: each mail links the section of the Terms in force that it relies on",
    async (mode) => {
      await setLaunchMode(mode);
      try {
        const owner = await admin();
        const m = await member();
        const file = await libraryFile(m.id, {}, "hello");
        const id = newRef();
        await d1(
          "INSERT INTO report (id, created_at, channel, category, detail, file_id) VALUES (?, ?, 'site', 'other', 'x', ?)",
          ...[id, Date.now(), file.id],
        );
        const act = (path: string, body: object = {}) =>
          api(`/api/admin/${path}`, { body: { ...body, reason: "r" }, vars: HOOK_VARS, ...cookie(owner.sid) });
        await act(`reports/${id}/resolve`, { action: "disable" });
        await act(`members/${m.id}/suspend`);
        await act(`members/${m.id}/close`);
        const terms = (await api<string>("/terms")).body;
        const relied = readDevMailbox(m.email).map(({ text }) => {
          const [, named, linked] = /section (\S+) of the Terms: \S+\/terms#(\S+)\n/.exec(text) ?? [];
          expect(named).toBe(linked);
          return new RegExp(`<p class="clause" id="${linked}">.*`).exec(terms)?.[0];
        });
        const suspend = expect.stringMatching(/Bloop may <strong>suspend<\/strong> your Account/);
        expect(relied).toEqual([
          expect.stringMatching(/Bloop may refuse, disable or delete any file/),
          suspend,
          suspend,
        ]);
      } finally {
        await d1("DELETE FROM setting WHERE key = 'launch_mode'");
      }
    },
  );

  // Break: a mail tells somebody a child abuse report is about, since one way of finding whom it is about was lost.
  it.each([
    ["their page", true, { public_user_id: "?" }],
    ["a file of theirs", true, { file_id: "file" }],
    ["a copy held of a file since deleted", true, { file_id: "gone" }],
    ["a session of theirs", true, { session_id: "session" }],
    ["a file, filed with the NCA under another category and dismissed here", true, { ...NCA, file_id: "file" }],
    ["a file, dismissed", false, { file_id: "file", resolution: "dismissed" }],
    ["a file, under another category", false, { file_id: "file", category: "other" }],
  ])("Terms 7.5: a child abuse report on %s withholds the mails to them: %s", async (_n, withheld, names) => {
    const [m, other] = [await member(), await member()];
    const [reportId, sessionId] = [newRef(), newRef()];
    const ids: Record<string, string> = {
      "?": m.id,
      file: (await libraryFile(m.id, {}, "hello")).id,
      session: sessionId,
    };
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at, user_id) VALUES (?, 's', 'live', 'owner', 1, ?)",
      ...[sessionId, m.id],
    );
    const row: Record<string, string> = { category: "child_safety" };
    for (const [column, value] of Object.entries(names)) row[column] = ids[value] ?? value;
    if (row.file_id === "gone")
      await d1(
        `INSERT INTO hold (id, file_id, owner_user_id, bucket, r2_key, created_at, release_after, report_id)
         VALUES (?, 'gone', ?, 'library', 'h', 1, 1, ?)`,
        ...[newRef(), m.id, reportId],
      );
    const columns = Object.keys(row);
    await d1(
      `INSERT INTO report (id, created_at, channel, detail, ${columns.join(", ")})
       VALUES (?, 1, 'site', 'x', ${columns.map(() => "?").join(", ")})`,
      ...[reportId, ...Object.values(row)],
    );
    const db = dbOf(env.DB);
    expect([await isWithheld(db, m.id), await isWithheld(db, other.id)]).toEqual([withheld, false]);
  });

  // Break: a report left out of the one mail of its window, or whose mail failed, is only ever seen by opening /admin.
  it("OSA-06 the daily mail tells each open report no mail told of, once, and fails while it cannot", async () => {
    const parsed = configFor(env);
    if (!parsed.ok) throw new Error("config");
    const daily = () => tellUntoldReports(env as never, parsed.config, Date.now());
    const untold = () => count("SELECT count(*) AS n FROM report WHERE mailed_at IS NULL");
    later(10 * 60_000 - (Date.now() % (10 * 60_000)) + 60_000);
    for (const n of [1, 2, 3]) {
      // A second apart: of two in one millisecond either may count as the window's first.
      later(1000);
      expect((await send({ detail: `waits ${n}` })).status).toBe(201);
    }
    expect(await untold()).toBe(2);
    await d1("INSERT INTO setting (key, value, updated_at) VALUES ('email', 'off', 1)");
    later(60_000);
    await expect(daily()).rejects.toMatchObject({ name: "ReportsUntold" });
    expect(await untold()).toBe(2);
    await d1("DELETE FROM setting WHERE key = 'email'");
    clearDevMailbox();
    later(60_000);
    await daily();
    await daily();
    expect(mails().map((m) => m.subject)).toEqual(["Bloop Reports Waiting: 2"]);
    expect(await untold()).toBe(0);
  });
});

const newId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 22);
const logsOf = (action: string, target: unknown) =>
  d1("SELECT reason FROM admin_action WHERE action = ? AND target_id = ?", action, target);
const asAdmin = async () => {
  const { sid } = await admin();
  return (path: string, body?: unknown) => api<J>(`/api/admin/${path}`, { ...cookie(sid), ...(body ? { body } : {}) });
};

describe("moderation actions", () => {
  // Break: a file disabled on a mistaken report can only be given back by editing the database.
  it("OSA-05 an admin re-enables a disabled file through its report, once, with the reason logged", async () => {
    const [m, call, report] = [await member(), await asAdmin(), newId()];
    const file = await libraryFile(m.id, { disabled_at: 1, disabled_reason: `report ${report}` });
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail, file_id, status) VALUES (?, ?, 'screen', 'other', 'x', ?, 'resolved')",
      ...[report, Date.now(), file.id],
    );
    const enable = () => call(`reports/${report}/enable`, { reason: "appeal upheld" });
    expect((await enable()).status).toBe(200);
    expect(await d1("SELECT disabled_at, disabled_reason FROM library_file WHERE id = ?", file.id)).toEqual([
      { disabled_at: null, disabled_reason: null },
    ]);
    expect((await enable()).status).toBe(400);
    expect(await logsOf("file.enable", file.id)).toEqual([{ reason: "appeal upheld" }]);
  });

  it("OSA-01 OSA-05 an admin enters a mailed report: an open row on the email channel and one log row", async () => {
    const call = await asAdmin();
    const body = { category: "copyright", detail: "My slides.", email: " Ada@Example.test ", reason: "mail to hi@" };
    expect((await call("reports", { ...body, reason: " " })).status).toBe(400);
    const res = await call("reports", body);
    expect(res.status).toBe(201);
    expect(await d1("SELECT channel, category, reporter_email, status FROM report WHERE id = ?", res.body.id)).toEqual([
      { channel: "email", category: "copyright", reporter_email: "ada@example.test", status: "open" },
    ]);
    expect(await logsOf("report.enter", res.body.id)).toEqual([{ reason: "mail to hi@" }]);
    // Entered by hand, it is owed no mail.
    expect(await count("SELECT count(*) AS n FROM report WHERE mailed_at IS NULL")).toBe(0);
  });

  // Break: nothing writes the block list, so a closed account's address can be invited again.
  it("OSA-05 an admin blocks an address and unblocks it: invites follow, each change is logged, no address is stored", async () => {
    const owner = await admin();
    const email = `b-${newId().slice(0, 8)}@example.test`;
    const vars = { ...TURNSTILE, CODE_PEPPER: "p".repeat(40) };
    const set = (blocked: boolean, address = email) =>
      api<J>("/api/admin/blocks", {
        body: { email: address, blocked, reason: `set ${blocked}` },
        vars,
        ...cookie(owner.sid),
      });
    const invite = () =>
      api<J>("/api/admin/invites", {
        body: { email },
        vars,
        headers: { Cookie: cookie(owner.sid).headers.Cookie, "Idempotency-Key": crypto.randomUUID() },
      });
    expect((await set(true, ` ${email.toUpperCase()} `)).status).toBe(200);
    expect((await invite()).body.code).toBe("invite_refused");
    expect((await set(true)).body).toEqual({ blocked: true, alreadyBlocked: true });
    const logged = "SELECT target_id FROM admin_action WHERE admin_user_id = ? AND action = 'email.block'";
    const rows = await d1(logged, owner.id);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]?.target_id)).not.toContain("@");
    expect((await set(false)).body).toEqual({ blocked: false, alreadyBlocked: true });
    expect((await invite()).status).toBe(201);
    expect((await set(true, "admin@example.test")).body.code).toBe("forbidden");
    expect((await set(false, "admin@example.test")).status).toBe(200);
  });

  const DAYS = 86_400_000;
  const reportOn = async (fields: { category: string; fileId?: string; sessionId?: string }) => {
    const id = newId();
    await d1(
      "INSERT INTO report (id, created_at, channel, category, detail, file_id, session_id) VALUES (?, ?, 'screen', ?, 'x', ?, ?)",
      ...[id, Date.now(), fields.category, fields.fileId ?? null, fields.sessionId ?? null],
    );
    return id;
  };
  const holdsOf = (fileId: string) =>
    d1(
      "SELECT report_id, round((release_after - created_at) / 86400000.0) AS days FROM hold WHERE file_id = ?",
      fileId,
    );

  // Break: the person's other files of the two weeks can only be copied by hand, or go with their account.
  it.each([
    ["child_safety", 365],
    ["copyright", 14],
  ])(
    "OSA-02 OSA-05 an admin holds the owner's two weeks before a %s report for %i days, logged",
    async (category, days) => {
      const [m, other, call] = [await member(), await member(), await asAdmin()];
      const [shown, recent, old, theirs] = [
        await libraryFile(m.id, { created_at: Date.now() - 20 * DAYS }, "a"),
        await libraryFile(m.id, { created_at: Date.now() - 13 * DAYS }, "b"),
        await libraryFile(m.id, { created_at: Date.now() - 15 * DAYS }, "c"),
        await libraryFile(other.id, { created_at: Date.now() - DAYS }, "d"),
      ];
      const report = await reportOn({ category, fileId: shown.id });
      const res = await call(`reports/${report}/hold`, { reason: "regulation 8" });
      expect(res.body).toMatchObject({ held: 2, missing: 0, more: false });
      for (const f of [shown, recent]) expect(await holdsOf(f.id)).toEqual([{ report_id: report, days }]);
      for (const f of [old, theirs]) expect(await holdsOf(f.id)).toEqual([]);
      expect(await logsOf("report.hold", report)).toEqual([{ reason: "regulation 8" }]);
    },
  );

  // Break: a guest file is gone at session end, with no way to keep it.
  it("OSA-02 an admin holds the one guest file a report names, for 14 days", async () => {
    const [call, session, item, other] = [await asAdmin(), newId(), newId(), newId()];
    for (const id of [item, other]) {
      await env.GUEST_FILES.put(`g/${id}`, "guest bytes");
      await d1(
        "INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, ?, ?, 11, 'pdf', '', 'n', 1)",
        ...[id, session, `g/${id}`],
      );
    }
    const report = await reportOn({ category: "illegal_content", sessionId: session });
    await d1("UPDATE report SET guest_file_id = ? WHERE id = ?", item, report);
    const listed = ((await call("reports")).body.reports as J[]).find((r) => r.id === report);
    expect([listed?.guestFile, listed?.hasFile]).toEqual([true, false]);
    const res = await call(`reports/${report}/hold`, { reason: "x" });
    expect(res.body).toMatchObject({ held: 1, missing: 0, more: false });
    const [row] = await d1("SELECT id, release_after FROM hold WHERE file_id = ?", item);
    expect(res.body.heldUntil).toBe(row?.release_after);
    expect(await (await env.LIBRARY.get(`h/${row?.id}`))?.text()).toBe("guest bytes");
    expect([await holdsOf(item), await holdsOf(other)]).toEqual([[{ report_id: report, days: 14 }], []]);
  });

  // Break: a hold cannot be seen or ended, or ending it deletes what a filing obliges Bloop to keep.
  it("OSA-02 OSA-05 a member's hold shows its end on the member and report rows, and a release ends it except for a filed report", async () => {
    const [m, call] = [await member(), await asAdmin()];
    const file = await libraryFile(m.id, { created_at: Date.now() - DAYS }, "a");
    const report = await reportOn({ category: "copyright", fileId: file.id });
    const rows = async () => {
      const members = (await call("members")).body.members as J[];
      const reports = (await call("reports")).body.reports as J[];
      return [members.find((r) => r.id === m.id)?.heldUntil, reports.find((r) => r.id === report)?.heldUntil];
    };
    expect(await rows()).toEqual([null, null]);
    const held = await call(`members/${m.id}/hold`, { reason: "police asked" });
    expect(held.body).toMatchObject({ held: 1, missing: 0, more: false });
    expect(held.body.heldUntil).toBeGreaterThan(Date.now() + 13 * DAYS);
    expect(await rows()).toEqual([held.body.heldUntil, null]);
    expect((await call(`members/${m.id}/release`, { reason: "not needed" })).body).toEqual({ heldUntil: null });
    expect(await rows()).toEqual([null, null]);
    expect((await call(`members/${m.id}/release`, { reason: "again" })).status).toBe(400);
    expect(await logsOf("member.hold", m.id)).toEqual([{ reason: "police asked" }]);
    expect(await logsOf("member.release", m.id)).toEqual([{ reason: "not needed" }]);
    await call(`reports/${report}/hold`, { reason: "x" });
    await call(`reports/${report}/nca`, { reference: "NCA-1" });
    expect((await call(`reports/${report}/release`, { reason: "x" })).body.code).toBe("forbidden");
    expect((await rows())[1]).toBeGreaterThan(Date.now() + 300 * DAYS);
  });

  /** The bytes of a file's copy, or null with none. */
  const copyOf = async (fileId: string) => {
    const [row] = await d1("SELECT r2_key FROM hold WHERE file_id = ? LIMIT 1", fileId);
    return row ? ((await (await env.LIBRARY.get(String(row.r2_key)))?.text()) ?? null) : null;
  };

  /** A screen whose session shows a guest file that is in the bucket. */
  async function showingGuestFile() {
    const [scr, item] = [await screen("live"), newId()];
    await env.GUEST_FILES.put(`g/${item}`, "guest bytes");
    await d1(
      "INSERT INTO guest_item (id, session_id, r2_key, bytes, type, sha256, name, created_at) VALUES (?, ?, ?, 11, 'pdf', '', 'n', 1)",
      ...[item, `of-${item}`, `g/${item}`],
    );
    await showing(scr.ref, { source: "guest", ref: `g/${item}` });
    return { s: scr.ref, item };
  }

  // Break: the reported guest file is gone at session end, or every report on it makes another copy.
  it("OSA-02 reports on a shown guest file share one copy, each with its own period", async () => {
    const { s, item } = await showingGuestFile();
    for (const category of ["illegal_content", "child_safety", "copyright"])
      expect((await send({ s, category })).status).toBe(201);
    const rows = await d1("SELECT r2_key FROM hold WHERE file_id = ?", item);
    expect([rows.length, new Set(rows.map((r) => r.r2_key)).size]).toEqual([3, 1]);
    expect((await holdsOf(item)).map((r) => r.days).sort()).toEqual([14, 14, 365]);
    expect(await copyOf(item)).toBe("guest bytes");
    expect(await count("SELECT count(*) AS n FROM report WHERE guest_file_id = ?", item)).toBe(3);
  });

  // Break: a file that was only opened is missing from its report.
  it("OSA-02 a report on a guest file that nobody has touched since it opened names that file and keeps a copy", async () => {
    const { m, scr, pid } = await pairedMember();
    const item = String((await stagePut(pid, validPdf())).fileId);
    expect((await api("/api/approve", as(m.sid, { body: { ids: [], staged: [item] }, auth: pid }))).status).toBe(200);
    const { approvedAt, items, shown } = (await api<J>("/api/screen/state", { auth: scr.sid })).body;
    expect(shown ?? null).toBeNull();
    expect((await send({ s: scr.ref, on: `${approvedAt}.${items[0].id}` })).status).toBe(201);
    expect(await d1("SELECT guest_file_id FROM report")).toEqual([{ guest_file_id: item }]);
    expect((await holdsOf(item)).map((r) => r.days)).toEqual([14]);
  });

  // Break: ending an ordinary report's hold deletes the copy a child-safety report needs.
  it("OSA-02 releasing one report's hold leaves the copy another report still holds", async () => {
    const { s, item } = await showingGuestFile();
    const call = await asAdmin();
    await send({ s, category: "child_safety", detail: "severe" });
    await send({ s, category: "copyright", detail: "plain" });
    const idOf = async (detail: string) =>
      (await d1("SELECT id FROM report WHERE guest_file_id = ? AND detail = ?", item, detail))[0]?.id as string;
    const release = async (detail: string) => {
      expect((await call(`reports/${await idOf(detail)}/release`, { reason: "x" })).status).toBe(200);
      await releaseHolds(env, Date.now());
    };
    await release("plain");
    expect(await copyOf(item)).toBe("guest bytes");
    // Break: a child abuse report's hold ends, and its file's public item opens, with nobody having decided.
    const severe = `reports/${await idOf("severe")}`;
    expect((await call(`${severe}/release`, { reason: "x" })).body.code).toBe("wrong_state");
    expect(await copyOf(item)).toBe("guest bytes");
    expect((await call(`${severe}/resolve`, { action: "dismiss", reason: "x" })).status).toBe(200);
    await release("severe");
    expect([await copyOf(item), await holdsOf(item)]).toEqual([null, []]);
  });

  // Break: the admin learns of a child-safety report only after its copy, or never if the sender leaves.
  it("OSA-06 the admin is mailed and the file marked as held before the copy runs", async () => {
    const { s, item } = await showingGuestFile();
    let finish: () => void = () => {};
    const slow = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const bucket = env.GUEST_FILES;
    const GUEST_FILES = { head: (k: string) => bucket.head(k), get: (k: string) => slow.then(() => bucket.get(k)) };
    const ctx = createExecutionContext();
    const body = { category: "child_safety", detail: "slow", turnstile: "t", s, on: PRESSED };
    const vars = { ...env, ...TURNSTILE, GUEST_FILES };
    const res = await worker.fetch(request("/api/reports", { body }) as never, vars as never, ctx);
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(mails()).toHaveLength(1));
    expect(await d1("SELECT copied_at FROM hold WHERE file_id = ?", item)).toEqual([{ copied_at: null }]);

    // Break: the session ends while the copy is pending, and its clean-up deletes the only original.
    const drop = new R2GuestDrop(
      bucketOf(env.GUEST_FILES),
      dbOf(env.DB),
      Date.now,
      spendFor(env, () => ({})),
    );
    await drop.purge(`of-${item}`, `g/${item}`);
    expect(await env.GUEST_FILES.head(`g/${item}`)).not.toBeNull();

    finish();
    await waitOnExecutionContext(ctx);
    expect(await copyOf(item)).toBe("guest bytes");
    await drop.purge(`of-${item}`, null);
    expect(await env.GUEST_FILES.head(`g/${item}`)).toBeNull();
  });

  // Break: the member whose phone showed the reported file signs out, which ends the room, and the evidence goes with it.
  it.each([
    ["is made", false],
    ["is still pending", true],
  ])(
    "OSA-02 a sign-out that ends the room leaves a reported guest file's copy, when the copy %s",
    async (_name, pending) => {
      const { m, scr, pid } = await pairedMember();
      const bytes = validPdf();
      const { fileId } = await stagePut(pid, bytes);
      const item = String(fileId);
      expect((await api("/api/approve", as(m.sid, { body: { ids: [], staged: [item] }, auth: pid }))).status).toBe(200);
      const state = async () => (await api<J>("/api/screen/state", { auth: scr.sid })).body;
      const { approvedAt, items } = await state();
      const shown = { item: items[0].id, page: 1, present: false, seq: 1 };
      const on = `${approvedAt}.${shown.item}`;
      expect((await api("/api/screen/shown", { body: shown, auth: scr.sid })).status).toBe(200);
      const [row] = await d1("SELECT r2_key FROM guest_item WHERE id = ?", item);
      const original = () => env.GUEST_FILES.head(String(row?.r2_key));

      if (pending)
        await holdFiles(env, { reportId: newId(), target: { fileIds: [item] }, pendingOnly: true }, Date.now());
      else expect((await send({ s: scr.ref, on, category: "child_safety" })).status).toBe(201);
      expect((await api("/api/me/signout", as(m.sid, { body: {} }))).status).toBe(200);
      expect((await state()).state).toBe("ended");
      expect((await original()) !== null).toBe(pending);

      if (pending) await settleHolds(env, Date.now() + 3_600_000);
      const [held] = await d1("SELECT r2_key FROM hold WHERE file_id = ? AND copied_at IS NOT NULL", item);
      const copy = await env.LIBRARY.get(String(held?.r2_key));
      expect(new Uint8Array((await copy?.arrayBuffer()) ?? new ArrayBuffer(0))).toEqual(bytes);
    },
  );

  // Break: ordinary reports fill the allowance, and a child-safety report gets no copy, unseen.
  it("OSA-06 ordinary reports stop at half the cap; a refused copy still takes the report and shows", async () => {
    const [plain, severe, late] = [await showingGuestFile(), await showingGuestFile(), await showingGuestFile()];
    const fill = (bytes: number) =>
      d1(
        "INSERT OR REPLACE INTO hold (id, file_id, bucket, r2_key, created_at, release_after, copied_at, bytes) VALUES ('full', 'other', 'library', 'h/full', 1, ?, 1, ?)",
        ...[Date.now() + DAYS, bytes],
      );
    const call = await asAdmin();
    const refused = async (item: string) => {
      const listed = (await call("reports")).body.reports as J[];
      const [row] = await d1("SELECT id FROM report WHERE guest_file_id = ?", item);
      return listed.find((r) => r.id === row?.id)?.copyRefused;
    };
    await fill(COPIES_MAX_BYTES / 2 - 10);
    expect((await send({ s: plain.s })).status).toBe(201);
    expect((await send({ s: severe.s, category: "child_safety" })).status).toBe(201);
    expect([await copyOf(plain.item), await refused(plain.item)]).toEqual([null, true]);
    expect([await copyOf(severe.item), await refused(severe.item)]).toEqual(["guest bytes", false]);
    await fill(COPIES_MAX_BYTES);
    clearDevMailbox();
    expect((await send({ s: late.s, category: "child_safety" })).status).toBe(201);
    expect(mails()[0]?.text).toContain("No copy could be kept. Use Hold now, while the file is on the Screen.");
    expect(mails()[0]?.text).toContain("Storage for the copies of ordinary reports is full.");
    expect((await call("reports")).body.ordinaryCopiesFull).toBe(true);
    expect([await copyOf(late.item), await refused(late.item)]).toEqual([null, true]);
    await d1("DELETE FROM hold WHERE id = 'full'");
    expect((await call("reports")).body.ordinaryCopiesFull).toBe(false);
  });

  // Break: copies of members' files are outside every limit, and a stranger's reports can store without end.
  it("OSA-06 a member's file counts towards the limit on copies; an admin's Hold has none", async () => {
    const [m, scr, call] = [await member(), await screen("live"), await asAdmin()];
    const file = await libraryFile(m.id, {}, "theirs");
    await showing(scr.ref, { source: "library", ref: file.ref }, m.id);
    await d1(
      "INSERT INTO hold (id, file_id, bucket, r2_key, created_at, release_after, copied_at, bytes) VALUES ('full', 'other', 'library', 'h/full', 1, ?, 1, ?)",
      ...[Date.now() + DAYS, COPIES_MAX_BYTES],
    );
    expect((await send({ s: scr.ref, category: "child_safety" })).status).toBe(201);
    expect(await holdsOf(file.id)).toEqual([]);
    const [row] = await d1("SELECT id FROM report WHERE file_id = ?", file.id);
    expect((await call(`reports/${row?.id}/hold`, { reason: "x" })).body).toMatchObject({ held: 1 });
    await d1("DELETE FROM hold WHERE id = 'full'");
  });

  // Break: a request cut off before its mail leaves the admin unmailed for ever, though the sender tries again.
  it("OSA-06 a retry of a report whose mail never went is mailed once", async () => {
    const [key, detail] = [crypto.randomUUID(), `cut ${crypto.randomUUID()}`];
    const post = () => send({ category: "child_safety", detail }, { key });
    await post();
    await d1("UPDATE report SET mailed_at = NULL WHERE detail = ?", detail);
    clearDevMailbox();
    await post();
    await post();
    expect(mails()).toHaveLength(1);
  });

  // Break: one of two holds at once fails because the file went, and takes the other's finished copy's rows with it.
  it("OSA-02 a hold whose copy fails after another finished one keeps both", async () => {
    const [m, one, two] = [await member(), newId(), newId()];
    const file = await libraryFile(m.id, {}, "kept");
    const hold = (reportId: string, over: Partial<typeof env> = {}) =>
      holdFiles({ ...env, ...over }, { reportId, target: { fileIds: [file.id] } }, Date.now());
    let first = false;
    // The second hold has its row and is about to copy: the first runs whole, then the file goes.
    const DB = {
      prepare: (sql: string) => {
        const statement = env.DB.prepare(sql);
        if (!sql.startsWith("UPDATE hold SET copied_at = NULL")) return statement;
        return {
          bind: (...values: unknown[]) => ({
            run: async () => {
              await hold(one);
              first = true;
              await env.LIBRARY.delete(file.key);
              return statement.bind(...values).run();
            },
          }),
        };
      },
    };
    const LIBRARY = {
      head: (key: string) => env.LIBRARY.head(key),
      get: (key: string) => env.LIBRARY.get(key),
      put: (key: string, body: ReadableStream) =>
        first ? body.cancel().then(() => Promise.reject(new Error("the source went"))) : env.LIBRARY.put(key, body),
    };
    await hold(two, { DB, LIBRARY } as never);
    expect(await d1("SELECT count(*) AS n FROM hold WHERE file_id = ? AND copied_at IS NOT NULL", file.id)).toEqual([
      { n: 2 },
    ]);
    expect(await copyOf(file.id)).toBe("kept");
  });

  // Break: a member deletes the reported file before anyone has looked.
  it.each([
    ["child_safety", 1],
    ["copyright", 0],
  ])("OSA-02 a %s report on a member's library file makes %i copy at once", async (category, copies) => {
    const [m, scr] = [await member(), await screen("live")];
    const file = await libraryFile(m.id, {}, "theirs");
    await showing(scr.ref, { source: "library", ref: file.ref }, m.id);
    expect((await send({ s: scr.ref, category })).status).toBe(201);
    expect(await holdsOf(file.id)).toHaveLength(copies);
  });

  // Break: two reports at the same moment make two copies.
  it("OSA-02 holds of one file at the same moment share one copy", async () => {
    const [m, one, two] = [await member(), newId(), newId()];
    const file = await libraryFile(m.id, {}, "a");
    await Promise.all(
      [one, two].map((reportId) => holdFiles(env, { reportId, target: { fileIds: [file.id] } }, Date.now())),
    );
    const rows = await d1("SELECT r2_key FROM hold WHERE file_id = ?", file.id);
    expect([rows.length, new Set(rows.map((r) => r.r2_key)).size]).toEqual([2, 1]);
  });

  // Break: a hold that joins a copy while it is being released is left with a row that says kept, and no copy.
  it.each(["before the release claims the row", "while the object is being deleted"])(
    "OSA-02 a hold that arrives %s still has its copy",
    async (when) => {
      const [m, one, two] = [await member(), newId(), newId()];
      const file = await libraryFile(m.id, {}, "kept");
      const hold = (reportId: string) => holdFiles(env, { reportId, target: { fileIds: [file.id] } }, Date.now());
      await hold(one);
      await d1("UPDATE hold SET release_after = 1 WHERE report_id = ?", one);
      let arrived = false;
      const arrive = async () => {
        if (arrived) return;
        arrived = true;
        await hold(two);
      };
      const DB = {
        prepare: (sql: string) => {
          const statement = env.DB.prepare(sql);
          // The release's first write, or in the old order the read it acted on.
          if (when !== "before the release claims the row" || !/^(UPDATE|DELETE)|AS shared/.test(sql)) return statement;
          return {
            bind: (...values: unknown[]) => {
              const bound = statement.bind(...values);
              return { run: () => arrive().then(() => bound.run()), first: () => arrive().then(() => bound.first()) };
            },
          };
        },
        batch: env.DB.batch.bind(env.DB),
      };
      const LIBRARY = {
        get: (key: string) => env.LIBRARY.get(key),
        delete: async (key: string) => {
          if (when === "while the object is being deleted") await arrive();
          await env.LIBRARY.delete(key);
        },
      };
      await releaseHolds({ DB, LIBRARY }, Date.now());
      expect(arrived).toBe(true);
      const [row] = await d1("SELECT r2_key, copied_at FROM hold WHERE report_id = ?", two);
      expect(row?.copied_at).not.toBeNull();
      expect(await (await env.LIBRARY.get(String(row?.r2_key)))?.text()).toBe("kept");
    },
  );

  // Break: a report that names no file holds the files of whoever used that screen last.
  it("OSA-02 a hold from a report that names no file is refused", async () => {
    const [m, call, scr] = [await member(), await asAdmin(), newId()];
    await libraryFile(m.id, {}, "a");
    await d1(
      "INSERT INTO session (id, screen_ref, mode, kind, claimed_at, user_id) VALUES (?, ?, 'live', 'owner', 1, ?)",
      ...[scr, scr, m.id],
    );
    const report = await reportOn({ category: "other", sessionId: scr });
    expect((await call(`reports/${report}/hold`, { reason: "x" })).status).toBe(400);
  });

  // Break: a file disabled for a report filed with the NCA comes back through another report on it.
  it("OSA-05 a file a filed report names is not re-enabled through another report", async () => {
    const [m, call] = [await member(), await asAdmin()];
    const file = await libraryFile(m.id, { disabled_at: 1 }, "a");
    const filed = await reportOn({ category: "child_safety", fileId: file.id });
    const other = await reportOn({ category: "copyright", fileId: file.id });
    await call(`reports/${filed}/nca`, { reference: "NCA-3" });
    expect((await call(`reports/${other}/enable`, { reason: "x" })).body.code).toBe("forbidden");
    expect(await d1("SELECT disabled_at FROM library_file WHERE id = ?", file.id)).toEqual([{ disabled_at: 1 }]);
  });

  // Break: a filed report's copy ends through a later report on the same member, or through the member's release.
  it.each(["the filing first", "the other hold first"])(
    "OSA-02 %s: nothing done for another report or for the member ends a filed report's copies",
    async (order) => {
      const [m, call] = [await member(), await asAdmin()];
      const [x, y, z] = [
        await libraryFile(m.id, { created_at: Date.now() - DAYS }, "x"),
        await libraryFile(m.id, { created_at: Date.now() - DAYS }, "y"),
        await libraryFile(m.id, { created_at: Date.now() - DAYS }, "z"),
      ];
      const a = await reportOn({ category: "child_safety", fileId: x.id });
      const b = await reportOn({ category: "child_safety", fileId: z.id });
      const file = () => call(`reports/${a}/nca`, { reference: "NCA-4" });
      await call(`reports/${a}/hold`, { reason: "x" });
      if (order === "the filing first") await file();
      await call(`reports/${b}/hold`, { reason: "x" });
      if (order !== "the filing first") await file();
      await call(`reports/${b}/release`, { reason: "x" });
      await call(`members/${m.id}/release`, { reason: "x" });
      await releaseHolds(env, Date.now());
      for (const f of [x, y, z]) expect(await copyOf(f.id), f.id).not.toBeNull();
    },
  );

  // Break: the member's release ends the copy a child-safety report made.
  it("OSA-02 a member's release leaves a child-safety report's copy to that report", async () => {
    const [m, call] = [await member(), await asAdmin()];
    const file = await libraryFile(m.id, {}, "a");
    const report = await reportOn({ category: "child_safety", fileId: file.id });
    await call(`reports/${report}/hold`, { reason: "x" });
    expect((await call(`members/${m.id}/release`, { reason: "x" })).body.code).toBe("forbidden");
    await call(`reports/${report}/resolve`, { action: "dismiss", reason: "x" });
    expect((await call(`reports/${report}/release`, { reason: "x" })).body).toEqual({ heldUntil: null });
  });

  // Break: the list stops at 100 rows, and the reports past it can never be reached.
  it("the report list pages by cursor, open reports first, each report once", async () => {
    const call = await asAdmin();
    for (let i = 0; i < 105; i++)
      await d1(
        "INSERT INTO report (id, created_at, channel, category, detail, status) VALUES (?, ?, 'site', 'other', 'x', ?)",
        ...[newId(), i % 3, i % 2 ? "open" : "resolved"],
      );
    const seen: J[] = [];
    for (let next = ""; ; ) {
      const { body } = await call(`reports${next ? `?after=${next}` : ""}`);
      seen.push(...body.reports);
      if (!body.next) break;
      next = body.next;
    }
    expect([seen.length, new Set(seen.map((r) => r.id)).size]).toEqual([105, 105]);
    expect(seen.map((r) => r.status === "open").indexOf(false)).toBe(52);
    expect((await call("reports?after=1.x")).status).toBe(400);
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
    ["forged: a signature of another body", () => sign(SECRET, "another body"), HOOK_VARS, 0, 401],
    ["no secret configured, for a signed body", signed, { ...HOOK_VARS, TALLY_SIGNING_SECRET: "" }, 0, 401],
    ["stale: a signed body older than the retry window", signed, HOOK_VARS, -3 * DAY, 400],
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
