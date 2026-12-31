// Contract, admin: every route under /api/admin, for the /admin panel. To anyone but an admin every route here is
// `not_found`, over the limit and with a wrong method too.
//
// Every route needs a proof under 5 minutes old by a passkey at least a day old (else `reauth_required`: prove again,
// then repeat). The invite routes alone take a mailed code until the admin has such a passkey.
import { z } from "zod";
import { emptyBody } from "./requests.ts";
import {
  adminReasonBody,
  blockBody,
  inviteBody,
  mailedReportBody,
  memberEmailBody,
  memberQuotaBody,
  ncaBody,
  resolveReportBody,
  settingBody,
  viewBody,
} from "./requests-admin.ts";
import { ALWAYS, type RouteEntry, WRITE } from "./route.ts";

const id = z.string();
const time = z.number().int();
const count = z.number().int();
const nextPage = z.string().nullable();

const invite = z.strictObject({
  id,
  email: z.string(),
  note: z.string().nullable(),
  createdAt: time,
  expiresAt: time,
  lastSentAt: time.nullable(),
  sends: count,
  /** open, expired, accepted or revoked. */
  status: z.string(),
});
const invites = z.strictObject({
  invites: z.array(invite),
  /** `cap` is null in open mode. */
  usage: z.strictObject({ open: count, members: count, cap: count.nullable() }),
  you: z.string().nullable(),
});
/** `link` is null when a replayed key's invite has since been resent, revoked, accepted or has expired. */
const sentInvite = z.strictObject({ id, link: z.string().nullable(), expiresAt: time, mailed: z.boolean() });

const trip = z.strictObject({
  switch: z.string(),
  value: z.string(),
  trippedAt: time,
  reason: z.string(),
  reading: z.string(),
  alerted: z.boolean(),
  prior: z.string(),
});
const status = z.strictObject({
  /** preview or open. */
  mode: z.string(),
  lockout: z.boolean(),
  gates: z.record(z.string(), z.boolean()),
  launchReady: z.boolean(),
  /**
   * What the public pages' own Worker is told now, so what visitors get within a minute; null when it cannot be read. It can
   * be stricter than the switches: `off` or no `files` with the switch on is settled by pressing that switch again.
   */
  publicTold: z.strictObject({ state: z.enum(["on", "busy", "off"]), files: z.boolean() }).nullable(),
  /** Each step before public pages and before files on them: the day it was done (YYYY-MM-DD), or null. */
  publicSteps: z.record(z.string(), z.string().nullable()),
  /** How many days after its mail the notice about files counts; every other step counts from its own day. */
  publicNoticeDays: count,
  /** What still keeps the switch `public` from on, by name; the next is the same for `public_files`. */
  publicNeeds: z.array(z.string()),
  /** What still keeps `public` from `owner`: pages for the admins' own accounts alone, with none of the steps. */
  publicOwnerNeeds: z.array(z.string()),
  publicFilesNeeds: z.array(z.string()),
  switches: z.array(z.strictObject({ name: z.string(), value: z.string(), values: z.array(z.string()) })),
  /** Null when the guard cannot be reached. */
  trips: z.array(trip).nullable(),
  restoreHeld: z.boolean(),
});

