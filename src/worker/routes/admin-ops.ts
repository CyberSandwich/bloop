// The /admin panel's routes beyond invites (seam: moderation): launch and switches, spend, members, reports. Each is
// Admin plus the step-up (AUTH-16), and every write goes through `loggedBatch` with the admin's reason (OSA-05).

import { DAY_MS } from "../../../public/js/shared/units.js";
import {
  adminReasonBody,
  blockBody,
  mailedReportBody,
  memberEmailBody,
  memberQuotaBody,
  ncaBody,
  resolveReportBody,
  settingBody,
} from "../../shared/contract/requests-admin.ts";
import { type BatchDb, dbOf } from "../auth/db.ts";
import { cronNotify, mailerFor, templateConfig } from "../auth/email.ts";
import { maskEmail, normalizeEmail } from "../auth/email-norm.ts";
import { endSessions, screenDeps } from "../auth/screens.ts";
import { servicesFor } from "../auth/services.ts";
import { PUBLIC_ID } from "../auth/sessions.ts";
import { TAKEN } from "../auth/signup.ts";
import { closedByAdmin, emailMovedAway, emailMovedHere, fileDisabled, suspendedByAdmin } from "../auth/templates.ts";
import { fail, json } from "../http.ts";
import { newRef } from "../ids.ts";
import {
  COPY_GONE,
  COPY_OWED,
  extendHolds,
  type HoldReport,
  type HoldTarget,
  holdFiles,
  holdPeriod,
  holdRelease,
  ordinaryCopiesFull,
} from "../library/hold.ts";
import { guardState } from "../library/restore-guard.ts";
import { resumeClocks } from "../library/retention.ts";
import { libDbOf } from "../library/store.ts";
import { launchState } from "../mode.ts";
import { loggedBatch } from "../moderation/actions.ts";
import { blockChange, isEmailBlocked } from "../moderation/blocks.ts";
import { suspendMember } from "../moderation/suspend.ts";
import { isWithheld } from "../moderation/told.ts";
import { launchReady } from "../pages.ts";
import { controlOf, setPages, toldNow } from "../public/control.ts";
import {
  isGateDay,
  isPastDay,
  missingFor,
  NOTICE_DAYS,
  pagesMode,
  refusesOn,
  refusesOwner,
  stepDays,
  stepStands,
  switchOfStep,
} from "../public/gate.ts";
import { judgeOwner, judgePublic } from "../public/keep.ts";
import { closeOthers } from "../public/only.ts";
import { ENABLED, STANDING } from "../public/review.ts";
import { openSetup } from "../public/site.ts";
import { catchUp } from "../public/sweep.ts";
import type { Route } from "../router.ts";
import { policyInForce } from "../seams/guest-drop/index.ts";
import { readSettings } from "../settings.ts";
import { d1SwitchStore, resetAllBreakers } from "../spend/breaker.ts";
import { spendReportFor, spendStub } from "../spend/guard.ts";
import { effectiveAll, isAllowedValue, isSwitchName, SWITCHES, type SwitchName } from "../spend/switches.ts";
import { directoryStub } from "../stubs.ts";
import { usageWeeks } from "../usage-d1.ts";
import { type MemberCall, memberRoute } from "./account.ts";

export const ADMIN = { admin: true, limit: "RL_ADMIN", fresh: true } as const;

/** The settings an admin sets besides the switches: the launch mode, the preview lockout and the three gates. */
const GATES = ["gate.ico", "gate.osa", "gate.legal"] as const;
const FLAGS = ["preview_lockout", ...GATES] as const;
/** What Stop All sets: the switches that bear cost, take files in or open a room to someone without an account. Sign-up stops too; mail, sign-in and invites stay, so an admin keeps a way in. */
const STOP_ALL: Readonly<Partial<Record<SwitchName, string>>> = {
  guest_files: "stopped",
  guest_drop: "off",
  demo: "off",
  demo_drop: "off",
  uploads: "off",
  convert: "off",
  convert_video: "off",
  export: "off",
  previews: "off",
  signup: "off",
  public: "off",
  public_files: "off",
  crowd: "off",
  crowd_text: "off",
};

const upsert = (db: BatchDb, key: string, value: string, at: number, by: string) =>
  db
    .prepare(
      "INSERT INTO setting (key, value, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3, updated_by = ?4",
    )
    .bind(key, value, at, by);

/** Every gate is ticked in the table itself, read inside the batch that opens launch, so a concurrent un-tick cannot slip past the earlier check. */
const GATES_TICKED = `(SELECT count(*) FROM setting WHERE key IN (${GATES.map((g) => `'${g}'`).join(", ")}) AND value = '1') = ${GATES.length}`;

/** The same for the public pages: each step of the gate still has its day (the days themselves were read just before). */
const stepsDated = (gate: "links" | "files"): string => {
  const steps = missingFor(gate, {}, 0);
  return `(SELECT count(*) FROM setting WHERE key IN (${steps.map((s) => `'${s}'`).join(", ")})) = ${steps.length}`;
};
const isOn = (name: SwitchName) => `EXISTS (SELECT 1 FROM setting WHERE key = '${name}' AND value = 'on')`;

