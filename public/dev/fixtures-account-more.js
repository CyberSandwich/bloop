// The gallery's states for what /account and /admin gain (fixtures.js registers them): a first view, what did not load, the
// questions that had no state, and the moderation actions of routes/admin-ops.ts.
import { account, inMenu, ME, MEMBERS, REPORTS, SPENT, TAB, USED } from "./fixtures-account.js";
import { admin, INVITES, listed } from "./fixtures-auth.js";
import { OPENS, PAGE } from "./fixtures-page.js";
import { adminLive, settingsLive } from "./fixtures-settings-live.js";
import { HANG, ok, refuse } from "./stubs.js";

const DAY = 24 * 60 * 60_000;
const feature = (/** @type {string} */ id) => ({ click: `[data-feature='${id}']` });
const typed = (/** @type {string} */ selector, /** @type {string} */ text) => ({ type: [selector, text] });
/** The ask's own button, once its field is filled. */
const REASON = typed("dialog[open] .field", "The member wrote in, the copy is their own");
const GO = feature("ask-go");

/** Only a report from a screen names a file. What moderation adds to a report's row: whether its file is disabled now, and how long the person's files are held. */
const REVIEWED = [
  { ...REPORTS[0], fileDisabled: false, heldUntil: Date.now() + 14 * DAY, copyMissing: true },
  { ...REPORTS[1], fileDisabled: false, heldUntil: null },
  {
    ...REPORTS[1],
    id: "r4",
    channel: "screen",
    category: "intimate_image",
    detail:
      "The third slide of the evening lecture showed a photograph of a person who has said in writing that it was never to be shown. They ask that it is taken down today, and that nobody opens it again while this is looked at.",
    hasFile: true,
    fileDisabled: false,
    heldUntil: null,
  },
  {
    ...REPORTS[1],
    id: "r5",
    channel: "screen",
    category: "copyright",
    detail: "A scan of my book was on the screen.",
    hasFile: false,
    guestFile: true,
    fileDisabled: false,
    heldUntil: null,
    copyRefused: true,
  },
  {
    ...REPORTS[2],
    id: "r6",
    email: "a-much-longer.address@a-long-domain-name.example.test",
    channel: "screen",
    detail: "A photograph of mine is on the second slide.",
    ncaFiled: false,
    fileDisabled: true,
    heldUntil: Date.now() + 14 * DAY,
  },
  { ...REPORTS[2], channel: "screen", fileDisabled: true, heldUntil: Date.now() + 300 * DAY, copyGone: true },
];
const REPORTED = {
  "GET /api/admin/reports": () => ok({ reports: REVIEWED, next: null, ordinaryCopiesFull: true }),
};
const MEMBERS_ROUTE = { "GET /api/admin/members": () => ok({ members: MEMBERS, next: null }) };

/** A member with a large library and no passkey, who proves it by mailed code. */
const LARGE = {
  "GET /api/me": () => ok({ ...ME, passkeys: 0, quota: { used: 4_830_000_000, total: 5_368_709_120 } }),
  "POST /api/me/reauth/code/request": () => ok({ challengeId: "c".repeat(22), ttlSeconds: 600 }),
  "POST /api/me/reauth/code/verify": () => ok({ reauthed: true }),
};

