// The /admin panel's routes beyond invites (seam: moderation): launch and switches, spend, members, reports. Each is
// Admin plus the step-up (AUTH-16), and every write goes through `loggedBatch` with the admin's reason (OSA-05).
import { z } from "zod";
import { type BatchDb, dbOf } from "../auth/db.ts";
import { cronNotify } from "../auth/email.ts";
import { endSessions, screenDeps } from "../auth/screens.ts";
import { PUBLIC_ID } from "../auth/sessions.ts";
import { stripControls } from "../auth/templates.ts";
import { fail, json } from "../http.ts";
import { holdFiles } from "../library/hold.ts";
import { resumeClocks } from "../library/retention.ts";
import { libDbOf } from "../library/store.ts";
import { launchState } from "../mode.ts";
import { loggedBatch } from "../moderation/actions.ts";
import { launchReady } from "../pages.ts";
import type { Route } from "../router.ts";
import { readSettings } from "../settings.ts";
import { d1SwitchStore, resetAllBreakers } from "../spend/breaker.ts";
import { spendReportFor, spendStub } from "../spend/guard.ts";
import { effectiveAll, isAllowedValue, isSwitchName, SWITCHES, type SwitchName } from "../spend/switches.ts";
import { type MemberCall, memberRoute } from "./account.ts";

export const ADMIN = { admin: true, limit: "RL_ADMIN", fresh: true } as const;

/** Why the admin acted, as every admin write records it: control and format characters go first (`stripControls`). */
export const reason = z.string().transform(stripControls).pipe(z.string().trim().min(1).max(500));
/** The National Crime Agency's reference for a filing: letters, digits and . _ / - inside, at most 64 characters. */
const NCA_REFERENCE = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/);
const reasonBody = z.object({ reason }).strict();

/** The settings an admin sets besides the switches: the launch mode, the preview lockout and the three gates. */
const GATES = ["gate.ico", "gate.osa", "gate.legal"] as const;
const FLAGS = ["preview_lockout", ...GATES] as const;
const settingBody = z.object({ value: z.string().max(16), reason }).strict();
/** What Stop All sets: the switches that bear cost or take files in. Sign-up stops too; mail, sign-in and invites stay, so an admin keeps a way in. */
const STOP_ALL: Readonly<Partial<Record<SwitchName, string>>> = {
  guest_files: "stopped",
  guest_drop: "off",
  demo_drop: "off",
  uploads: "off",
  convert: "off",
  convert_video: "off",
  export: "off",
  previews: "off",
  signup: "off",
};

const upsert = (db: BatchDb, key: string, value: string, at: number, by: string) =>
  db
    .prepare(
      "INSERT INTO setting (key, value, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3, updated_by = ?4",
    )
    .bind(key, value, at, by);

/** Every gate is ticked in the table itself, read inside the batch that opens launch, so a concurrent un-tick cannot slip past the earlier check. */
const GATES_TICKED = `(SELECT count(*) FROM setting WHERE key IN (${GATES.map((g) => `'${g}'`).join(", ")}) AND value = '1') = ${GATES.length}`;

/** The open write carries the predicate the log row carries, so it inserts only where the gates still hold. */
const upsertOpen = (db: BatchDb, at: number, by: string) =>
  db
    .prepare(
      `INSERT INTO setting (key, value, updated_at, updated_by) SELECT 'launch_mode', 'open', ?1, ?2 WHERE ${GATES_TICKED}
       ON CONFLICT (key) DO UPDATE SET value = 'open', updated_at = ?1, updated_by = ?2`,
    )
    .bind(at, by);

const MEMBERS_PAGE = 100;
/** `<created_at>.<id>` of the last member shown; the shape is checked before it reaches a query, and a forged one lists nothing the list does not. */
const MEMBER_CURSOR = /^(\d{1,15})\.([A-Za-z0-9_-]{22})$/;

const isFlag = (key: string): key is (typeof FLAGS)[number] => (FLAGS as readonly string[]).includes(key);

const logged = (
  call: Pick<MemberCall<unknown>, "member">,
  action: string,
  targetKind: string,
  targetId: string,
  reason: string,
) => ({ at: Date.now(), adminUserId: call.member.userId, action, targetKind, targetId, reason });

