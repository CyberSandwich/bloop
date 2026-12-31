// The gallery's states for /signin, /invite and /admin (src/worker/pages.ts DEV_LOCAL; fixtures.js registers them).
import { BLOCKED } from "./fixtures-gaps.js";
import { HANG, ok, refuse } from "./stubs.js";

const DAY = 24 * 60 * 60 * 1000;
const KEY = "1x00000000000000000000AA";
/** The config the page asks for: Sign Up open, full (no place left) or off (invite only; also what the server says when it cannot count). */
const config = (/** @type {"open" | "full" | "off"} */ signup = "off") => ({
  "GET /api/auth/config": () => ok({ turnstileSiteKey: KEY, providers: { google: false, microsoft: false }, signup }),
});
const typed = (/** @type {string} */ selector, /** @type {string} */ text) => ({ type: [selector, text] });
const CODE = ".code-step .code";

/** @param {string} id @param {string} title @param {Record<string, any>} api @param {object[]} [steps] */
const signin = (id, title, api, steps = []) => ({
  id,
  group: "Log in",
  title,
  surface: "signin",
  search: "",
  api: { ...config(), "GET /api/me": () => ok({ source: "library", signedIn: false }), ...api },
  frames: () => [],
  steps,
});
/** What mailing a code answers. */
const CODE_SENT = { challengeId: "gallery-challenge-0001", ttlSeconds: 600 };
const SENT = { "POST /api/auth/code/request": () => ok({ ...CODE_SENT, codes: "usual" }) };
const TO_CODE = [typed("#email", "ada@example.test"), { click: "#go" }];
const SIGN_UP = { click: "#tab-up" };
/** The mail's link carries its token in the fragment, which stage.js leaves out of the address. */
const hash = (/** @type {string} */ fragment) => () =>
  history.replaceState(null, "", `${location.pathname}${location.search}#${fragment}`);

/** @param {string} id @param {string} title @param {Record<string, any>} api @param {object[]} [steps] */
const invite = (id, title, api, steps = []) => ({
  ...signin(id, title, api, steps),
  surface: "invite",
  before: hash("t=gallery"),
});

export const INVITES = [
  { id: "i1", email: "grace@example.test", status: "open", expiresAt: Date.now() + 5 * DAY },
  { id: "i2", email: "alan@example.test", status: "accepted", expiresAt: Date.now() + 2 * DAY },
  {
    id: "i3",
    email: "a-much-longer.address@a-long-domain-name.example.test",
    status: "expired",
    expiresAt: Date.now() - DAY,
  },
].map((i) => ({
  ...i,
  note: null,
  createdAt: i.expiresAt - 7 * DAY,
  lastSentAt: i.expiresAt - 7 * DAY,
  sends: 1,
}));

/** @param {string} id @param {string} title @param {Record<string, any>} api @param {object[]} [steps] */
export const admin = (id, title, api, steps = []) => ({
  id,
  group: "Admin",
  title,
  surface: "admin",
  search: "",
  api: { "GET /api/me": () => ok({ source: "library", signedIn: true, admin: true, passkeys: 1 }), ...api },
  frames: () => [],
  steps,
});
export const listed = (/** @type {object[]} */ invites) => ({
  "GET /api/admin/invites": () =>
    ok({ invites, usage: { open: invites.length, members: 3, cap: 25 }, you: "admin@example.test" }),
});
const NEW_INVITE = [typed("#invite-email", "ada@example.test"), { click: "#send" }];

const FOUR = { google: true, apple: true, microsoft: true, github: true };
let tried = 0;
/** A server that offers these ways in beside the passkey. @param {Record<string, boolean>} providers @param {boolean} [password] */
const ways = (providers, password = false) => ({
  "GET /api/auth/config": () =>
    ok({
      turnstileSiteKey: KEY,
      providers: { google: false, microsoft: false, ...providers },
      password,
      signup: "off",
    }),
  // As while the browser's own sheet stands open.
  "POST /api/auth/passkey/options": () => HANG,
  ...SENT,
  "POST /api/auth/code/verify": () => ok({ signedIn: true, next: "/library" }),
  // The first one typed is wrong and the next right, so both can be seen; the steps' own is right at once.
  "POST /api/auth/password": (/** @type {{password: string}} */ body) =>
    body.password === "made-up" || tried++ > 0 ? ok({ second: true }) : refuse("password_wrong"),
  "POST /api/auth/second": () => ok({ signedIn: true, next: "/library" }),
});

