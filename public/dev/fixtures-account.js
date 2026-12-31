// The gallery's states for /account and the /admin tabs after Invites (src/worker/pages.ts DEV_LOCAL; fixtures.js
// registers them).
import { admin } from "./fixtures-auth.js";
import { ok, refuse } from "./stubs.js";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const click = (/** @type {string} */ selector) => ({ click: selector });
const feature = (/** @type {string} */ id) => click(`[data-feature='${id}']`);
/** An act in a row's menu: the row's ⋯, then the item. @param {string} key the row's @param {string} id */
export const inMenu = (key, id) => [click(`[data-key='${key}'] .row-act`), feature(id)];

export const SESSIONS = [
  {
    id: "s1",
    label: "Safari on iPhone",
    method: "passkey",
    createdAt: Date.now() - 3 * DAY,
    lastSeenAt: Date.now() - MIN,
    current: true,
  },
  {
    id: "s2",
    label: "Chrome on Mac",
    method: "code",
    createdAt: Date.now() - 9 * DAY,
    lastSeenAt: Date.now() - 5 * 60 * MIN,
    current: false,
  },
  {
    id: "s3",
    label: "Firefox on a very long named lecture hall computer",
    method: "code",
    createdAt: Date.now() - 20 * DAY,
    lastSeenAt: Date.now() - 4 * DAY,
    current: false,
  },
];
export const PASSKEYS = [
  {
    id: "p1",
    name: "Ada's iPhone",
    createdAt: Date.now() - 30 * DAY,
    lastUsedAt: Date.now() - 2 * DAY,
    backedUp: true,
  },
  { id: "p2", name: "Work laptop", createdAt: Date.now() - 6 * DAY, lastUsedAt: null, backedUp: false },
];
export const ME = {
  signedIn: true,
  source: "library",
  email: "ada@example.test",
  admin: false,
  launchMode: "open",
  status: "active",
  deleteAfter: null,
  deleteGraceDays: 30,
  passkeys: 2,
  quota: { used: 1_288_490_189, total: 5_368_709_120 },
  limits: { fileBytes: 524_288_000, decksDay: 40, decksUsed: 12 },
};

/** @param {string} id @param {string} title @param {Record<string, any>} api @param {object[]} [steps] */
export const account = (id, title, api, steps = []) => ({
  id,
  group: "Account",
  title,
  surface: "account",
  search: "",
  api: {
    "GET /api/me": () => ok(ME),
    "GET /api/me/sessions": () => ok(SESSIONS),
    "GET /api/me/passkeys": () => ok(PASSKEYS),
    "GET /api/me/connections": () => ok({ connections: [], available: [] }),
    "GET /api/me/screens": () => ok({ screens: [] }),
    "GET /api/page": () => refuse("not_found", 404),
    ...api,
  },
  frames: () => [],
  steps,
});
export const TAB = (/** @type {string} */ name) => [click(`#side [href="#${name}"]`)];

