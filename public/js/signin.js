// Log In and Sign Up (/signin), one card: this file is the first paint's part of it, the card's views and the switch that
// changes them. Log In is an email, then a passkey or a mailed code (auth/login.js); Sign Up is that same code while the
// server takes new members (the config's `signup`), else why not (no place left, or invite-only) and the waitlist.
// Everything else loads after first paint, or with the first tap: the login steps (auth/login.js), the card's motion and
// notice (auth/card.js) and the mark (core/mascot.js). Without the card's part it still changes, with no movement and no notice.

import { byId, reloadOnRestore, setText } from "./core/dom.js";

const main = byId("main");
const { body } = document;
const form = byId("email-form");
const email = byId("email");
const go = byId("go");
const passkey = byId("passkey");
const waitlist = byId("waitlist");
const logIn = byId("tab-in");
const signUp = byId("tab-up");
const cookiesOff = !navigator.cookieEnabled;
const hash = location.hash;
/** What stands in the notice: a problem that stays. @type {"cookies" | "oidc" | null} */
let problem = cookiesOff ? "cookies" : hash === "#oidc=failed" ? "oidc" : null;
/** The card's view: "in" or "up". Sign Up is the real one only while the server says open; failed or unknown reads as off. */
export let view = /** @type {"in" | "up"} */ ("in");
let signup = /** @type {"open" | "full" | "off"} */ ("off");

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
      m.keepClear(main, byId("notice"));
      show(view);
      arrange();
      return m;
    },
    () => null,
  ));
/** Where the card may have to give way: a low window, a very narrow one. */
const tight = matchMedia("(max-height: 549.98px), (max-width: 259.98px)");
/** What stands it there, once such a window has been seen. @type {typeof import("./auth/arrange.js") | null} */
let low = null;
/** Stands the card as the window and what it holds allow. */
export function arrange() {
  if (low) low.arrange();
  else card?.plates();
}
const loadLow = () => {
  if (low || !tight.matches) return;
  import("./auth/arrange.js").then(
    async (m) => {
      await m.ready;
      low = m;
      arrange();
    },
    () => {},
  );
};
/** @typedef {typeof import("./auth/login.js")} Login */
/** @type {Promise<Login> | undefined} */
let logging;
let answered = false;
/** The server's word on Sign Up; until it answers, or when it cannot, Sign Up reads as off, and is asked again as it is pressed. @param {Login} m */
const askSignup = async (m) => {
  const state = answered ? null : await m.signupState();
  if (!state) return;
  answered = true;
  signup = state;
  if (view === "up" && !form.hidden) change(() => show("up"));
};
const line = byId("line");
const lost = () => {
  change(() => setText(line, line.dataset.lost ?? ""));
};
const loadLogin = () =>
  (logging ??= import("./auth/login.js").then(
    (m) => {
      if (line.textContent === line.dataset.lost) change(() => setText(line, ""));
      askSignup(m);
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

/**
 * The one road for a change of the card: it is made, stood where it fits and, once card.js is in, moved to from where it was.
 * @param {() => void} make @param {HTMLElement} [tab] the side pressed
 */
export function change(make, tab) {
  const all = () => {
    make();
    arrange();
  };
  if (card) card.hold(main, all, tab);
  else all();
}

/** The step the page is on; the form is the first, the others stand in #step. @param {"form" | "code" | "ask" | "offer"} at */
export function stepTo(at) {
  body.dataset.step = at;
  form.hidden = at !== "form";
  byId("step").hidden = at === "form";
}

/** The card's view: Log In, the real Sign Up, or why Sign Up is closed with the waitlist. @param {"in" | "up"} to */
export function show(to) {
  view = body.dataset.side = to;
  const up = to === "up";
  const wait = up && signup !== "open";
  logIn.setAttribute("aria-pressed", String(!up));
  signUp.setAttribute("aria-pressed", String(up));
  // A later step has its own title, and this may run under it (the motion comes in late).
  if (!form.hidden) setText(byId("title"), (up ? signUp : logIn).textContent ?? "");
  byId("ways").hidden = email.hidden = go.hidden = wait;
  byId("closed-ways").hidden = waitlist.hidden = !wait;
  const legal = document.getElementById("legal");
  if (legal) legal.hidden = !up || wait;
  passkey.hidden = up || !globalThis.PublicKeyCredential;
  // Where there is no passkey button, the code button leads.
  go.classList.toggle("primary", passkey.hidden);
  go.classList.toggle("secondary", !passkey.hidden);
  // Why Sign Up is closed stands on the card, over the waitlist's button; a problem under it.
  const tell = (/** @type {Card | null} */ c) => {
    c?.notice(byId("notice"), wait ? null : problem);
    c?.notice(byId("closed"), wait ? (signup === "full" ? signup : "off") : null);
  };
  // At once where it can be, so the card grows to the height it then has.
  if (card) tell(card);
  else if (wait || problem || loading)
    loadCard().then((c) => {
      tell(c);
      arrange();
    });
}
/** The places went while a code was on its way: Sign Up says so from here. */
export function soldOut() {
  signup = "full";
  show("up");
}

for (const tab of [logIn, signUp])
  tab.addEventListener("click", () => {
    if (tab.getAttribute("aria-pressed") === "true") return;
    change(() => show(tab === signUp ? "up" : "in"), tab);
    if (tab === signUp) loadLogin().then(askSignup, () => {});
    // A mouse, so no keyboard rises over the page when the field takes focus.
    if (!email.hidden && matchMedia("(pointer: fine)").matches) email.focus();
  });
show("in");
loadLow();
addEventListener("resize", () => {
  loadLow();
  card?.settle();
  arrange();
});
document.fonts?.ready.then(arrange);

// Where the notice stands in the switch's place (signin-motion.css `note-top`), typing or a press on it brings the switch back.
const read = () => {
  if (!problem || !body.dataset.fit?.includes("note-top")) return;
  problem = null;
  change(() => show(view));
};
byId("notice").addEventListener("click", read);
email.addEventListener("input", read);

// The steps that need the network, after the first tap or first paint; a tap before they are in waits for them, and where they
// do not come, the line over the form says so.
form.addEventListener("submit", (e) => {
  e.preventDefault();
  const from = view;
  loadLogin().then((m) => m.submit(from), lost);
});
passkey.addEventListener("click", () => loadLogin().then((m) => m.tap(), lost));
email.addEventListener(
  "focus",
  () =>
    loadLogin().then(
      (m) => m.warm(),
      () => {},
    ),
  { once: true },
);
if (/^#(oidc=(google|microsoft|failed)|revert=).*$/.test(hash))
  Promise.all([import("./auth/arrive.js"), loadLogin()]).then(([way, m]) => way.arrive(hash, m.next), lost);
// Come back to from the page it led to, a step already done is no way on.
reloadOnRestore();