export const ACCOUNT_MORE_STATES = [
  account("acct-live", "Settings: every press answers", settingsLive(ME)),
  admin("admin-live", "Admin: every tab, every press answers", adminLive({ ...SPENT, ...USED })),
  account("acct-new", "Account: a new member, no passkey, one session", {
    "GET /api/me/passkeys": () => ok([]),
    "GET /api/me/sessions": () =>
      ok([
        {
          id: "s1",
          label: "Safari on iPhone",
          method: "code",
          createdAt: Date.now(),
          lastSeenAt: Date.now(),
          current: true,
        },
      ]),
  }),
  account("acct-on-screen", "Account: files on two screens now", {
    "GET /api/me/screens": () =>
      ok({
        screens: [
          {
            sessionId: "sc1",
            label: "a screen",
            fileIds: ["f1"],
            name: "Lecture 4.pdf",
            startedAt: Date.now() - 12 * 60_000,
          },
          {
            sessionId: "sc2",
            label: "a screen",
            fileIds: ["f2", "f1", "f3"],
            name: "Cell biology, revision seminar with the worked answers.pptx",
            startedAt: Date.now() - 26 * 60 * 60_000,
          },
        ],
      }),
  }),
  account("acct-connections", "Account: one connected account, one more to connect", {
    "GET /api/me/connections": () =>
      ok({
        connections: [
          {
            id: "c1",
            provider: "google",
            email: "a-much-longer.address@a-long-domain-name.example.test",
            hd: null,
            createdAt: Date.now() - 30 * DAY,
            lastUsedAt: Date.now() - 2 * DAY,
          },
        ],
        available: ["google", "microsoft"],
      }),
  }),
  account("acct-page", "Account: the card of Your Page", {
    "GET /api/page": () => ok(PAGE),
    "GET /api/page/opens": () => ok(OPENS),
  }),
  account("acct-page-none", "Account: public pages are on, no link claimed yet", {
    "GET /api/page": () => ok({ ...PAGE, name: null, address: null, on: false, items: [] }),
    "GET /api/page/opens": () => ok({ ...OPENS, page: OPENS.days.map(() => null), items: [] }),
  }),
  account("acct-page-paused", "Account: Your Page is paused", {
    "GET /api/page": () => ok({ ...PAGE, publishing: "paused" }),
    "GET /api/page/opens": () => ok(OPENS),
  }),
  account("acct-loading", "Account: still loading", { "GET /api/me/sessions": () => HANG }),
  account("acct-load-failed", "Account: did not load", { "GET /api/me/sessions": () => refuse("service_down", 503) }),
  account(
    "acct-email-code",
    "Account: the code for a new email",
    { "POST /api/me/email/request": () => ok({ challengeId: "c".repeat(22), ttlSeconds: 600 }) },
    [feature("account-email-change"), typed("dialog[open] .field", "ada.new@example.test"), GO],
  ),
  account("acct-export-ask", "Account: export asks for a fresh proof", LARGE, [feature("account-export")]),
  {
    ...account("acct-export-preparing", "Account: a large library, the export is on its way", LARGE, [
      feature("account-export"),
      { click: ".toast-act" },
      typed("dialog[open] .code", "123456"),
    ]),
    // The gallery has no archive to go to.
    before: () => {
      HTMLAnchorElement.prototype.click = () => {};
    },
  },
  {
    ...account("acct-export-failed", "Account: sent back, the day's exports are used", {}),
    before: () => history.replaceState(null, "", `${location.pathname}${location.search}#export=limit`),
  },
  admin("admin-load-failed", "Admin: a tab did not load", listed(INVITES), TAB("reports")),
  admin("admin-member-more", "Admin: more for a member", MEMBERS_ROUTE, [
    ...TAB("members"),
    feature("admin-member-more"),
  ]),
  admin("admin-member-email", "Admin: change a member's email", MEMBERS_ROUTE, [
    ...TAB("members"),
    feature("admin-member-more"),
    feature("admin-member-email"),
  ]),
  admin("admin-invite-revoke", "Admin: revoke an invite", listed(INVITES), [
    feature("row-more"),
    feature("admin-invite-revoke"),
  ]),
  admin("admin-block", "Admin: block an address", MEMBERS_ROUTE, [...TAB("members"), feature("admin-block")]),
  admin(
    "admin-block-already",
    "Admin: the address is blocked already",
    { ...MEMBERS_ROUTE, "POST /api/admin/blocks": () => ok({ blocked: true, alreadyBlocked: true }) },
    [
      ...TAB("members"),
      feature("admin-block"),
      typed("dialog[open] .email", "sam@example.test"),
      typed("dialog[open] .field:not(.email)", "Sent the same file 3 times"),
      GO,
    ],
  ),
  admin(
    "admin-release-refused",
    "Admin: a member's hold that a report keeps",
    {
      "GET /api/admin/members": () =>
        ok({ members: [{ ...MEMBERS[0], heldUntil: Date.now() + 300 * DAY }, ...MEMBERS.slice(1)], next: null }),
      "POST /api/admin/members/m1/release": () => refuse("forbidden", 403),
    },
    [...TAB("members"), ...inMenu("m1", "admin-release"), typed("dialog[open] .field", "The case is closed"), GO],
  ),
  admin("admin-reports-all", "Admin: reports, held and disabled", REPORTED, TAB("reports")),
  admin("admin-report-disable", "Admin: disable a file", REPORTED, [
    ...TAB("reports"),
    feature("admin-report-disable"),
  ]),
  admin("admin-report-enable", "Admin: enable a file again", REPORTED, [
    ...TAB("reports"),
    ...inMenu("r6", "admin-report-enable"),
    REASON,
  ]),
  admin("admin-report-hold", "Admin: hold a person's files", REPORTED, [...TAB("reports"), feature("admin-hold")]),
  admin("admin-report-enter", "Admin: enter a mailed report", REPORTED, [
    ...TAB("reports"),
    feature("admin-report-enter"),
  ]),
];
