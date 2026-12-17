// The gallery's states for /signin, /invite and /admin (src/worker/pages.ts DEV_LOCAL; fixtures.js registers them).
import { BLOCKED } from "./fixtures-gaps.js";
import { HANG, ok, refuse } from "./stubs.js";

const DAY = 24 * 60 * 60 * 1000;
const KEY = "1x00000000000000000000AA";
const config = () => ok({ turnstileSiteKey: KEY });
const typed = (/** @type {string} */ selector, /** @type {string} */ text) => ({ type: [selector, text] });
const CODE = ".code-step .code";

/** @param {string} id @param {string} title @param {Record<string, any>} api @param {object[]} [steps] */
const signin = (id, title, api, steps = []) => ({
  id,
  group: "Sign in",
  title,
  surface: "signin",
  search: "",
  api: { "GET /api/auth/config": config, "GET /api/me": () => ok({ signedIn: false }), ...api },
  frames: () => [],
  steps,
});
const SENT = { "POST /api/auth/code/request": () => ok({ challengeId: "c1" }) };
const TO_CODE = [typed("#email", "ada@example.test"), { click: "#go" }];

/** @param {string} id @param {string} title @param {Record<string, any>} api @param {object[]} [steps] */
const invite = (id, title, api, steps = []) => ({ ...signin(id, title, api, steps), surface: "invite" });

const INVITES = [
  { id: "i1", email: "grace@example.test", status: "open", expiresAt: Date.now() + 5 * DAY },
  { id: "i2", email: "alan@example.test", status: "accepted", expiresAt: Date.now() + 2 * DAY },
  {
    id: "i3",
    email: "a-much-longer.address@a-long-domain-name.example.test",
    status: "expired",
    expiresAt: Date.now() - DAY,
  },
];
/** @param {string} id @param {string} title @param {Record<string, any>} api @param {object[]} [steps] */
export const admin = (id, title, api, steps = []) => ({
  id,
  group: "Admin",
  title,
  surface: "admin",
  search: "",
  api: { "GET /api/me": () => ok({ signedIn: true, admin: true, passkeys: 1 }), ...api },
  frames: () => [],
  steps,
});
const listed = (/** @type {object[]} */ invites) => ({
  "GET /api/admin/invites": () =>
    ok({ invites, usage: { open: invites.length, members: 3, cap: 25 }, you: "admin@example.test" }),
});
const NEW_INVITE = [typed("#invite-email", "ada@example.test"), { click: "#send" }];

export const AUTH_STATES = [
  { ...signin("auth-restricted", "Access restricted: sign in to continue", {}), surface: "restricted" },
  signin("auth-signin-email", "Sign in: email", {}),
  signin(
    "auth-signin-checking",
    "Sign in: checking the address",
    { "POST /api/auth/code/request": () => HANG },
    TO_CODE,
  ),
  signin(
    "auth-signin-offline",
    "Sign in: offline, a toast",
    { "POST /api/auth/code/request": () => refuse("offline") },
    TO_CODE,
  ),
  signin("auth-signin-code", "Sign in: the code", SENT, TO_CODE),
  signin(
    "auth-signin-code-offline",
    "Sign in: the code, offline, a toast",
    { ...SENT, "POST /api/auth/code/verify": () => refuse("offline") },
    [...TO_CODE, typed(CODE, "123456")],
  ),
  signin(
    "auth-signin-code-error",
    "Sign in: a wrong code",
    { ...SENT, "POST /api/auth/code/verify": () => refuse("code_invalid") },
    [...TO_CODE, typed(CODE, "123456")],
  ),
  signin(
    "auth-signin-passkey-offer",
    "Sign in: save a passkey",
    { ...SENT, "POST /api/auth/code/verify": () => ok({ next: "/library" }) },
    [...TO_CODE, typed(CODE, "123456")],
  ),
  signin(
    "auth-content-blocked",
    "Sign in: the network blocks it, a toast",
    { "POST /api/auth/code/request": () => BLOCKED },
    TO_CODE,
  ),
  {
    ...signin("auth-revert", "Sign in: change the email back?", {}),
    // The mail's link carries the token in the fragment, which stage.js leaves out of the address.
    before: () => history.replaceState(null, "", `${location.pathname}${location.search}#revert=gallery-token`),
  },
  {
    ...signin("auth-cookies-blocked", "Sign in: cookies are off", {}),
    before: () => Object.defineProperty(navigator, "cookieEnabled", { value: false }),
  },
  invite("auth-signed-in-other", "Invite: signed in as someone else", {
    "POST /api/invite/peek": () => ok({ valid: true, hint: "a•••@example.test" }),
    "GET /api/me": () => ok({ signedIn: true }),
  }),
  invite("auth-invite-open", "Invite: open", {
    "POST /api/invite/peek": () => ok({ valid: true, hint: "a•••@example.test" }),
  }),
  invite("auth-invite-dead", "Invite: used, expired or unknown", {
    "POST /api/invite/peek": () => refuse("invite_dead", 410),
  }),
  invite(
    "auth-invite-code",
    "Invite: the code",
    {
      "POST /api/invite/peek": () => ok({ valid: true, hint: "a•••@example.test" }),
      "POST /api/invite/accept": () => ok({ challengeId: "c1" }),
    },
    [{ click: "[data-feature='invite-accept']" }],
  ),
  admin(
    "auth-stepup-pill",
    "Step-up: Confirm It's You",
    { ...listed([]), "POST /api/admin/invites": () => refuse("reauth_required", 401) },
    NEW_INVITE,
  ),
  admin("admin-invites-empty", "Admin invites: none yet", listed([])),
  admin("admin-invites-list", "Admin invites: the list", listed(INVITES)),
  admin(
    "admin-invite-created-unmailed",
    "Admin invites: created, mail not sent",
    {
      ...listed(INVITES),
      "POST /api/admin/invites": () => ok({ link: "https://example.test/invite#gallery-token", mailed: false }),
    },
    NEW_INVITE,
  ),
];
