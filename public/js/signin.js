// Log In and Sign Up (/signin), one card: this file is the first paint's part of it, the card's views and the switch that
// changes them. Log In is an email, then a passkey or a mailed code (auth/login.js); Sign Up is that same code while the
// server takes new members (the config's `signup`), else a notice that Bloop is invite-only and a link to the waitlist.
// Everything else loads after first paint, or with the first tap: the login steps (auth/login.js), the card's motion and
// notice (auth/card.js) and the mark (core/mascot.js). Without them the card still changes, only without movement.

import { byId, setText } from "./core/ui.js";

const main = byId("main");
const email = byId("email");
const go = byId("go");
const passkey = byId("passkey");
const waitlist = byId("waitlist");
const logIn = byId("tab-in");
const signUp = byId("tab-up");
const title = byId("title");
const cookiesOff = !navigator.cookieEnabled;
const hash = location.hash;
/** What stands in the notice apart from the invite-only words: a problem that stays. @type {"cookies" | "oidc" | null} */
const problem = cookiesOff ? "cookies" : hash === "#oidc=failed" ? "oidc" : null;
/** The card's view: "in" or "up". Sign Up is the real one only while the server says open; failed or unknown reads as off. */
export let view = /** @type {"in" | "up"} */ ("in");
let signupOpen = false;

/** @typedef {typeof import("./auth/card.js")} Card */
/** The motion module, once it is in; null if it never comes (the card then changes without movement). @type {Card | null} */
let card = null;
/** @type {Promise<Card | null> | undefined} */
let loading;
export const loadCard = () =>
  (loading ??= import("./auth/card.js").then(
    async (m) => {
      await m.ready;
      card = m;
      m.dress(main);
      m.keepClear(main, byId("notice"));
      show(view);
      return m;
    },
    () => null,
  ));
/** @type {Promise<typeof import("./auth/login.js")> | undefined} */
let logging;
// With the login steps comes the server's word on Sign Up; until it answers, or when it cannot, Sign Up reads as off.
const loadLogin = () =>
  (logging ??= import("./auth/login.js").then(
    (m) => {
      m.signupIsOpen().then((open) => {
        signupOpen = open;
        if (view === "up" && !byId("email-form").hidden) morph(() => show("up"));
      });
      return m;
    },
    (error) => {
      // A failed load (offline) is tried again on the next tap, never kept.
      logging = undefined;
      throw error;
    },
  ));
// After first paint, the mark too; the first tap brings the rest in at once.
addEventListener(
  "load",
  () =>
    (globalThis.requestIdleCallback ?? setTimeout)(() => {
      loadCard().then((c) => c?.floatMark(main));
      loadLogin();
    }),
  { once: true },
);
for (const type of ["pointerdown", "keydown", "focusin"])
  addEventListener(
    type,
    () => {
      loadCard();
      loadLogin();
    },
    { once: true, passive: true },
  );

/** Runs a change of the card; it grows or shrinks to its new height once card.js is in, else it just changes. @param {() => void} change @param {HTMLElement} [tab] */
const morph = (change, tab) => (card ? card.hold(main, change, tab) : change());

/** The card's view: Log In, the real Sign Up, or Sign Up's notice with the waitlist. @param {"in" | "up"} to */
export function show(to) {
  view = to;
  const up = to === "up";
  const wait = up && !signupOpen;
  logIn.setAttribute("aria-pressed", String(!up));
  signUp.setAttribute("aria-pressed", String(up));
  // A later step has its own title, and this may run under it (the motion comes in late).
  if (!byId("email-form").hidden) setText(title, (up ? signUp : logIn).textContent ?? "");
  email.hidden = go.hidden = wait;
  waitlist.hidden = !wait;
  const legal = document.getElementById("legal");
  if (legal) legal.hidden = !up || wait;
  byId("lost").hidden = up;
  passkey.hidden = up || !globalThis.PublicKeyCredential;
  // Where there is no passkey button, the code button leads.
  go.classList.toggle("primary", passkey.hidden);
  go.classList.toggle("secondary", !passkey.hidden);
  const key = wait ? "invite" : problem;
  if (key || loading) loadCard().then((c) => c?.notice(byId("notice"), key));
  card?.dress(main);
}
/** The places went while a code was on its way: Sign Up reads as off from here. */
export function soldOut() {
  signupOpen = false;
  show("up");
}

for (const tab of [logIn, signUp])
  tab.addEventListener("click", () => {
    if (tab.getAttribute("aria-pressed") === "true") return;
    morph(() => show(tab === signUp ? "up" : "in"), tab);
    // A mouse, so no keyboard rises over the page when the field takes focus.
    if (!email.hidden && matchMedia("(pointer: fine)").matches) email.focus();
  });
show("in");

// The steps that need the network, after the first tap or first paint; a tap before they are in waits for them.
byId("email-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const from = view;
  loadLogin().then((m) => m.submit(from));
});
passkey.addEventListener("click", () => loadLogin().then((m) => m.tap()));
email.addEventListener("focus", () => loadLogin().then((m) => m.warm()), { once: true });
if (/^#(oidc=(google|microsoft|failed)|revert=.+)$/.test(hash)) loadLogin().then((m) => m.arrive(hash));