/** The settings, switches and trips as the panel reads them. */
async function status(call: MemberCall<unknown>) {
  const { env, request } = call;
  const settings = await readSettings(env, { fresh: true });
  const { mode, lockout } = await launchState(env, { fresh: true });
  const effective = effectiveAll(env as unknown as Record<string, unknown>, settings);
  const trips = await spendStub(env)
    .snapshot()
    .then((snapshot) => snapshot.trips)
    .catch(() => null);
  return json({
    mode,
    lockout,
    gates: Object.fromEntries(GATES.map((g) => [g, settings[g] === "1"])),
    launchReady: await launchReady(env, request),
    switches: (Object.keys(SWITCHES) as SwitchName[]).map((name) => ({
      name,
      value: effective[name],
      values: SWITCHES[name].values,
    })),
    trips,
  });
}

/** One setting key to its write: the statement, or a refusal. Opening needs every gate ticked and a final build. */
async function settingWrite(call: MemberCall<{ value: string }>, key: string) {
  const { env, request, member, body } = call;
  const db = dbOf(env.DB);
  const at = Date.now();
  const by = member.userId;
  if (key === "launch_mode") {
    if (body.value !== "open" && body.value !== "preview") return fail("bad_request");
    if (body.value === "open") {
      const settings = await readSettings(env, { fresh: true });
      const ready = GATES.every((g) => settings[g] === "1") && (await launchReady(env, request));
      if (!ready) return fail("gate_incomplete");
    }
    return body.value === "open" ? upsertOpen(db, at, by) : upsert(db, key, body.value, at, by);
  }
  if (isFlag(key)) {
    if (body.value !== "1" && body.value !== "0") return fail("bad_request");
    return body.value === "1"
      ? upsert(db, key, "1", at, by)
      : db.prepare("DELETE FROM setting WHERE key = ?").bind(key);
  }
  if (isSwitchName(key) && isAllowedValue(key, body.value)) return upsert(db, key, body.value, at, by);
  return fail("bad_request");
}