const meter = z.strictObject({
  meter: z.string(),
  label: z.string(),
  unit: z.string(),
  today: z.number(),
  last7: z.number(),
  last30: z.number(),
  monthToDate: z.number(),
  monthToDateUsd: z.number(),
  p95: z.number(),
  historyDays: count,
  floor: z.number(),
  ceiling: z.number(),
  tripLine: z.number(),
  warnLine: z.number(),
  wantPctOfCeiling: z.number(),
  nearCeiling: z.boolean(),
  suggestedCeiling: z.number(),
  ceilingVar: z.string(),
});
const named = z.array(z.strictObject({ name: z.string(), n: count }));
/** Nearest-rank percentiles; null where `n` is 0. */
const timing = z.strictObject({ n: count, p50Ms: count.nullable(), p90Ms: count.nullable() });
export const usageWeek = z.strictObject({
  from: time,
  sessions: z.strictObject({ guest: count, member: count }),
  /** The calendar week that starts at `from`, not the 7 days. */
  activeWeek: z.strictObject({ from: time, members: count }),
  codesShown: count,
  connected: count,
  presented: count,
  opened: count,
  /** By the start's failure cause. */
  notOpened: named,
  files: z.strictObject({ pdf: count, picture: count, powerpoint: count, video: count, other: count }),
  /** By error code, the demo included; `rate_limited` counts minutes, at most one a minute. */
  limits: named,
  /** By the conversion's error. */
  conversionsFailed: named,
  scanToOpen: timing,
  convert: timing,
});
/** The last 7 days, then the 7 before. */
const usage = z.strictObject({ weeks: z.tuple([usageWeek, usageWeek]) });
/** Null before the breaker's first run, or when the guard cannot be reached. */
const spend = z.strictObject({
  report: z
    .strictObject({
      at: time,
      month: z.string(),
      budgetUsd: z.number(),
      monthToDateUsd: z.number(),
      projectedUsd: z.number(),
      percentOfBudget: z.number(),
      meters: z.array(meter),
      gauges: z.array(
        z.strictObject({
          name: z.string(),
          value: z.number(),
          warnAt: z.number(),
          stopAt: z.number(),
          usd: z.number(),
        }),
      ),
      platform: z
        .strictObject({ monthToDateUsd: z.number(), projectedUsd: z.number(), suggestedLimitUsd: z.number() })
        .optional(),
      /** Visitors of public pages, on a budget of their own and in no figure above; absent while there are no such pages. */
      visitors: z
        .strictObject({
          /** on, busy or off. */
          state: z.string(),
          todayUsd: z.number(),
          monthUsd: z.number(),
          dayLineUsd: z.number(),
          monthLineUsd: z.number(),
        })
        .optional(),
      trips: z.array(trip),
      unmeasured: z.array(z.string()),
      sources: z.string(),
      nextReview: z.string(),
      adminUrl: z.string(),
    })
    .nullable(),
});

const members = z.strictObject({
  /** Send back as `?after=`; null on the last page. */
  next: nextPage,
  members: z.array(
    z.strictObject({
      id,
      email: z.string(),
      /** active, deleting or purging; suspension is `suspendedAt`. */
      status: z.string(),
      suspendedAt: time.nullable(),
      suspendedReason: z.string().nullable(),
      lastSeenAt: time.nullable(),
      usedBytes: count,
      quotaBytes: count,
      heldUntil: time.nullable(),
      /** Their part of today's limits for everyone, in percent; null while the guard can't be reached. */
      today: z.strictObject({ conversion: count, uploads: count, library: count }).nullable(),
    }),
  ),
});

const reports = z.strictObject({
  ordinaryCopiesFull: z.boolean(),
  next: nextPage,
  reports: z.array(
    z.strictObject({
      id,
      createdAt: time,
      channel: z.string(),
      category: z.string(),
      detail: z.string(),
      email: z.string().nullable(),
      hasFile: z.boolean(),
      guestFile: z.boolean(),
      fileDisabled: z.boolean(),
      heldUntil: time.nullable(),
      copyRefused: z.boolean(),
      /** A copy is due and still to be made; Bloop goes on trying. */
      copyMissing: z.boolean(),
      /** A file it held was gone before there was a copy: there will be none. */
      copyGone: z.boolean(),
      ncaFiled: z.boolean(),
      /** What a report from a public page names, by the ids /api/admin/public takes; `item` null is the whole page. */
      page: id.nullable(),
      item: id.nullable(),
      /** The page's `rev`, for that call. */
      rev: z.number().int().nullable(),
      /** A child abuse finding on it stands, which `reverses` can undo. */
      finding: z.boolean(),
      /** open or resolved. */
      status: z.string(),
      resolution: z.string().nullable(),
    }),
  ),
});

/** Ten copies a call: ask again while `more`. */
const held = z.strictObject({ held: count, missing: count, more: z.boolean(), heldUntil: time.nullable() });
const released = z.strictObject({ heldUntil: time.nullable() });

const shared = {
  access: "admin",
  credential: "The sign-in cookie, which the browser sends.",
  limits: "Per address, then per admin.",
  rates: { RL_MEMBER_IP: 300, RL_ADMIN: 60 },
} as const;
const PROVED = "An admin, proved again just now by a passkey at least a day old.";
const read = { ...shared, methods: ["GET"], before: PROVED, duplicate: "safe", status: "used" } as const;
const action = {
  ...shared,
  methods: ["POST"],
  before: `${PROVED} Each call is logged.`,
  duplicate: "safe",
  status: "used",
} as const;
const invited = {
  ...shared,
  before: "An admin, proved again just now; by a passkey once the admin has one a day old.",
  status: "used",
} as const;