const SWITCHES = [
  ["guest_files", ["on", "stopped"], "on"],
  ["uploads", ["on", "readonly", "off"], "off"],
  ["convert", ["on", "account_only", "off"], "account_only"],
  ["email", ["on", "admin_only", "off"], "on"],
  ["export", ["on", "off"], "on"],
  ["public", ["on", "owner", "off"], "off"],
].map(([name, values, value]) => ({ name, values, value }));
export const STATUS = {
  mode: "preview",
  lockout: false,
  gates: { "gate.ico": true, "gate.osa": false, "gate.legal": false },
  launchReady: false,
  publicTold: { state: "off", files: false },
  publicSteps: {},
  publicNoticeDays: 30,
  publicNeeds: [],
  publicOwnerNeeds: [],
  publicFilesNeeds: [],
  switches: SWITCHES,
  restoreHeld: false,
  trips: [
    {
      switch: "uploads",
      value: "off",
      trippedAt: Date.now() - 2 * 60 * MIN,
      reason: "The month's R2 operations passed their ceiling",
      reading: "",
      alerted: true,
      prior: "on",
    },
  ],
};
const REPORT = {
  at: Date.now(),
  month: "2026-12",
  budgetUsd: 50,
  monthToDateUsd: 12.4,
  projectedUsd: 31.2,
  percentOfBudget: 24.8,
  meters: [
    { meter: "email", label: "Email sends", unit: "mails", today: 14, monthToDate: 212, monthToDateUsd: 0.21 },
    { meter: "convert", label: "Converter time", unit: "minutes", today: 38.5, monthToDate: 640, monthToDateUsd: 9.6 },
    { meter: "r2_a", label: "R2 writes", unit: "ops", today: 1200, monthToDate: 18400, monthToDateUsd: 2.59 },
  ].map((m) => ({
    ...m,
    last7: m.today * 7,
    last30: m.monthToDate,
    p95: m.today,
    historyDays: 30,
    floor: 0,
    ceiling: m.today * 10,
    tripLine: m.today * 9,
    warnLine: m.today * 7,
    wantPctOfCeiling: 50,
    nearCeiling: false,
    suggestedCeiling: m.today * 10,
    ceilingVar: "",
  })),
  gauges: [{ name: "r2_storage_bytes", value: 212e9, warnAt: 1200e9, stopAt: 1500e9, usd: 3.18 }],
  visitors: { state: "on", todayUsd: 0.04, monthUsd: 0.61, dayLineUsd: 0.5, monthLineUsd: 5 },
  trips: [],
  unmeasured: ["Logs (no meter yet)", "CopyPart calls to file storage (price not known)"],
  sources: "Cloudflare Analytics, and the site's own counters",
  nextReview: "2027-01-01",
  adminUrl: "https://example.test/admin#spend",
};
export const SPENT = { "GET /api/admin/spend": () => ok({ report: REPORT }) };

const WEEK = {
  from: Date.now() - 7 * DAY,
  sessions: { guest: 31, member: 112 },
  activeWeek: { from: Date.now() - 2 * DAY, members: 18 },
  codesShown: 420,
  connected: 171,
  presented: 143,
  opened: 136,
  notOpened: [
    { name: "ended_early", n: 5 },
    { name: "timeout", n: 2 },
  ],
  files: { pdf: 61, picture: 14, powerpoint: 88, video: 9, other: 4 },
  limits: [
    { name: "rate_limited", n: 6 },
    { name: "session_full", n: 1 },
  ],
  conversionsFailed: [{ name: "encrypted", n: 2 }],
  scanToOpen: { n: 136, p50Ms: 6400, p90Ms: 19_200 },
  convert: { n: 74, p50Ms: 21_000, p90Ms: 94_000 },
};
/** The 7 days before: quieter, with nothing in the way. */
const BEFORE = {
  ...WEEK,
  from: WEEK.from - 7 * DAY,
  sessions: { guest: 12, member: 80 },
  activeWeek: { from: WEEK.activeWeek.from - 7 * DAY, members: 15 },
  notOpened: [],
  limits: [],
  conversionsFailed: [],
  convert: { n: 0, p50Ms: null, p90Ms: null },
};
export const USED = { "GET /api/admin/usage": () => ok({ weeks: [WEEK, BEFORE] }) };
export const MEMBERS = [
  {
    id: "m1",
    email: "grace@example.test",
    status: "active",
    suspendedAt: null,
    suspendedReason: null,
    lastSeenAt: Date.now() - 2 * 60 * MIN,
    usedBytes: 84 * 1024 * 1024,
    quotaBytes: 5 * 1024 * 1024 * 1024,
    heldUntil: null,
    today: { conversion: 50, uploads: 12, library: 3 },
  },
  {
    id: "m2",
    email: "alan@example.test",
    status: "deleting",
    suspendedAt: null,
    suspendedReason: null,
    lastSeenAt: Date.now() - 12 * DAY,
    usedBytes: 0,
    quotaBytes: 5 * 1024 * 1024 * 1024,
    heldUntil: null,
    today: { conversion: 0, uploads: 0, library: 0 },
  },
  {
    id: "m3",
    email: "a-much-longer.address@a-long-domain-name.example.test",
    status: "active",
    suspendedAt: Date.now() - DAY,
    suspendedReason: "abuse",
    lastSeenAt: Date.now() - 3 * DAY,
    usedBytes: 1500 * 1024 * 1024,
    quotaBytes: 10 * 1024 * 1024 * 1024,
    heldUntil: null,
    today: { conversion: 0, uploads: 0, library: 0 },
  },
];
export const REPORTS = [
  {
    id: "r1",
    createdAt: Date.now() - 3 * 60 * MIN,
    channel: "screen",
    category: "child_safety",
    detail: "A slide on the screen showed something that must not be there.",
    hasFile: true,
    email: null,
    guestFile: false,
    fileDisabled: false,
    heldUntil: null,
    copyRefused: false,
    copyMissing: false,
    copyGone: false,
    ncaFiled: false,
    page: null,
    item: null,
    rev: null,
    finding: false,
    status: "open",
    resolution: null,
  },
  {
    id: "r2",
    createdAt: Date.now() - DAY,
    channel: "site",
    category: "spam",
    detail: "A link in a deck goes to a scam page.",
    hasFile: false,
    email: null,
    guestFile: false,
    fileDisabled: false,
    heldUntil: null,
    copyRefused: false,
    copyMissing: false,
    copyGone: false,
    ncaFiled: false,
    page: null,
    item: null,
    rev: null,
    finding: false,
    status: "open",
    resolution: null,
  },
  {
    id: "r3",
    createdAt: Date.now() - 6 * DAY,
    channel: "email",
    category: "copyright",
    detail: "Slides copied from a paid course.",
    hasFile: true,
    email: null,
    guestFile: false,
    fileDisabled: false,
    heldUntil: null,
    copyRefused: false,
    copyMissing: false,
    copyGone: false,
    ncaFiled: true,
    page: null,
    item: null,
    rev: null,
    finding: false,
    status: "resolved",
    resolution: "disabled",
  },
];