export const adminOpsRoutes: readonly Route[] = [
  memberRoute(["GET"], "/api/admin/status", ADMIN, status),

  memberRoute(["GET"], "/api/admin/spend", ADMIN, async ({ env }) => json({ report: await spendReportFor(env) })),

  memberRoute(["PUT"], "/api/admin/settings/:key", { ...ADMIN, body: settingBody }, async (call) => {
    const key = call.match.pathname.groups.key ?? "";
    const write = await settingWrite(call, key);
    if (write instanceof Response) return write;
    const { body } = call;
    const opening = key === "launch_mode" && body.value === "open";
    const applied = await loggedBatch(
      dbOf(call.env.DB),
      {
        ...logged(call, "setting.set", "setting", key, `${key}=${body.value}: ${body.reason}`),
        ...(opening && { when: { sql: GATES_TICKED, binds: [] } }),
      },
      [write],
    );
    return applied ? json({ key, value: body.value }) : fail("gate_incomplete");
  }),

  memberRoute(["POST"], "/api/admin/stop", { ...ADMIN, body: reasonBody }, async (call) => {
    const db = dbOf(call.env.DB);
    const at = Date.now();
    const writes = Object.entries(STOP_ALL).map(([name, value]) =>
      upsert(db, name, value ?? "", at, call.member.userId),
    );
    await loggedBatch(db, logged(call, "switch.stop_all", "setting", "switches", call.body.reason), writes);
    return json({ stopped: Object.keys(STOP_ALL) });
  }),

  // The log row first: an unlogged reset never starts. The reset itself is the breaker's own (spend/breaker.ts).
  memberRoute(["POST"], "/api/admin/breakers/reset", { ...ADMIN, body: reasonBody }, async (call) => {
    const { env, member, body } = call;
    const db = dbOf(env.DB);
    await loggedBatch(db, logged(call, "breakers.reset", "setting", "breaker", body.reason), []);
    const guard = spendStub(env);
    const reset = await resetAllBreakers(
      { guard, store: d1SwitchStore(db, Date.now), notify: cronNotify(env, (key) => guard.alertOnce(key)) },
      member.userId,
    );
    return json({ reset });
  }),

  memberRoute(["GET"], "/api/admin/members", ADMIN, async ({ request, env }) => {
    const after = new URL(request.url).searchParams.get("after");
    const parsed = after === null ? null : MEMBER_CURSOR.exec(after);
    if (after !== null && !parsed) return fail("bad_request");
    // Keyset on (created_at, id): rows tie on created_at, and the id breaks the tie so no page skips or repeats one.
    const { results: found } = await dbOf(env.DB)
      .prepare(
        `SELECT id, email, status, suspended_at, suspended_reason, last_seen_at, used_bytes, created_at FROM app_user
         WHERE email_norm IS NOT NULL AND (?1 IS NULL OR created_at < ?1 OR (created_at = ?1 AND id < ?2))
         ORDER BY created_at DESC, id DESC LIMIT ${MEMBERS_PAGE + 1}`,
      )
      .bind(parsed ? Number(parsed[1]) : null, parsed?.[2] ?? null)
      .all<Record<string, string | number | null>>();
    const results = found.slice(0, MEMBERS_PAGE);
    const last = results.at(-1);
    return json({
      next: found.length > MEMBERS_PAGE && last ? `${last.created_at}.${last.id}` : null,
      members: results.map((r) => ({
        id: r.id,
        email: r.email,
        status: r.status,
        suspendedAt: r.suspended_at,
        suspendedReason: r.suspended_reason,
        lastSeenAt: r.last_seen_at,
        usedBytes: r.used_bytes,
      })),
    });
  }),

  memberRoute(["POST"], "/api/admin/members/:id/suspend", { ...ADMIN, body: reasonBody }, async (call) => {
    const { env, config, match, body } = call;
    const id = match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(env.DB);
    const target = await db
      .prepare("SELECT email_norm FROM app_user WHERE id = ? AND email_norm IS NOT NULL")
      .bind(id)
      .first<{ email_norm: string }>();
    if (!target) return fail("not_found");
    // An admin suspends no admin, so the panel can never lock its own owners out.
    if (config.account.adminEmails.has(target.email_norm)) return fail("forbidden");
    const at = Date.now();
    const applied = await loggedBatch(
      db,
      {
        ...logged(call, "member.suspend", "user", id, body.reason),
        when: { sql: "EXISTS (SELECT 1 FROM app_user WHERE id = ? AND suspended_at IS NULL)", binds: [id] },
      },
      [
        db
          .prepare("UPDATE app_user SET suspended_at = ?, suspended_reason = ? WHERE id = ? AND suspended_at IS NULL")
          .bind(at, body.reason, id),
      ],
    );
    if (!applied) return fail("bad_request");
    // The sessions stay (suspension is reversible; the member and phone checks refuse them), but live screens and sockets end now.
    const { results } = await db
      .prepare("SELECT public_id FROM phone_session WHERE user_id = ? AND public_id IS NOT NULL")
      .bind(id)
      .all<{ public_id: string }>();
    await endSessions(
      screenDeps,
      env,
      id,
      results.map((r) => r.public_id),
    );
    return json({ id, suspended: true });
  }),

  memberRoute(["POST"], "/api/admin/members/:id/unsuspend", { ...ADMIN, body: reasonBody }, async (call) => {
    const { env, match, body } = call;
    const id = match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(env.DB);
    const at = Date.now();
    const applied = await loggedBatch(
      db,
      {
        ...logged(call, "member.unsuspend", "user", id, body.reason),
        when: { sql: "EXISTS (SELECT 1 FROM app_user WHERE id = ? AND suspended_at IS NOT NULL)", binds: [id] },
      },
      [
        // The suspended time goes back to every clock first; the update that clears the mark goes last.
        ...resumeClocks(libDbOf(env.DB), id, at),
        db
          .prepare(
            "UPDATE app_user SET suspended_at = NULL, suspended_reason = NULL WHERE id = ? AND suspended_at IS NOT NULL",
          )
          .bind(id),
      ],
    );
    return applied ? json({ id, suspended: false }) : fail("bad_request");
  }),

  // The panel never returns a file's name or id, and offers no way to open it: a reported file is only disabled.
  memberRoute(["GET"], "/api/admin/reports", ADMIN, async ({ env }) => {
    const { results } = await dbOf(env.DB)
      .prepare(
        `SELECT id, created_at, channel, category, detail, file_id IS NOT NULL AS has_file, nca_ref IS NOT NULL AS nca_filed, status, resolution FROM report
         ORDER BY status = 'open' DESC, created_at DESC LIMIT 100`,
      )
      .all<Record<string, string | number | null>>();
    return json({
      reports: results.map((r) => ({
        id: r.id,
        createdAt: r.created_at,
        channel: r.channel,
        category: r.category,
        detail: r.detail,
        hasFile: r.has_file === 1,
        ncaFiled: r.nca_filed === 1,
        status: r.status,
        resolution: r.resolution,
      })),
    });
  }),

  memberRoute(
    ["POST"],
    "/api/admin/reports/:id/resolve",
    { ...ADMIN, body: z.object({ action: z.enum(["dismiss", "disable"]), reason }).strict() },
    async (call) => {
      const { env, match, body } = call;
      const id = match.pathname.groups.id ?? "";
      if (!PUBLIC_ID.test(id)) return fail("not_found");
      const db = dbOf(env.DB);
      const report = await db
        .prepare("SELECT file_id FROM report WHERE id = ? AND status = 'open'")
        .bind(id)
        .first<{ file_id: string | null }>();
      if (!report) return fail("not_found");
      if (body.action === "disable" && !report.file_id) return fail("bad_request");
      const at = Date.now();
      // The evidence copy first (OSA-02); a file already gone has nothing to hold or disable.
      if (body.action === "disable" && report.file_id) {
        const held = await holdFiles(env, { reportId: id, target: { fileIds: [report.file_id] } }, at);
        if (held.more) return fail("internal");
      }
      const resolution = body.action === "disable" ? "disabled" : "dismissed";
      const applied = await loggedBatch(
        db,
        {
          ...logged(call, `report.${resolution}`, "report", id, body.reason),
          reportId: id,
          when: { sql: "EXISTS (SELECT 1 FROM report WHERE id = ? AND status = 'open')", binds: [id] },
        },
        [
          ...(body.action === "disable" && report.file_id
            ? [
                db
                  .prepare(
                    "UPDATE library_file SET disabled_at = ?, disabled_reason = ? WHERE id = ? AND disabled_at IS NULL AND EXISTS (SELECT 1 FROM report WHERE id = ? AND status = 'open')",
                  )
                  .bind(at, `report ${id}`, report.file_id, id),
              ]
            : []),
          db
            .prepare(
              "UPDATE report SET status = 'resolved', resolved_at = ?, resolution = ? WHERE id = ? AND status = 'open'",
            )
            .bind(at, resolution, id),
        ],
      );
      return applied ? json({ id, resolution }) : fail("not_found");
    },
  ),

  // The one place nca_ref is written: the migration-0019 trigger stamps nca_filed_at, which starts the report's NCA
  // retention clocks. The reference is the log row's reason, so a filing is never unlogged (OSA-05).
  memberRoute(
    ["POST"],
    "/api/admin/reports/:id/nca",
    { ...ADMIN, body: z.object({ reference: NCA_REFERENCE }).strict() },
    async (call) => {
      const { env, match, body } = call;
      const id = match.pathname.groups.id ?? "";
      if (!PUBLIC_ID.test(id)) return fail("not_found");
      const db = dbOf(env.DB);
      if (!(await db.prepare("SELECT 1 FROM report WHERE id = ?").bind(id).first())) return fail("not_found");
      const unfiled = { sql: "EXISTS (SELECT 1 FROM report WHERE id = ? AND nca_ref IS NULL)", binds: [id] };
      const applied = await loggedBatch(
        db,
        {
          ...logged(call, "report.nca_filed", "report", id, `NCA reference ${body.reference}`),
          reportId: id,
          when: unfiled,
        },
        [db.prepare("UPDATE report SET nca_ref = ? WHERE id = ? AND nca_ref IS NULL").bind(body.reference, id)],
      );
      return applied ? json({ id, filed: true }) : fail("bad_request");
    },
  ),
];