type Condition = { sql: string; refusal: "gate_incomplete" | "switch_off_first" };
/** What an opening write needs, inside its own batch. */
const OPENS: Readonly<Record<string, string>> = {
  "launch_mode=open": GATES_TICKED,
  "public=on": stepsDated("links"),
  "public_files=on": `${stepsDated("files")} AND ${isOn("public")}`,
};
/** The condition of a write, and the refusal when it does not hold; any other write always applies. */
function conditionOf(key: string, value: string, at: number): Condition | undefined {
  // A switch that is on has every step behind it, so one is taken back, or dated too late, only with it off.
  if (isGateDay(key) && !stepStands(key, value, at))
    return { sql: `NOT ${isOn(switchOfStep(key))}`, refusal: "switch_off_first" };
  const sql = OPENS[`${key}=${value}`];
  return sql ? { sql, refusal: "gate_incomplete" } : undefined;
}

/** The write carries the predicate the log row carries, so it inserts only where that still holds. */
const upsertWhen = (db: BatchDb, key: string, value: string, at: number, by: string, when = "1") =>
  db
    .prepare(
      `INSERT INTO setting (key, value, updated_at, updated_by) SELECT ?1, ?2, ?3, ?4 WHERE ${when}
       ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3, updated_by = ?4`,
    )
    .bind(key, value, at, by);

/** The two weeks of a person's files that regulation 8(2) has Bloop keep, counted back from the report. */
const PERSON_WINDOW_MS = 14 * DAY_MS;
/** When the last copy in force goes, per list row; null when nothing is held. `?` is now, in ms. */
const MEMBER_HELD = (now: string) =>
  `(SELECT max(release_after) FROM hold WHERE owner_user_id = app_user.id AND release_after > ${now}) AS held_until`;
const REPORT_HELD = (now: string) =>
  `(SELECT max(release_after) FROM hold WHERE report_id = report.id AND release_after > ${now}) AS held_until`;
const REPORTS_PAGE = 100;
/** `<open 0|1>.<created_at>.<id>` of the last report shown, in the list's own order. */
const REPORT_CURSOR = /^([01])\.(\d{1,15})\.([A-Za-z0-9_-]{22})$/;
const MEMBERS_PAGE = 100;
/** `<created_at>.<id>` of the last member shown; the shape is checked before it reaches a query, and a forged one lists nothing the list does not. */
const MEMBER_CURSOR = /^(\d{1,15})\.([A-Za-z0-9_-]{22})$/;

type Held = (now: string) => string;
const heldUntil = async (db: BatchDb, held: Held, table: "report" | "app_user", id: string) =>
  (
    await db
      .prepare(`SELECT ${held("?2")} FROM ${table} WHERE id = ?1`)
      .bind(id, Date.now())
      .first<{ held_until: number | null }>()
  )?.held_until ?? null;

const holdAnswer = async (db: BatchDb, made: HoldReport, held: Held, table: "report" | "app_user", id: string) => ({
  held: made.held.length,
  missing: made.missing.length,
  more: made.more,
  heldUntil: await heldUntil(db, held, table, id),
});

/** Nothing released: what is still in force is kept by law (`forbidden`), or nothing was held. */
async function releaseAnswer(db: BatchDb, applied: boolean, held: Held, table: "report" | "app_user", id: string) {
  const left = await heldUntil(db, held, table, id);
  if (applied) return json({ heldUntil: left });
  return fail(left === null ? "bad_request" : "forbidden");
}

/** The member an admin's help acts on, or the refusal. An admin's own account is never one (config names them). */
async function helped(call: MemberCall<unknown>) {
  const id = call.match.pathname.groups.id ?? "";
  if (!PUBLIC_ID.test(id)) return fail("not_found");
  const user = await dbOf(call.env.DB)
    .prepare("SELECT email_norm, suspended_at FROM app_user WHERE id = ? AND tid = 'email' AND email_norm IS NOT NULL")
    .bind(id)
    .first<{ email_norm: string; suspended_at: number | null }>();
  if (!user) return fail("not_found");
  if (call.config.account.adminEmails.has(user.email_norm)) return fail("forbidden");
  return { id, emailNorm: user.email_norm, suspended: user.suspended_at !== null };
}