const DENIED = ["rate_limited", "reauth_required", "not_found"] as const;
const READ = [...ALWAYS, ...DENIED] as const;
const ACT = [...WRITE, ...DENIED] as const;
const GUARDED = [...ACT, "forbidden"] as const;
const KEY = "Idempotency-Key: a UUID.";

export const adminEntries: readonly RouteEntry[] = [
  {
    ...invited,
    methods: ["GET"],
    path: "/api/admin/invites",
    summary: "The newest 200 invites, the places used and the admin's own address.",
    answers: { 200: invites },
    errors: READ,
    duplicate: "safe",
  },
  {
    ...invited,
    methods: ["POST"],
    path: "/api/admin/invites",
    summary: "Invite an address, or reissue its open invite. The link is answered whether or not the mail went.",
    headers: KEY,
    body: inviteBody,
    answers: { 201: sentInvite },
    errors: [...ACT, "email_invalid", "invite_refused", "already_member", "invite_cap", "idempotency_key_reused"],
    duplicate: "keyed",
  },
  {
    ...invited,
    methods: ["POST"],
    path: "/api/admin/invites/:id/resend",
    summary: "A new link and mail for an open invite; the old link dies.",
    headers: `${KEY} Optional.`,
    body: emptyBody,
    answers: { 200: sentInvite },
    errors: [...ACT, "invite_refused", "invite_cap", "idempotency_key_reused"],
    duplicate: "keyed",
  },
  {
    ...invited,
    methods: ["DELETE"],
    path: "/api/admin/invites/:id",
    summary: "Revoke an open invite.",
    body: emptyBody,
    answers: { 204: { kind: "empty", note: "Revoked." } },
    errors: ACT,
    duplicate: "safe",
  },
  {
    ...action,
    path: "/api/admin/view",
    summary: "See the open site as this admin alone, or stop: sets or clears a cookie.",
    body: viewBody,
    answers: { 200: z.strictObject({ viewing: z.boolean() }) },
    errors: ACT,
  },
  {
    ...read,
    path: "/api/admin/status",
    summary: "The launch mode, its checks, every switch, the latched trips and the restore hold.",
    answers: { 200: status },
    errors: READ,
  },
  {
    ...read,
    path: "/api/admin/spend",
    summary: "The latest spend report, at most 5 minutes old.",
    answers: { 200: spend },
    errors: READ,
  },
  {
    ...read,
    path: "/api/admin/usage",
    summary: "Counts and times of the last 7 days beside the 7 before, naming nobody.",
    answers: { 200: usage },
    errors: READ,
  },
  {
    ...action,
    methods: ["PUT"],
    path: "/api/admin/settings/:key",
    summary: "Set the launch mode, the preview lockout, a launch check, a step for public pages or one switch.",
    body: settingBody,
    answers: { 200: z.strictObject({ key: z.string(), value: z.string() }) },
    errors: [...ACT, "gate_incomplete", "switch_off_first"],
  },
  {
    ...action,
    path: "/api/admin/stop",
    summary: "Stop everything that costs or takes files in; sign-in, mail and invites stay.",
    body: adminReasonBody,
    answers: { 200: z.strictObject({ stopped: z.array(z.string()) }) },
    errors: ACT,
  },
  {
    ...action,
    path: "/api/admin/breakers/reset",
    summary: "Reset every tripped spend breaker to what it was.",
    body: adminReasonBody,
    answers: { 200: z.strictObject({ reset: z.array(z.string()) }) },
    errors: ACT,
  },
  {
    ...read,
    path: "/api/admin/members",
    summary: "The members, newest first, 100 a page.",
    query: z.looseObject({ after: z.string().optional() }),
    answers: { 200: members },
    errors: [...READ, "bad_request"],
  },
  {
    ...action,
    path: "/api/admin/members/:id/suspend",
    summary:
      "Suspend a member: live screens end, every member route refuses them and a mail tells them. Never an admin. `withheld`: a child abuse report is about them, so they are not told.",
    body: adminReasonBody,
    answers: { 200: z.strictObject({ id, suspended: z.boolean(), mailed: z.boolean(), withheld: z.boolean() }) },
    errors: GUARDED,
  },
  {
    ...action,
    path: "/api/admin/members/:id/unsuspend",
    summary: "Lift a suspension; the suspended time is given back to every retention clock.",
    body: adminReasonBody,
    answers: { 200: z.strictObject({ id, suspended: z.boolean() }) },
    errors: ACT,
  },
  {
    ...action,
    path: "/api/admin/members/:id/email",
    summary: "Move a member who lost their mailbox to a new address; every session and passkey ends.",
    body: memberEmailBody,
    answers: { 200: z.strictObject({ id, email: z.string(), mailed: z.boolean() }) },
    errors: [...GUARDED, "email_invalid", "invite_refused", "already_member"],
  },
  {
    ...action,
    path: "/api/admin/members/:id/quota",
    summary: "Raise one member's storage limit; the default limit removes the override.",
    body: memberQuotaBody,
    answers: { 200: z.strictObject({ id, quotaBytes: count }) },
    errors: GUARDED,
  },
  {
    ...action,
    path: "/api/admin/members/:id/close",
    summary:
      "Start a member's account deletion for them, with the usual grace. A suspended member's address is blocked with it, so they cannot cancel. `withheld` as for suspend.",
    body: adminReasonBody,
    answers: {
      200: z.strictObject({ id, deleteAfter: time, mailed: z.boolean(), withheld: z.boolean() }),
    },
    errors: GUARDED,
  },
  {
    ...action,
    path: "/api/admin/members/:id/hold",
    summary: "Keep a copy of a member's files of the last two weeks, with no report.",
    body: adminReasonBody,
    answers: { 200: held },
    errors: ACT,
    status: "offered",
  },
  {
    ...action,
    path: "/api/admin/members/:id/release",
    summary: "End the holds on a member's files; one the law keeps stays (`forbidden`).",
    body: adminReasonBody,
    answers: { 200: released },
    errors: GUARDED,
    status: "offered",
  },
  {
    ...read,
    path: "/api/admin/reports",
    summary: "The abuse reports, open ones first, 100 a page. No file name or id.",
    query: z.looseObject({ after: z.string().optional() }),
    answers: { 200: reports },
    errors: [...READ, "bad_request"],
  },
  {
    ...action,
    path: "/api/admin/reports",
    summary: "Enter a report that came by mail.",
    body: mailedReportBody,
    answers: { 201: z.strictObject({ id }) },
    errors: [...ACT, "email_invalid"],
    duplicate: "makes another",
    status: "offered",
  },
  {
    ...action,
    path: "/api/admin/reports/:id/enable",
    summary:
      "Turn the report's disabled file back on; never one a filed report names. `publicWaits`: it stands on a public page and stays closed there until Approve, and the list `stopped` of /api/admin/public has it.",
    body: adminReasonBody,
    answers: { 200: z.strictObject({ id, enabled: z.boolean(), publicWaits: z.literal(true).optional() }) },
    errors: GUARDED,
    status: "offered",
  },
  {
    ...action,
    path: "/api/admin/blocks",
    summary: "Block an address from invites and sign-up, or unblock it.",
    body: blockBody,
    answers: { 200: z.strictObject({ blocked: z.boolean(), alreadyBlocked: z.boolean() }) },
    errors: [...GUARDED, "email_invalid"],
    status: "offered",
  },
  {
    ...action,
    path: "/api/admin/reports/:id/hold",
    summary: "Keep a copy of what a report is about: the guest file, or the file owner's last two weeks.",
    body: adminReasonBody,
    answers: { 200: held },
    errors: ACT,
    status: "offered",
  },
  {
    ...action,
    path: "/api/admin/reports/:id/release",
    summary:
      "End a report's holds; one the law keeps stays (`forbidden`), and a child abuse report is decided first (`wrong_state`).",
    body: adminReasonBody,
    answers: { 200: released },
    errors: [...GUARDED, "wrong_state"],
    status: "offered",
  },
  {
    ...action,
    path: "/api/admin/reports/:id/resolve",
    summary:
      "Dismiss an open report, or disable its file (a copy is kept first) and mail its owner; `withheld`: a child abuse report is about them, so they are not told. One about a public page is `wrong_state`: it is decided under /api/admin/public.",
    body: resolveReportBody,
    answers: {
      200: z.strictObject({
        id,
        resolution: z.string(),
        // Absent where nothing changed for an owner.
        mailed: z.boolean().optional(),
        withheld: z.boolean().optional(),
      }),
    },
    errors: [...ACT, "wrong_state"],
  },
  {
    ...action,
    path: "/api/admin/reports/:id/nca",
    summary: "Record the reference of a filing with the National Crime Agency. Once a report.",
    body: ncaBody,
    answers: { 200: z.strictObject({ id, filed: z.boolean() }) },
    errors: ACT,
  },
];