/** The members list in two pages: the first carries a cursor, the page it names has a member the first lacks. */
const PAGED_MEMBERS = {
  "GET /api/admin/members": (/** @type {unknown} */ _body, /** @type {URLSearchParams} */ query) =>
    query.has("after")
      ? ok({ members: [{ ...MEMBERS[0], id: "m4", email: "edsger@example.test" }], next: null })
      : ok({ members: MEMBERS, next: "1.x" }),
};

export const ACCOUNT_STATES = [
  account("acct-overview", "Account: overview", {}),
  account("acct-sessions", "Account: sessions", {}, [feature("account-signout-all")]),
  account("acct-passkeys", "Account: rename a passkey", {}, inMenu("p1", "account-passkey-rename")),
  account("acct-email-change", "Account: change the email", {}, [feature("account-email-change")]),
  account("acct-delete", "Account: delete asks first", {}, [feature("account-delete")]),
  account("acct-deleting", "Account: deletion scheduled", {
    "GET /api/me": () => ok({ ...ME, status: "deleting", deleteAfter: Date.now() + 20 * DAY }),
    "GET /api/me/sessions": () => refuse("auth_required", 401),
    "GET /api/me/passkeys": () => refuse("auth_required", 401),
  }),
  admin(
    "admin-settings-calm",
    "Admin: settings on an ordinary day, the site open",
    {
      "GET /api/admin/status": () =>
        ok({
          ...STATUS,
          mode: "open",
          trips: [],
          switches: SWITCHES.map((s) => ({ ...s, value: s.name === "public" ? "off" : (s.values[0] ?? "") })),
        }),
    },
    TAB("settings"),
  ),
  admin("admin-spend", "Admin: spend", SPENT, TAB("spend")),
  admin("admin-usage", "Admin: usage", USED, TAB("usage")),
  admin("admin-settings", "Admin: settings", { "GET /api/admin/status": () => ok(STATUS) }, TAB("settings")),
  admin(
    "admin-members",
    "Admin: members",
    { "GET /api/admin/members": () => ok({ members: MEMBERS, next: null }) },
    TAB("members"),
  ),
  admin("admin-members-more", "Admin: members, more to show", PAGED_MEMBERS, TAB("members")),
  admin("admin-members-more-shown", "Admin: members, after Show More", PAGED_MEMBERS, [
    ...TAB("members"),
    feature("admin-members-more"),
  ]),
  admin(
    "admin-reports",
    "Admin: reports",
    { "GET /api/admin/reports": () => ok({ reports: REPORTS, next: null, ordinaryCopiesFull: false }) },
    TAB("reports"),
  ),
  admin(
    "admin-reports-nca-ask",
    "Admin: reports, record an NCA filing",
    { "GET /api/admin/reports": () => ok({ reports: REPORTS, next: null, ordinaryCopiesFull: false }) },
    [...TAB("reports"), ...inMenu("r1", "admin-report-nca")],
  ),
];