export const AUTH_STATES = [
  { ...signin("auth-restricted", "Access restricted: log in to continue", {}), surface: "restricted" },
  signin("auth-signin-email", "Log in: email", {}),
  signin(
    "auth-signin-checking",
    "Log in: checking the address",
    { "POST /api/auth/code/request": () => HANG },
    TO_CODE,
  ),
  signin(
    "auth-signin-offline",
    "Log in: offline, a toast",
    { "POST /api/auth/code/request": () => refuse("offline") },
    TO_CODE,
  ),
  signin("auth-signin-code", "Log in: the code", SENT, TO_CODE),
  signin("auth-signin-code-none", "Log in: the code, none came", SENT, [...TO_CODE, { wait: CODE, later: 31_000 }]),
  signin(
    "auth-signin-code-offline",
    "Log in: the code, offline, a toast",
    { ...SENT, "POST /api/auth/code/verify": () => refuse("offline") },
    [...TO_CODE, typed(CODE, "123456")],
  ),
  signin(
    "auth-signin-code-error",
    "Log in: a wrong code",
    { ...SENT, "POST /api/auth/code/verify": () => refuse("code_invalid") },
    [...TO_CODE, typed(CODE, "123456")],
  ),
  signin(
    "auth-signin-passkey-offer",
    "Log in: save a passkey",
    { ...SENT, "POST /api/auth/code/verify": () => ok({ signedIn: true, next: "/library" }) },
    [...TO_CODE, typed(CODE, "123456")],
  ),
  signin(
    "auth-signin-passkey-failed",
    "Log in: the passkey was not saved",
    {
      ...SENT,
      "POST /api/auth/code/verify": () => ok({ signedIn: true, next: "/library" }),
      "POST /api/me/passkeys/options": () => refuse("service_down", 503),
    },
    [...TO_CODE, typed(CODE, "123456"), { click: "[data-feature='passkey-save']" }],
  ),
  signin(
    "auth-content-blocked",
    "Log in: the network blocks it, a toast",
    { "POST /api/auth/code/request": () => BLOCKED },
    TO_CODE,
  ),
  { ...signin("auth-revert", "Log in: change the email back?", {}), before: hash("revert=gallery-token") },
  {
    ...signin(
      "auth-revert-limited",
      "Log in: change the email back, too many tries",
      { "POST /api/email/revert": () => refuse("rate_limited", 429) },
      [{ click: "[data-feature='email-revert']" }],
    ),
    before: hash("revert=gallery-token"),
  },
  {
    ...signin("auth-cookies-blocked", "Log in: cookies are off, a notice", {}),
    before: () => Object.defineProperty(navigator, "cookieEnabled", { value: false }),
  },
  { ...signin("auth-oidc-failed", "Log in: a provider did not work, a notice", {}), before: hash("oidc=failed") },
  signin("auth-signin-empty-email", "Log in: no address, a warning", {}, [{ click: "#go" }]),
  signin("auth-signin-bad-email", "Log in: a bad address, a warning", {}, [typed("#email", "ada@"), { click: "#go" }]),
  signin("auth-signin-providers", "Log in: every way in, a password and four providers too", ways(FOUR, true)),
  signin("auth-signin-password-open", "Log in: every way in, the password's field open", ways(FOUR, true), [
    { wait: "#password-go" },
    { click: "#password-go" },
  ]),
  signin("auth-signin-password-wrong", "Log in: a wrong password, a toast with the way round it", ways(FOUR, true), [
    { wait: "#password-go" },
    { click: "#password-go" },
    typed("#email", "ada@example.test"),
    typed("#password", "wrong"),
    { click: "#password-go" },
  ]),
  signin("auth-signin-second", "Log in: the authenticator app's code", ways(FOUR, true), [
    { wait: "#password-go" },
    { click: "#password-go" },
    typed("#email", "ada@example.test"),
    typed("#password", "made-up"),
    { click: "#password-go" },
  ]),
  signin("auth-signin-password-only", "Log in: a password, no providers", ways({}, true)),
  signin("auth-signin-providers-only", "Log in: two providers, no password", ways({ google: true, microsoft: true })),
  {
    ...signin("auth-signin-no-passkey", "Log in: every way in, a browser without passkeys", ways(FOUR, true)),
    before: () => Reflect.deleteProperty(globalThis, "PublicKeyCredential"),
  },
  signin("auth-signup-off", "Sign up: invite only, the notice and the waitlist", {}, [SIGN_UP]),
  signin("auth-signup-full", "Sign up: no place left, the notice and the waitlist", config("full"), [SIGN_UP]),
  signin(
    "auth-signup-unknown",
    "Sign up: the settings did not come, reads as invite only",
    { "GET /api/auth/config": () => refuse("service_down", 503) },
    [SIGN_UP],
  ),
  signin("auth-signup-open", "Sign up: open, the email and the legal line", config("open"), [SIGN_UP]),
  signin("auth-signup-open-code", "Sign up: open, the code", { ...config("open"), ...SENT }, [SIGN_UP, ...TO_CODE]),
  signin(
    "auth-signup-full-late",
    "Sign up: the places went while the code was on its way",
    { ...config("open"), ...SENT, "POST /api/auth/code/verify": () => refuse("signup_full", 409) },
    [SIGN_UP, ...TO_CODE, typed(CODE, "123456")],
  ),
  invite("auth-signed-in-other", "Invite: logged in as someone else", {
    "POST /api/invite/peek": () => ok({ valid: true, hint: "a•••@example.test" }),
    "GET /api/me": () => ok({ source: "library", signedIn: true }),
  }),
  invite("auth-invite-open", "Invite: open", {
    "POST /api/invite/peek": () => ok({ valid: true, hint: "a•••@example.test" }),
  }),
  invite("auth-invite-dead", "Invite: used, expired or unknown", {
    "POST /api/invite/peek": () => refuse("invite_dead", 410),
  }),
  invite("auth-invite-trouble", "Invite: it cannot be read now", {
    "POST /api/invite/peek": () => refuse("service_down", 503),
  }),
  { ...invite("auth-invite-lost", "Invite: opened without its link, as after a reload", {}), before: hash("") },
  invite(
    "auth-invite-later",
    "Invite: the address is not admitted now",
    {
      "POST /api/invite/peek": () => ok({ valid: true, hint: "a•••@example.test" }),
      "POST /api/invite/accept": () => refuse("invite_not_admitted", 403),
    },
    [{ click: "[data-feature='invite-accept']" }],
  ),
  invite(
    "auth-invite-code",
    "Invite: the code",
    {
      "POST /api/invite/peek": () => ok({ valid: true, hint: "a•••@example.test" }),
      "POST /api/invite/accept": () => ok(CODE_SENT),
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
      "POST /api/admin/invites": () =>
        ok({
          id: "i4",
          link: "https://example.test/invite#gallery-token",
          expiresAt: Date.now() + 7 * DAY,
          mailed: false,
        }),
    },
    NEW_INVITE,
  ),
];
