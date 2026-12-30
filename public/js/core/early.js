// A live code a signed-out owner claimed (`auth_required`, nothing spent; design.md "Phone"): one state, whose Log In
// keeps the code in this tab, since sign-in lands on /a with none (boot-code.js takes it back), and whose Send One File
// claims it as a guest: nobody becomes a guest unasked. Also a kept code gone by then. Lazy: loaded on those answers; phone.js keeps a working fallback if this cannot load.
/** @import {ErrorCode} from "../../../src/shared/protocol.ts" */
/** @import {EarlyIo, PhoneAction, Words} from "../types.js" */
/** @import {keptStore} from "./store.js" */
/** @import {Kept} from "./boot-code.js" */
import { KEPT } from "./boot-code.js";
import { endCopy, WAITLIST_FORM } from "./copy-ends.js";
import { BLANK } from "./copy-phone.js";

/** Two buttons, and under them one line of links (phone.css). The primary is last (copy-phone.js). @type {PhoneAction[]} */
const EARLY = [
  { id: "demo", label: "Try the Demo", kind: "text", href: "/demo" },
  { id: "waitlist", label: "Join the Waitlist", kind: "text", href: `${WAITLIST_FORM}?source=phone`, waitlist: true },
  { id: "guest", label: "Send One File", kind: "secondary" },
  { id: "signin", label: "Log In", kind: "primary" },
];

/** Whether sign-ups are open: the title says early access then, else only that nobody is logged in. */
let open = false;

/** What /api/me said when a kept code turned out gone: a sign-in that failed must not read as done. */
let signedIn = false;

/** The words for the keys this module owns; null for the rest. A rescan is the expired code's dead end, face and all. @type {Words} */
function words(key) {
  if (key === "early")
    return {
      ...BLANK,
      title: open ? "Early Access Only" : "You're Not Logged In",
      // What a screen shows with no conversion, which a guest may not have (switch `convert`, stage.ts): no slides.
      body: "Log in to present your own files, or send a PDF, photo or video without an account",
      actions: EARLY,
      face: ["ticket", "plain"],
    };
  if (key === "rescan")
    return {
      ...endCopy("expired", { file: null }),
      title: "Scan the Screen Again",
      body: signedIn
        ? "The code changed while you logged in, one scan is all it takes"
        : "The code on the screen changed while you were away, one scan picks it up again",
    };
  return null;
}

/** Where this file source signs in. */
let door = "/signin?next=/a";

/** Before sign-in. */
const keepClaim = (/** @type {ReturnType<typeof keptStore>} */ store, /** @type {Kept} */ kept) =>
  store.set(KEPT, JSON.stringify(kept));

/** The refused claim the actions act on, while its state shows. @type {EarlyIo | null} */
let shown = null;
let listening = false;

/** This module's key and words over the page; null and null hand it back to the shared table. */
const show = (/** @type {EarlyIo} */ io, /** @type {"early" | "rescan" | null} */ key) => {
  io.c.error = key;
  io.c.words = key && words;
  io.render();
};

/**
 * `auth_required`, or `code_unknown` / `code_expired` for a kept code (it went while the person signed in).
 * @param {ErrorCode} error
 * @param {EarlyIo} io
 */
export async function refused(error, io) {
  const me = await io.who;
  if (error !== "auth_required") {
    signedIn = !!(me.ok && me.value?.signedIn);
    return show(io, "rescan");
  }
  open = me.ok && me.value?.launchMode === "open";
  if (me.ok && me.value?.source === "graph") door = "/auth/start";
  if (!listening) document.getElementById("actions")?.addEventListener("click", act);
  listening = true;
  shown = io;
  show(io, "early");
}

function act(/** @type {Event} */ e) {
  const id = e.target instanceof Element ? e.target.closest("[data-action]")?.getAttribute("data-action") : null;
  const io = shown;
  if (!io || (id !== "signin" && id !== "guest")) return;
  if (id === "signin") {
    // The 5 minutes run from the tap: lingering on this state spends none of them.
    keepClaim(io.store, { code: io.code, key: io.key, at: Date.now() });
    location.assign(door);
    return;
  }
  shown = null;
  show(io, null);
  io.claim(io.code, "guest");
}