/** After the change is committed: a failed end is logged, never answered as if nothing had happened. */
const endAfterCommit = (env: MemberCall<unknown>["env"], userId: string) =>
  endSessions(screenDeps, env, userId).catch(() =>
    console.log(JSON.stringify({ evt: "admin_help", kind: "end_sessions_failed" })),
  );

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
  // GUEST_DROP and DEMO_ENABLED hold these two down too, as pairing.ts applies them.
  effective.guest_drop = policyInForce(call.config.guestDrop, effective.guest_drop);
  if (!call.config.demoEnabled) effective.demo = "off";
  const trips = await spendStub(env)
    .snapshot()
    .then((snapshot) => snapshot.trips)
    .catch(() => null);
  return json({
    mode,
    lockout,
    gates: Object.fromEntries(GATES.map((g) => [g, settings[g] === "1"])),
    launchReady: await launchReady(env, request),
    publicTold: await toldNow(env.PUBLIC_PAGES),
    publicSteps: stepDays(settings),
    publicNoticeDays: NOTICE_DAYS,
    publicNeeds: refusesOn(env, "public", settings, Date.now()),
    publicOwnerNeeds: refusesOwner(env),
    publicFilesNeeds: refusesOn(env, "public_files", settings, Date.now()),
    switches: (Object.keys(SWITCHES) as SwitchName[]).map((name) => ({
      name,
      value: effective[name],
      values: SWITCHES[name].values,
    })),
    trips,
    restoreHeld: await guardState(env, directoryStub(env)).then(
      (state) => state === "held",
      () => false,
    ),
  });
}

/** One setting key to its writes, or a refusal. Opening needs every gate ticked and a final build. */
async function settingWrites(call: MemberCall<{ value: string }>, key: string, at: number, when: string | undefined) {
  const { env, request, member, body } = call;
  const db = dbOf(env.DB);
  const by = member.userId;
  if (key === "launch_mode") {
    if (body.value !== "open" && body.value !== "preview") return fail("bad_request");
    if (body.value === "open") {
      const settings = await readSettings(env, { fresh: true });
      const ready = GATES.every((g) => settings[g] === "1") && (await launchReady(env, request));
      if (!ready) return fail("gate_incomplete");
    }
    const write = upsertWhen(db, key, body.value, at, by, when);
    if (body.value === "preview") return [write];
    // A lockout is of the preview it was set in: kept, it would shut every member out at the way back, and nothing says so.
    return [write, db.prepare(`DELETE FROM setting WHERE key = 'preview_lockout' AND ${when ?? "1"}`)];
  }
  if (isFlag(key)) {
    if (body.value !== "1" && body.value !== "0") return fail("bad_request");
    return [
      body.value === "1" ? upsert(db, key, "1", at, by) : db.prepare("DELETE FROM setting WHERE key = ?").bind(key),
    ];
  }
  // A step of the public pages' gates: the day it was done; "0" takes it back.
  if (isGateDay(key)) {
    if (body.value === "0") return [db.prepare(`DELETE FROM setting WHERE key = ?1 AND ${when ?? "1"}`).bind(key)];
    return isPastDay(body.value, at) ? [upsertWhen(db, key, body.value, at, by, when)] : fail("bad_request");
  }
  if ((key === "public" || key === "public_files") && body.value === "on") {
    const settings = await readSettings(env, { fresh: true });
    if (refusesOn(env, key, settings, at).length > 0) return fail("gate_incomplete");
  }
  if (key === "public" && body.value === "owner" && refusesOwner(env).length > 0) return fail("gate_incomplete");
  if (!isSwitchName(key) || !isAllowedValue(key, body.value)) return fail("bad_request");
  const write = upsertWhen(db, key, body.value, at, by, when);
  // Files go off with the pages, and do not come back with them: opening files is always a press of its own.
  if (key !== "public") return [write];
  const files = upsertWhen(db, "public_files", "off", at, by, when);
  if (body.value === "off") return [write, files];
  // What may be open is another matter at `on` than at `owner`, so every page is judged anew.
  const anew = db.prepare(`UPDATE public_page SET rev = max(rev + 1, ?1) WHERE ${when ?? "1"}`).bind(at);
  return [write, files, anew];
}

/**
 * Opens the pages of the admins' accounts alone. Visitors are told `off` first and `on` last, once nothing of anybody
 * else is open, and only while nobody has pressed anything since. False leaves them shut.
 */
async function openForOwner(env: MemberCall<unknown>["env"], commit: () => Promise<boolean>): Promise<boolean> {
  const pages = controlOf(env.PUBLIC_PAGES);
  if (!pages || !(await setPages(pages, "public", false, commit))) return false;
  await readSettings(env, { fresh: true });
  const setup = await openSetup(env);
  if (!setup?.only || !(await closeOthers(setup))) return false;
  const held = await pages.read();
  if (!held || pagesMode(env, await readSettings(env, { fresh: true })) !== "owner") return false;
  return pages.write({ state: "on", files: true }, held.etag);
}

/** Files reach visitors only once every page is as the switches now say; one left behind keeps them shut till the next press. */
async function filesInStep(env: MemberCall<unknown>["env"]): Promise<boolean> {
  await readSettings(env, { fresh: true });
  const setup = await openSetup(env);
  return setup !== null && catchUp(setup);
}

export const adminOpsRoutes: readonly Route[] = [
  memberRoute(["GET"], "/api/admin/status", ADMIN, status),

  memberRoute(["GET"], "/api/admin/spend", ADMIN, async ({ env }) => json({ report: await spendReportFor(env) })),

  memberRoute(["GET"], "/api/admin/usage", ADMIN, async ({ env }) =>
    json({ weeks: await usageWeeks(dbOf(env.DB), Date.now()) }),
  ),

  memberRoute(["PUT"], "/api/admin/settings/:key", { ...ADMIN, body: settingBody }, async (call) => {
    const key = call.match.pathname.groups.key ?? "";
    const { body } = call;
    const at = Date.now();
    const condition = conditionOf(key, body.value, at);
    const writes = await settingWrites(call, key, at, condition?.sql);
    if (writes instanceof Response) return writes;
    const commit = () =>
      loggedBatch(
        dbOf(call.env.DB),
        {
          ...logged(call, "setting.set", "setting", key, `${key}=${body.value}: ${body.reason}`),
          ...(condition && { when: { sql: condition.sql, binds: [] } }),
        },
        writes,
      );
    if (key === "public" || key === "public_files") {
      const inStep = key === "public_files" ? () => filesInStep(call.env) : undefined;
      const done =
        body.value === "owner"
          ? await openForOwner(call.env, commit)
          : await setPages(controlOf(call.env.PUBLIC_PAGES), key, body.value === "on", commit, inStep);
      return done ? json({ key, value: body.value }) : fail("internal");
    }
    const applied = await commit();
    return applied ? json({ key, value: body.value }) : fail(condition?.refusal ?? "internal");
  }),

  memberRoute(["POST"], "/api/admin/stop", { ...ADMIN, body: adminReasonBody }, async (call) => {
    const db = dbOf(call.env.DB);
    const at = Date.now();
    const writes = Object.entries(STOP_ALL).map(([name, value]) =>
      upsert(db, name, value ?? "", at, call.member.userId),
    );
    const done = await setPages(controlOf(call.env.PUBLIC_PAGES), "public", false, () =>
      loggedBatch(db, logged(call, "switch.stop_all", "setting", "switches", call.body.reason), writes),
    );
    return done ? json({ stopped: Object.keys(STOP_ALL) }) : fail("internal");
  }),

  // The log row first: an unlogged reset never starts. The reset itself is the breaker's own (spend/breaker.ts).
  memberRoute(["POST"], "/api/admin/breakers/reset", { ...ADMIN, body: adminReasonBody }, async (call) => {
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

  memberRoute(["GET"], "/api/admin/members", ADMIN, async ({ request, env, config }) => {
    const after = new URL(request.url).searchParams.get("after");
    const parsed = after === null ? null : MEMBER_CURSOR.exec(after);
    if (after !== null && !parsed) return fail("bad_request");
    // Keyset on (created_at, id): rows tie on created_at, and the id breaks the tie so no page skips or repeats one.
    const { results: found } = await dbOf(env.DB)
      .prepare(
        `SELECT id, email, status, suspended_at, suspended_reason, last_seen_at, used_bytes, created_at,
           quota_bytes, ${MEMBER_HELD("?3")} FROM app_user
         WHERE email_norm IS NOT NULL AND (?1 IS NULL OR created_at < ?1 OR (created_at = ?1 AND id < ?2))
         ORDER BY created_at DESC, id DESC LIMIT ${MEMBERS_PAGE + 1}`,
      )
      .bind(parsed ? Number(parsed[1]) : null, parsed?.[2] ?? null, Date.now())
      .all<Record<string, string | number | null>>();
    const results = found.slice(0, MEMBERS_PAGE);
    const last = results.at(-1);
    // Who fills what everyone shares. A guard out of reach leaves the list as it is.
    const shares = await spendStub(env)
      .dayShares()
      .catch(() => null);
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
        quotaBytes: r.quota_bytes ?? config.library.quotaBytes,
        heldUntil: r.held_until,
        today: shares && (shares[String(r.id)] ?? { conversion: 0, uploads: 0, library: 0 }),
      })),
    });
  }),

  memberRoute(["POST"], "/api/admin/members/:id/suspend", { ...ADMIN, body: adminReasonBody }, async (call) => {
    const { env, config, ctx, match, body } = call;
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
    const log = { at: Date.now(), adminUserId: call.member.userId, reason: body.reason };
    // Read before the commit, as for an address change below.
    const withheld = await isWithheld(db, id);
    const { mode } = await launchState(env);
    const mailer = await mailerFor(env, config, ctx);
    const mail = suspendedByAdmin({ mode }, templateConfig(config));
    let mailed = false;
    const done = await suspendMember(env, id, log, async () => {
      if (!withheld) mailed = await mailer({ to: target.email_norm, ...mail });
    });
    return done ? json({ id, suspended: true, mailed, withheld }) : fail("bad_request");
  }),

  memberRoute(["POST"], "/api/admin/members/:id/unsuspend", { ...ADMIN, body: adminReasonBody }, async (call) => {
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
    if (!applied) return fail("bad_request");
    await judgePublic(env, id, call.ctx);
    return json({ id, suspended: false });
  }),

  // Help for a member who cannot help themself: locked out (a lost mailbox) or full.
  memberRoute(["POST"], "/api/admin/members/:id/email", { ...ADMIN, body: memberEmailBody }, async (call) => {
    const { env, config, ctx, body } = call;
    const target = await helped(call);
    if (target instanceof Response) return target;
    const pepper = config.secrets.codePepper;
    if (!pepper) return fail("internal");
    const to = normalizeEmail(body.email);
    if (!to) return fail("email_invalid");
    // A member moved onto an admin address would become an admin.
    if (config.account.adminEmails.has(to)) return fail("forbidden");
    const db = dbOf(env.DB);
    if (await isEmailBlocked(db, pepper, to)) return fail("invite_refused");
    if (await db.prepare(TAKEN).bind(to, Date.now(), target.id).first()) return fail("already_member");
    // Masked: no log row holds an address (moderation/blocks.ts).
    const why = `${maskEmail(target.emailNorm)} -> ${maskEmail(to)}: ${body.reason}`;
    // What can throw comes before the commit: after it, a failure answer would lose the mail and the session end.
    const mailer = await mailerFor(env, config, ctx);
    // Passkeys and linked identities go too: whoever locked the member out may have added one.
    const moved = await servicesFor(env, config).sessions.changeEmail({
      userId: target.id,
      from: target.emailNorm,
      to,
      keepHash: null,
      dropPasskeys: true,
      log: logged(call, "member.email", "user", target.id, why),
    });
    if (!moved) return fail("bad_request");
    // Mail first: the change is committed, and a retry would be refused.
    const tpl = templateConfig(config);
    const sent = await Promise.all([
      mailer({ to: target.emailNorm, ...emailMovedAway({ newMasked: maskEmail(to) }, tpl) }),
      mailer({ to, ...emailMovedHere({ suspended: target.suspended }, tpl) }),
    ]);
    await endAfterCommit(env, target.id);
    return json({ id: target.id, email: to, mailed: sent.every(Boolean) });
  }),

  memberRoute(["POST"], "/api/admin/members/:id/quota", { ...ADMIN, body: memberQuotaBody }, async (call) => {
    const { config, body } = call;
    const target = await helped(call);
    if (target instanceof Response) return target;
    const base = config.library.quotaBytes;
    if (body.quotaBytes < base) return fail("bad_request");
    const db = dbOf(call.env.DB);
    // The default is stored as no override, so it follows a later change of the default.
    const write = db
      .prepare("UPDATE app_user SET quota_bytes = ? WHERE id = ?")
      .bind(body.quotaBytes === base ? null : body.quotaBytes, target.id);
    const why = `quota=${body.quotaBytes}: ${body.reason}`;
    await loggedBatch(db, logged(call, "member.quota", "user", target.id, why), [write]);
    return json({ id: target.id, quotaBytes: body.quotaBytes });
  }),

  // The member's own deletion, started for them: the same grace, and logging in can still cancel it. Of a suspended
  // account the address is blocked in the same step, so nobody logs in where the suspension kept them out.
  memberRoute(["POST"], "/api/admin/members/:id/close", { ...ADMIN, body: adminReasonBody }, async (call) => {
    const { env, config, ctx, body } = call;
    const target = await helped(call);
    if (target instanceof Response) return target;
    const deleteAfter = Date.now() + config.account.deleteGraceDays * DAY_MS;
    const db = dbOf(env.DB);
    const pepper = config.secrets.codePepper;
    if (target.suspended && !pepper) return fail("internal");
    const why = target.suspended ? `address blocked: ${body.reason}` : body.reason;
    const log = logged(call, "member.close", "user", target.id, why);
    const suspended =
      target.suspended && pepper
        ? {
            clocks: resumeClocks(libDbOf(env.DB), target.id, log.at),
            block: (
              await blockChange(db, pepper, target.emailNorm, true, log.at, {
                sql: "EXISTS (SELECT 1 FROM app_user WHERE id = ? AND status = 'deleting' AND delete_after = ?)",
                binds: [target.id, deleteAfter],
              })
            ).write,
          }
        : undefined;
    // As above, read before the commit. A blocked address cannot log in to cancel, so its mail does not offer it.
    const blocked = target.suspended || (await isEmailBlocked(db, pepper, target.emailNorm));
    const withheld = await isWithheld(db, target.id);
    const { mode } = await launchState(env);
    const mailer = await mailerFor(env, config, ctx);
    const { sessions } = servicesFor(env, config);
    const closed = await sessions.requestDeletion(target.id, deleteAfter, "", log, suspended);
    if (!closed) return fail("bad_request");
    await judgePublic(env, target.id, ctx);
    const mail = closedByAdmin({ deleteAfter, blocked, mode }, templateConfig(config));
    const mailed = !withheld && (await mailer({ to: target.emailNorm, ...mail }));
    await endAfterCommit(env, target.id);
    return json({ id: target.id, deleteAfter, mailed, withheld });
  }),

  // The panel never returns a file's name or id, and offers no way to open it: a reported file is only disabled.
  // `page` and `item` are what a report from a public page names, the ids /api/admin/public takes: `item` null is the whole page.
  // `finding`: a child abuse finding on it stands, which `reverses` can undo.
  memberRoute(["GET"], "/api/admin/reports", ADMIN, async ({ request, env, config }) => {
    const after = new URL(request.url).searchParams.get("after");
    const parsed = after === null ? null : REPORT_CURSOR.exec(after);
    if (after !== null && !parsed) return fail("bad_request");
    const { results: found } = await dbOf(env.DB)
      .prepare(
        `SELECT id, created_at, channel, category, detail, reporter_email, file_id IS NOT NULL AS has_file, guest_file_id IS NOT NULL AS guest_file,
           nca_ref IS NOT NULL AS nca_filed, status, resolution, copy_refused, status = 'open' AS is_open,
           EXISTS (SELECT 1 FROM library_file f WHERE f.id = report.file_id AND f.disabled_at IS NOT NULL) AS disabled,
           (SELECT p.id FROM public_page p WHERE p.user_id = report.public_user_id) AS page, public_item_id AS item,
           (SELECT p.rev FROM public_page p WHERE p.user_id = report.public_user_id) AS rev,
           ${STANDING} AS finding,
           ${COPY_OWED("?4")} AS copy_owed,
           ${REPORT_HELD("?4")}
         FROM report WHERE ?1 IS NULL OR (status = 'open', created_at, id) < (?1, ?2, ?3)
         ORDER BY is_open DESC, created_at DESC, id DESC LIMIT ${REPORTS_PAGE + 1}`,
      )
      .bind(parsed ? Number(parsed[1]) : null, parsed ? Number(parsed[2]) : null, parsed?.[3] ?? null, Date.now())
      .all<Record<string, string | number | null>>();
    const results = found.slice(0, REPORTS_PAGE);
    const last = results.at(-1);
    return json({
      ordinaryCopiesFull: await ordinaryCopiesFull(env, config.guestMaxBytes),
      next: found.length > REPORTS_PAGE && last ? `${last.is_open}.${last.created_at}.${last.id}` : null,
      reports: results.map((r) => ({
        id: r.id,
        createdAt: r.created_at,
        channel: r.channel,
        category: r.category,
        detail: r.detail,
        email: r.reporter_email,
        hasFile: r.has_file === 1,
        guestFile: r.guest_file === 1,
        fileDisabled: r.disabled === 1,
        heldUntil: r.held_until,
        copyRefused: r.copy_refused === 1 && r.held_until === null,
        copyMissing: r.copy_owed === 1,
        copyGone: r.copy_refused === COPY_GONE,
        ncaFiled: r.nca_filed === 1,
        page: r.page,
        item: r.item,
        rev: r.rev,
        finding: r.finding === 1,
        status: r.status,
        resolution: r.resolution,
      })),
    });
  }),

  // A report that came by mail (channel `email`). It names no file or session.
  memberRoute(["POST"], "/api/admin/reports", { ...ADMIN, body: mailedReportBody }, async (call) => {
    const { category, detail, reason } = call.body;
    const typed = call.body.email?.trim() ?? "";
    const email = typed ? normalizeEmail(typed) : null;
    if (typed && !email) return fail("email_invalid");
    const db = dbOf(call.env.DB);
    const id = newRef();
    const entry = logged(call, "report.enter", "report", id, reason);
    await loggedBatch(db, { ...entry, reportId: id }, [
      db
        .prepare(
          // The admin has read it: no mail is owed for it (moderation/untold.ts).
          `INSERT INTO report (id, created_at, channel, reporter_email, category, detail, mailed_at)
           VALUES (?1, ?2, 'email', ?3, ?4, ?5, ?2)`,
        )
        .bind(id, entry.at, email, category, detail),
    ]);
    return json({ id }, 201);
  }),

  // The way back from Disable File: the panel has no file ids, so the report names the file.
  memberRoute(["POST"], "/api/admin/reports/:id/enable", { ...ADMIN, body: adminReasonBody }, async (call) => {
    const id = call.match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(call.env.DB);
    const report = await db
      .prepare("SELECT file_id FROM report WHERE id = ?")
      .bind(id)
      .first<{ file_id: string | null }>();
    if (!report) return fail("not_found");
    if (!report.file_id) return fail("bad_request");
    // A file a filed report names stays off, whichever report asks.
    const filed = "EXISTS (SELECT 1 FROM report WHERE file_id = ? AND nca_ref IS NOT NULL)";
    if (await db.prepare(`SELECT 1 WHERE ${filed}`).bind(report.file_id).first()) return fail("forbidden");
    const applied = await loggedBatch(
      db,
      {
        ...logged(call, "file.enable", "file", report.file_id, call.body.reason),
        reportId: id,
        when: {
          sql: `EXISTS (SELECT 1 FROM library_file WHERE id = ? AND disabled_at IS NOT NULL) AND NOT ${filed}`,
          binds: [report.file_id, report.file_id],
        },
      },
      [
        db
          .prepare("UPDATE library_file SET disabled_at = NULL, disabled_reason = NULL WHERE id = ?")
          .bind(report.file_id),
      ],
    );
    if (!applied) return fail("bad_request");
    await judgeOwner(call.env, report.file_id, call.ctx);
    const waits = await db
      .prepare(`SELECT 1 FROM public_item i WHERE i.file_id = ?1 AND ${ENABLED}`)
      .bind(report.file_id)
      .first();
    return json({ id, enabled: true, ...(waits && { publicWaits: true as const }) });
  }),

  memberRoute(["POST"], "/api/admin/blocks", { ...ADMIN, body: blockBody }, async (call) => {
    const { env, config, body } = call;
    const pepper = config.secrets.codePepper;
    if (!pepper) return fail("internal");
    const emailNorm = normalizeEmail(body.email);
    if (!emailNorm) return fail("email_invalid");
    // As with suspend: the panel can never lock its own owners out. Unblocking cannot.
    if (body.blocked && config.account.adminEmails.has(emailNorm)) return fail("forbidden");
    const db = dbOf(env.DB);
    const change = await blockChange(db, pepper, emailNorm, body.blocked, Date.now());
    const action = body.blocked ? "email.block" : "email.unblock";
    const applied = await loggedBatch(
      db,
      { ...logged(call, action, "user", change.target, body.reason), when: change.when },
      [change.write],
    );
    // Nothing written means the list already said what was asked.
    return json({ blocked: body.blocked, alreadyBlocked: applied ? !body.blocked : body.blocked });
  }),

  // A hold belongs to a person (their files of the two weeks before) or to one guest file. From a report: the guest
  // file it names, or the owner of the library file it names; a screen's session says nothing about what was seen.
  // The answer holds no file name or id; ten copies a call, so press again while `more`.
  memberRoute(["POST"], "/api/admin/reports/:id/hold", { ...ADMIN, body: adminReasonBody }, async (call) => {
    const { env, match, body } = call;
    const id = match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(env.DB);
    const report = await db
      .prepare(
        `SELECT r.created_at, r.category, r.nca_ref IS NOT NULL AS filed, r.file_id, r.guest_file_id, f.user_id AS owner
         FROM report r LEFT JOIN library_file f ON f.id = r.file_id WHERE r.id = ?`,
      )
      .bind(id)
      .first<{
        created_at: number;
        category: string;
        filed: number;
        file_id: string | null;
        guest_file_id: string | null;
        owner: string | null;
      }>();
    if (!report) return fail("not_found");
    const person = report.owner;
    let target: HoldTarget;
    if (person) {
      const from = report.created_at - PERSON_WINDOW_MS;
      target = { userId: person, from, to: report.created_at, also: report.file_id };
    } else if (report.guest_file_id) {
      target = { fileIds: [report.guest_file_id] };
    } else {
      return fail("bad_request");
    }
    // The log row first: a copy is never made unlogged.
    await loggedBatch(db, { ...logged(call, "report.hold", "report", id, body.reason), reportId: id }, []);
    const keepMs = holdPeriod(report.category, report.filed === 1);
    const made = await holdFiles(env, { reportId: id, target, keepMs }, Date.now());
    return json(await holdAnswer(db, made, REPORT_HELD, "report", id));
  }),

  memberRoute(["POST"], "/api/admin/reports/:id/release", { ...ADMIN, body: adminReasonBody }, async (call) => {
    const id = call.match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(call.env.DB);
    const report = await db
      .prepare("SELECT category = 'child_safety' AND status = 'open' AS undecided FROM report WHERE id = ?")
      .bind(id)
      .first<{ undecided: number }>();
    if (!report) return fail("not_found");
    // Its hold keeps the file's public item closed, and only a decision opens that.
    if (report.undecided === 1) return fail("wrong_state");
    const entry = { ...logged(call, "report.release", "report", id, call.body.reason), reportId: id };
    const release = holdRelease(db, { reportId: id }, entry.at);
    const applied = await loggedBatch(db, { ...entry, when: release.when }, [release.write]);
    return releaseAnswer(db, applied, REPORT_HELD, "report", id);
  }),

  // A hold with no report: the person's two weeks up to now, for the short period.
  memberRoute(["POST"], "/api/admin/members/:id/hold", { ...ADMIN, body: adminReasonBody }, async (call) => {
    const id = call.match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(call.env.DB);
    if (!(await db.prepare("SELECT 1 FROM app_user WHERE id = ?").bind(id).first())) return fail("not_found");
    const entry = logged(call, "member.hold", "user", id, call.body.reason);
    await loggedBatch(db, entry, []);
    const target = { userId: id, from: entry.at - PERSON_WINDOW_MS, to: entry.at };
    const made = await holdFiles(call.env, { reportId: null, target, keepMs: holdPeriod("other") }, entry.at);
    return json(await holdAnswer(db, made, MEMBER_HELD, "app_user", id));
  }),

  memberRoute(["POST"], "/api/admin/members/:id/release", { ...ADMIN, body: adminReasonBody }, async (call) => {
    const id = call.match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(call.env.DB);
    const entry = logged(call, "member.release", "user", id, call.body.reason);
    const release = holdRelease(db, { userId: id }, entry.at);
    const applied = await loggedBatch(db, { ...entry, when: release.when }, [release.write]);
    return releaseAnswer(db, applied, MEMBER_HELD, "app_user", id);
  }),

  memberRoute(["POST"], "/api/admin/reports/:id/resolve", { ...ADMIN, body: resolveReportBody }, async (call) => {
    const { env, config, ctx, match, body } = call;
    const id = match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(env.DB);
    const report = await db
      .prepare(
        `SELECT file_id, EXISTS (SELECT 1 FROM public_page WHERE user_id = report.public_user_id) AS on_page
         FROM report WHERE id = ? AND status = 'open'`,
      )
      .bind(id)
      .first<{ file_id: string | null; on_page: number }>();
    if (!report) return fail("not_found");
    // It is decided on what visitors see, and its owner is told why (routes/admin-public.ts).
    if (report.on_page === 1) return fail("wrong_state");
    if (body.action === "disable" && !report.file_id) return fail("bad_request");
    const at = Date.now();
    // The evidence copy first (OSA-02); a file already gone has nothing to hold or disable.
    if (body.action === "disable" && report.file_id) {
      const held = await holdFiles(env, { reportId: id, target: { fileIds: [report.file_id] } }, at);
      if (held.more) return fail("internal");
    }
    const resolution = body.action === "disable" ? "disabled" : "dismissed";
    // Whom to tell, read before the commit. A file that was off already changes nothing for its owner.
    const owner =
      body.action === "disable"
        ? await db
            .prepare(
              `SELECT u.id, u.email_norm, f.name FROM library_file f JOIN app_user u ON u.id = f.user_id
               WHERE f.id = ? AND f.disabled_at IS NULL AND u.email_norm IS NOT NULL`,
            )
            .bind(report.file_id)
            .first<{ id: string; email_norm: string; name: string }>()
        : null;
    const withheld = owner !== null && (await isWithheld(db, owner.id));
    const { mode } = await launchState(env);
    const mailer = await mailerFor(env, config, ctx);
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
    if (!applied) return fail("not_found");
    const told = owner && {
      mailed:
        !withheld &&
        (await mailer({ to: owner.email_norm, ...fileDisabled({ name: owner.name, mode }, templateConfig(config)) })),
      withheld,
    };
    // A dismissed child abuse report closes the file's public item no more (rule.ts).
    if (report.file_id) await judgeOwner(env, report.file_id, ctx);
    return json({ id, resolution, ...told });
  }),

  // The one place nca_ref is written: the migration-0019 trigger stamps nca_filed_at, which starts the report's NCA
  // retention clocks, and the held copies follow it. The reference is the log row's reason, so a filing is never
  // unlogged (OSA-05).
  memberRoute(["POST"], "/api/admin/reports/:id/nca", { ...ADMIN, body: ncaBody }, async (call) => {
    const { env, match, body } = call;
    const id = match.pathname.groups.id ?? "";
    if (!PUBLIC_ID.test(id)) return fail("not_found");
    const db = dbOf(env.DB);
    const report = await db
      .prepare("SELECT file_id, guest_file_id, nca_ref FROM report WHERE id = ?")
      .bind(id)
      .first<{ file_id: string | null; guest_file_id: string | null; nca_ref: string | null }>();
    if (!report) return fail("not_found");
    // The filed report gets its own row for the file it names, so nothing done elsewhere can end that copy.
    const named = [report.file_id, report.guest_file_id].filter((v): v is string => v !== null);
    if (report.nca_ref === null && named.length > 0) {
      await holdFiles(env, { reportId: id, target: { fileIds: named } }, Date.now());
    }
    const unfiled = { sql: "EXISTS (SELECT 1 FROM report WHERE id = ? AND nca_ref IS NULL)", binds: [id] };
    const applied = await loggedBatch(
      db,
      {
        ...logged(call, "report.nca_filed", "report", id, `NCA reference ${body.reference}`),
        reportId: id,
        when: unfiled,
      },
      [
        db.prepare("UPDATE report SET nca_ref = ? WHERE id = ? AND nca_ref IS NULL").bind(body.reference, id),
        extendHolds(db, id),
      ],
    );
    return applied ? json({ id, filed: true }) : fail("bad_request");
  }),
];
